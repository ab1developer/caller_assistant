"""Local SIP/SRTP, Whisper and Piper worker. Commands and credentials use stdin.

Only prefixed JSON events are consumed by the parent. No full-call recording or
credentials are written. All media ports are disconnected before destruction.
"""
import sys
import os
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
import json
import time
import threading
import queue
import collections
import wave
import io
import base64
import warnings
warnings.filterwarnings('ignore', category=DeprecationWarning)
import audioop
from pathlib import Path
import numpy as np
import pjsua2 as pj

ROOT = Path(__file__).resolve().parent
RATE = 16000
PREFIX = '@CALLDESK@'
print_lock = threading.Lock()

def emit(kind, **data):
    with print_lock:
        print(PREFIX + json.dumps({'type': kind, **data}, ensure_ascii=True), flush=True)

class AudioPort(pj.AudioMediaPort):
    def __init__(self, incoming=None):
        super().__init__()
        self.incoming = incoming
        self.outgoing = bytearray()
        self.lock = threading.Lock()
        self.suppress_until = 0
        self.speech_id = None
        self.finished_ids = queue.Queue()
        fmt = pj.MediaFormatAudio()
        fmt.id = pj.PJMEDIA_FORMAT_PCM
        fmt.type = pj.PJMEDIA_TYPE_AUDIO
        fmt.clockRate = RATE
        fmt.channelCount = 1
        fmt.bitsPerSample = 16
        fmt.frameTimeUsec = 20000
        self.createPort('call-desk-memory-audio', fmt)

    def onFrameRequested(self, frame):
        self.requested_count = getattr(self, 'requested_count', 0) + 1
        size = frame.size or 640
        with self.lock:
            data = bytes(self.outgoing[:size])
            del self.outgoing[:size]
            if data:
                self.suppress_until = time.monotonic() + 0.35
            elif self.speech_id:
                self.finished_ids.put(self.speech_id)
                self.speech_id = None
        frame.type = pj.PJMEDIA_FRAME_TYPE_AUDIO
        frame.buf = pj.ByteVector(data.ljust(size, b'\0'))
        frame.size = size

    def onFrameReceived(self, frame):
        self.received_count = getattr(self, 'received_count', 0) + 1
        if self.incoming and frame.type == pj.PJMEDIA_FRAME_TYPE_AUDIO:
            self.incoming(bytes(frame.buf))

    def play(self, pcm, speech_id=None):
        if len(pcm) > RATE * 2 * 90:
            raise ValueError('Speech output exceeds the playback limit.')
        with self.lock:
            self.outgoing = bytearray(pcm)
            self.speech_id = speech_id
            self.suppress_until = time.monotonic() + 0.35

    def clear(self):
        with self.lock:
            self.outgoing.clear()
            self.speech_id = None

class Speech:
    def __init__(self, voice_path=None, language='en', speaker=0, detect_language=False):
        from faster_whisper import WhisperModel
        self.set_voice(voice_path or ROOT / 'models/en_US-joe-medium.onnx', language, speaker)
        self.detect_language = detect_language
        model = 'whisper-base' if language == 'en' and not detect_language else 'whisper-small'
        self.recognizer = WhisperModel(str(ROOT / ('models/' + model)), device='cpu',
                                     compute_type='int8', cpu_threads=4, local_files_only=True)

    def set_voice(self, voice_path, language, speaker):
        from piper import PiperVoice
        from piper import SynthesisConfig
        voice = PiperVoice.load(str(voice_path))
        syn_config = SynthesisConfig(speaker_id=speaker)
        # Exercise the selected phonemizer before any SIP registration or dial.
        sample = 'Здравствуйте.' if language == 'ru' else 'Hello.'
        for _ in voice.synthesize(sample, syn_config):
            pass
        self.voice, self.syn_config, self.language = voice, syn_config, language

    def synthesize(self, text):
        pcm = b''.join(chunk.audio_int16_bytes for chunk in self.voice.synthesize(text, self.syn_config))
        result, _ = audioop.ratecv(pcm, 2, 1, self.voice.config.sample_rate, RATE, None)
        return result

    def recognize(self, pcm):
        return self.transcribe(pcm)[0]

    def transcribe(self, pcm):
        audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
        language = None if self.detect_language else self.language
        segments, info = self.recognizer.transcribe(audio, language=language, beam_size=1 if language == 'en' else 5,
                    vad_filter=True, condition_on_previous_text=False, no_speech_threshold=0.65)
        text = ' '.join(s.text.strip() for s in segments if s.no_speech_prob < 0.7).strip()
        return text, info.language, info.language_probability

class MailboxTone:
    """Report a short, steady single-frequency tone after it stops."""
    def __init__(self):
        self.window = np.hanning(320)
        self.frames = 0
        self.previous = None

    def reset(self):
        self.frames = 0
        self.previous = None

    def feed(self, pcm):
        if len(pcm) != 640:
            self.reset()
            return False
        samples = np.frombuffer(pcm, dtype=np.int16)
        if audioop.rms(pcm, 2) > 500:
            spectrum = np.abs(np.fft.rfft(samples * self.window)) ** 2
            peak = int(np.argmax(spectrum))
            if 13 <= peak <= 36 and spectrum[peak-1:peak+2].sum() > spectrum.sum() * 0.92:
                self.frames = self.frames + 1 if self.previous is not None and abs(peak - self.previous) <= 1 else 1
                self.previous = peak
                return False
        detected = 6 <= self.frames <= 40
        self.reset()
        return detected

class VoiceDetector:
    def __init__(self, deliver, started):
        self.deliver = deliver
        self.started = started
        self.buffer = bytearray()
        self.pre = collections.deque(maxlen=8)
        self.silent = 0
        self.voiced = 0

    def reset(self):
        self.buffer.clear(); self.pre.clear(); self.silent = 0; self.voiced = 0

    def feed(self, pcm):
        if not pcm or len(pcm) % 2:
            return
        duration = len(pcm) / (RATE * 2)
        voiced = audioop.rms(pcm, 2) > 350
        if voiced:
            if not self.buffer:
                self.buffer.extend(b''.join(self.pre))
                self.started()
            self.voiced += duration
            self.silent = 0
        elif self.buffer:
            self.silent += duration
        self.pre.append(pcm)
        if self.buffer or voiced:
            self.buffer.extend(pcm)
        if self.buffer and (self.silent >= 0.7 or len(self.buffer) >= RATE * 2 * 18):
            if self.voiced >= 0.25:
                self.deliver(bytes(self.buffer), len(self.buffer) >= RATE * 2 * 18)
            self.reset()

class ManagedCall(pj.Call):
    def __init__(self, account, engine, call_id=pj.PJSUA_INVALID_ID):
        super().__init__(account, call_id)
        self.engine = engine
        self.media = None

    def onCallState(self, _):
        info = self.getInfo()
        if info.state == pj.PJSIP_INV_STATE_EARLY:
            emit('ringing')
        elif info.state == pj.PJSIP_INV_STATE_CONFIRMED:
            if not self.engine.answered:
                self.engine.answered = True
                emit('answered')
        elif info.state == pj.PJSIP_INV_STATE_DISCONNECTED:
            self.engine.ended = True
            code = info.lastStatusCode
            self.engine.final_event = ('ended' if self.engine.answered or code in (486, 487, 603) else 'failed', f'SIP call finished with status {code}.', code)

    def onCallMediaState(self, _):
        info = self.getInfo()
        for item in info.media:
            if item.type == pj.PJMEDIA_TYPE_AUDIO and item.status == pj.PJSUA_CALL_MEDIA_ACTIVE:
                self.media = self.getAudioMedia(item.index)
                if not self.engine.port:
                    self.engine.port = AudioPort(self.engine.receive_audio)
                    self.media.startTransmit(self.engine.port)
                    self.engine.port.startTransmit(self.media)
                    if self.engine.record_audio_enabled:
                        self.engine.recording_port = AudioPort(self.engine.capture_recording)
                        self.media.startTransmit(self.engine.recording_port)
                        self.engine.port.startTransmit(self.engine.recording_port)
                    emit('media_ready')

class Account(pj.Account):
    def __init__(self, engine):
        super().__init__(); self.engine = engine

    def onRegState(self, _):
        info = self.getInfo()
        if info.regIsActive and info.regStatus == 200:
            self.engine.registered = True
        elif info.regStatus >= 300:
            self.engine.registration_error = info.regStatus

    def onIncomingCall(self, prm):
        call = pj.Call(self, prm.callId)
        options = pj.CallOpParam()
        options.statusCode = 486
        call.hangup(options)

class Engine:
    def __init__(self):
        self.commands = queue.Queue()
        self.speech_jobs = queue.Queue(maxsize=4)
        self.events = queue.Queue()
        self.port = None
        self.registered = self.answered = self.attempted = self.ended = False
        self.registration_error = None
        self.stopping = False
        self.detector = VoiceDetector(self.queue_recognition, lambda: self.events.put('speech_activity'))
        self.mailbox_tone = MailboxTone()
        self.ep = None; self.account = None; self.call = None
        self.record_audio_enabled = False; self.recording_port = None
        self.recording_frames = queue.Queue(maxsize=250)
        self.last_recording_flush = time.monotonic()
        self.final_event = None

    def capture_recording(self, pcm):
        try: self.recording_frames.put_nowait(pcm)
        except queue.Full: pass

    def flush_recording(self, force=False):
        if not force and time.monotonic() - self.last_recording_flush < 0.12:
            return
        self.last_recording_flush = time.monotonic()
        frames = []
        while not self.recording_frames.empty():
            frames.append(self.recording_frames.get_nowait())
        if frames:
            emit('recording_audio', pcm=base64.b64encode(b''.join(frames)).decode('ascii'))

    def receive_audio(self, pcm):
        # Turn-taking avoids feeding a provider's echo of the AI voice back into
        # recognition. Audio is always received, but ignored during playback.
        if not self.answered or (self.port and (self.port.outgoing or time.monotonic() < self.port.suppress_until)):
            self.detector.reset()
            self.mailbox_tone.reset()
            return
        if self.mailbox_tone.feed(pcm):
            self.events.put('mailbox_tone')
        self.detector.feed(pcm)

    def queue_recognition(self, pcm, partial):
        try: self.speech_jobs.put_nowait(('recognize', pcm, partial))
        except queue.Full: emit('warning', reason='Speech processing is busy. Please speak in short turns.')

    def speech_worker(self):
        while not self.stopping:
            try: kind, value, command_id = self.speech_jobs.get(timeout=0.25)
            except queue.Empty: continue
            try:
                if kind == 'recognize':
                    text, language, probability = self.speech.transcribe(value)
                    if not self.stopping:
                        emit('transcript', speaker='recipient', text=text, language=language,
                             languageConfidence=probability, partial=command_id)
                elif kind == 'language':
                    self.speech.set_voice(value['voicePath'], value['language'], value['speaker'])
                    if value.get('fixed'): self.speech.detect_language = False
                    emit('language_changed', commandId=command_id)
                else:
                    pcm = self.speech.synthesize(value)
                    if self.port and not self.stopping:
                        self.port.play(pcm, command_id)
                        emit('speech_started', commandId=command_id, text=value)
            except Exception:
                if kind == 'language': emit('language_failed', commandId=command_id)
                else: emit('warning', reason='Local speech processing failed. Check the call and end it if audio is unavailable.')

    def start(self, config):
        try:
            self.speech = Speech(config.get('voicePath'), config.get('speechLanguage', 'en'), config.get('voiceSpeaker', 0),
                                 config.get('detectCallLanguage', False))
        except Exception:
            raise ValueError('Could not start the call because speech setup failed. Preview the selected voice in Settings.')
        self.record_audio_enabled = bool(config.get('recordAudio'))
        self.ep = pj.Endpoint(); self.ep.libCreate()
        options = pj.EpConfig()
        options.uaConfig.threadCnt = 0
        options.uaConfig.mainThreadOnly = True
        options.uaConfig.userAgent = 'Call-Desk/1.4'
        if config.get('stunServer'):
            options.uaConfig.stunServer.append(config['stunServer'])
        options.logConfig.level = 0; options.logConfig.consoleLevel = 0
        options.medConfig.clockRate = RATE
        options.medConfig.sndClockRate = RATE
        options.medConfig.noVad = True
        options.medConfig.sndAutoCloseTime = -1
        self.ep.libInit(options)
        transport = pj.TransportConfig(); transport.port = 0; transport.boundAddress = '127.0.0.1'
        self.ep.transportCreate(pj.PJSIP_TRANSPORT_TCP, transport)
        self.ep.libStart(); self.ep.audDevManager().setNullDev()
        for codec in self.ep.codecEnum2():
            self.ep.codecSetPriority(codec.codecId, 255 if codec.codecId.startswith('PCMU/') else 254 if codec.codecId.startswith('PCMA/') else 0)
        self.account = Account(self)
        account = pj.AccountConfig()
        domain = config['domain']
        account.idUri = f"sip:{config['username']}@{domain}"
        account.regConfig.registrarUri = f'sip:{domain}'
        account.regConfig.retryIntervalSec = 0
        account.sipConfig.proxies.append(f"sip:127.0.0.1:{int(config['proxyPort'])};transport=tcp;lr")
        account.sipConfig.authCreds.append(pj.AuthCredInfo('digest', '*', config['authUsername'], 0, config['password']))
        account.mediaConfig.srtpUse = pj.PJMEDIA_SRTP_MANDATORY
        # The SDK-to-gateway hop is loopback TCP. The gateway enforces TLS to the provider.
        account.mediaConfig.srtpSecureSignaling = 0
        account.natConfig.contactRewriteUse = 0
        account.natConfig.viaRewriteUse = 0
        account.natConfig.sdpNatRewriteUse = 1
        self.account.create(account)
        deadline = time.monotonic() + 25
        emit('initializing', detail='Connecting securely to the SIP server.')
        threading.Thread(target=self.speech_worker, daemon=True).start()
        while not self.registered:
            self.ep.libHandleEvents(20)
            time.sleep(0.005)
            if self.registration_error:
                raise ValueError(f'SIP registration returned status {self.registration_error}. No number was dialed.')
            if time.monotonic() > deadline:
                raise ValueError('SIP registration timed out. No number was dialed.')
            if not self.commands.empty():
                command = self.commands.get_nowait()
                if command.get('type') == 'hangup': return
        self.call = ManagedCall(self.account, self)
        self.attempted = True
        emit('dial_attempted')
        params = pj.CallOpParam(True)
        params.opt.audioCount = 1; params.opt.videoCount = 0
        if config.get('callerNumber'):
            preferred_identity = pj.SipHeader()
            preferred_identity.hName = 'P-Preferred-Identity'
            preferred_identity.hValue = f"<sip:{config['callerNumber']}@{domain}>"
            params.txOption.headers.append(preferred_identity)
        self.call.makeCall(f"sip:{config['number']}@{domain}", params)
        while not self.ended and not self.stopping:
            self.ep.libHandleEvents(20)
            time.sleep(0.005)
            if self.port:
                while not self.port.finished_ids.empty(): emit('speech_finished', commandId=self.port.finished_ids.get_nowait())
            while not self.events.empty(): emit(self.events.get_nowait())
            while not self.commands.empty(): self.handle(self.commands.get_nowait())
            self.flush_recording()
        self.flush_recording(force=True)
        if self.final_event:
            emit(self.final_event[0], reason=self.final_event[1], sipCode=self.final_event[2])
        # Allow the final BYE transaction to finish before closing the local hop.
        deadline = time.monotonic() + 1.5
        while time.monotonic() < deadline:
            self.ep.libHandleEvents(20)
            time.sleep(0.005)

    def handle(self, command):
        kind = command.get('type')
        if kind == 'hangup':
            if self.call and not self.ended:
                self.call.hangup(pj.CallOpParam())
            else: self.ended = True
        elif kind == 'speak' and self.answered:
            text = command.get('text', '')
            if not isinstance(text, str) or not 1 <= len(text) <= 1000: return
            try: self.speech_jobs.put_nowait(('speak', text, command.get('commandId')))
            except queue.Full: emit('warning', reason='The local voice queue is full.')
        elif kind == 'dtmf' and self.answered:
            digit = command.get('digit', '')
            if digit in '0123456789*#ABCD' and len(digit) == 1:
                try:
                    self.call.dialDtmf(digit)
                    emit('dtmf_sent', commandId=command.get('commandId'))
                except Exception:
                    emit('dtmf_failed', commandId=command.get('commandId'))
        elif kind == 'language' and self.answered:
            try: self.speech_jobs.put_nowait(('language', command, command.get('commandId')))
            except queue.Full: emit('language_failed', commandId=command.get('commandId'))

    def close(self):
        self.stopping = True
        if self.ep:
            if self.port and self.call and self.call.media:
                try:
                    self.port.stopTransmit(self.call.media)
                    self.call.media.stopTransmit(self.port)
                except Exception: pass
            if self.recording_port:
                try:
                    self.call.media.stopTransmit(self.recording_port)
                    self.port.stopTransmit(self.recording_port)
                except Exception: pass
                self.recording_port.__swig_destroy__(self.recording_port)
                self.recording_port.thisown = False
                self.recording_port = None
            if self.port:
                self.port.__swig_destroy__(self.port)
                self.port.thisown = False
                self.port = None
            self.call = None
            if self.account:
                self.account.shutdown(); self.account = None
            self.ep.libDestroy(); self.ep = None

def main():
    if '--voice-preview' in sys.argv:
        from piper import PiperVoice, SynthesisConfig
        config = json.loads(sys.stdin.readline())
        voice = PiperVoice.load(config['voicePath'])
        output = io.BytesIO()
        pcm = b''.join(chunk.audio_int16_bytes for chunk in voice.synthesize(config['text'], SynthesisConfig(speaker_id=config.get('voiceSpeaker', 0))))
        rate = int(config.get('rate', voice.config.sample_rate))
        if rate != voice.config.sample_rate:
            pcm, _ = audioop.ratecv(pcm, 2, 1, voice.config.sample_rate, rate, None)
        with wave.open(output, 'wb') as stream:
            stream.setnchannels(1); stream.setsampwidth(2); stream.setframerate(rate)
            stream.writeframes(pcm)
        emit('voice_preview', wav=base64.b64encode(output.getvalue()).decode('ascii'))
        return
    if '--speech-test' in sys.argv:
        language = sys.argv[sys.argv.index('--language') + 1] if '--language' in sys.argv else 'en'
        speech = Speech(ROOT / 'models/ru_RU-denis-medium.onnx' if language == 'ru' else None, language)
        start = time.monotonic()
        sample = 'Здравствуйте. Это проверка записи телефонного разговора.' if language == 'ru' else 'Hello. I am your local AI assistant. Is Tuesday morning available?'
        pcm = speech.synthesize(sample)
        text = speech.recognize(pcm)
        emit('speech_test', seconds=round(time.monotonic() - start, 2), samples=len(pcm)//2, transcript=text)
        if ('разговор' if language == 'ru' else 'tuesday') not in text.lower(): raise ValueError('Speech round trip did not recognize the test sentence.')
        return
    engine = Engine()
    def read_commands():
        for line in sys.stdin:
            try:
                command = json.loads(line)
                if isinstance(command, dict): engine.commands.put(command)
            except Exception: pass
        engine.commands.put({'type': 'hangup'})
    threading.Thread(target=read_commands, daemon=True).start()
    try:
        initial = engine.commands.get(timeout=10)
        if initial.get('type') != 'start': raise ValueError('Missing local SIP configuration.')
        engine.start(initial)
        if not engine.attempted: emit('ended', reason='Cancelled before dialing.')
    except Exception as error:
        reason = str(error) if isinstance(error, ValueError) else 'The local SIP or speech engine failed. Check the installed local components.'
        emit('unconfirmed' if engine.attempted else 'failed', reason=reason)
    finally:
        engine.close()

if __name__ == '__main__':
    main()
