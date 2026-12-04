"""Offline real PJSIP conference and SRTP loopback tests. Never contacts Zadarma."""
import sys
import time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'native'))
from engine import pj, AudioPort, Speech

ep = pj.Endpoint(); ep.libCreate()
config = pj.EpConfig()
config.uaConfig.threadCnt = 0; config.uaConfig.mainThreadOnly = True
config.logConfig.level = 0; config.logConfig.consoleLevel = 0
config.medConfig.clockRate = 16000; config.medConfig.noVad = True; config.medConfig.sndAutoCloseTime = -1
ep.libInit(config)
transport = pj.TransportConfig(); transport.port = 0; transport.boundAddress = '127.0.0.1'
transport_id = ep.transportCreate(pj.PJSIP_TRANSPORT_TCP, transport)
port_number = ep.transportGetInfo(transport_id).localAddress.rsplit(':', 1)[1]
ep.libStart(); ep.audDevManager().setNullDev()
captured = bytearray()
source = AudioPort()
sink = AudioPort(lambda pcm: captured.extend(pcm))

class TestCall(pj.Call):
    def __init__(self, account, call_id=pj.PJSUA_INVALID_ID):
        super().__init__(account, call_id); self.connected = False; self.media = None; self.ended = False
        self.keypad = []
    def onDtmfDigit(self, event):
        self.keypad.append(event.digit)
    def onCallState(self, _):
        info = self.getInfo()
        if info.state == pj.PJSIP_INV_STATE_CONFIRMED: self.connected = True
        if info.state == pj.PJSIP_INV_STATE_DISCONNECTED: self.ended = True
    def onCallMediaState(self, _):
        try:
            self.media = self.getAudioMedia(0)
            if self is outgoing: source.startTransmit(self.media)
            else: self.media.startTransmit(sink)
        except Exception as error: print('Media connection error:', error.info() if hasattr(error, 'info') else repr(error), flush=True)

class TestAccount(pj.Account):
    def __init__(self): super().__init__(); self.incoming = None
    def onIncomingCall(self, prm):
        self.incoming = TestCall(self, prm.callId)
        options = pj.CallOpParam(); options.statusCode = 200
        self.incoming.answer(options)

account = TestAccount()
ac = pj.AccountConfig(); ac.idUri = f'sip:localtest@127.0.0.1:{port_number}'
ac.mediaConfig.srtpUse = pj.PJMEDIA_SRTP_MANDATORY
ac.mediaConfig.srtpSecureSignaling = 0
account.create(ac)
outgoing = TestCall(account)
params = pj.CallOpParam(True); params.opt.audioCount = 1; params.opt.videoCount = 0
outgoing.makeCall(f'sip:localtest@127.0.0.1:{port_number};transport=tcp', params)
deadline = time.monotonic() + 10
while not (outgoing.connected and account.incoming and account.incoming.connected and outgoing.media and account.incoming.media):
    ep.libHandleEvents(20)
    if time.monotonic() > deadline: raise RuntimeError('Local SRTP call did not connect.')
print('Native SIP loopback with mandatory SRTP: passed', flush=True)
ep.audDevManager().setNullDev()
print('Clock active:', ep.audDevManager().sndIsActive(), 'ports', source.getPortId(), sink.getPortId(), flush=True)
speech = Speech()
pcm = speech.synthesize('Hello. This is a local call test. Is Tuesday morning available?')
captured.clear(); source.play(pcm)
deadline = time.monotonic() + len(pcm)/32000 + 1
while time.monotonic() < deadline:
    ep.libHandleEvents(20)
    time.sleep(0.005)
print('Media samples:', len(captured), 'source requests:', getattr(source, 'requested_count', 0), 'sink frames:', getattr(sink, 'received_count', 0), flush=True)
text = speech.recognize(bytes(captured)) if captured else ''
print('Piper -> native SIP/SRTP -> Whisper:', text, flush=True)
outgoing.dialDtmf('2')
deadline = time.monotonic() + 2
while not account.incoming.keypad and time.monotonic() < deadline:
    ep.libHandleEvents(20)
assert account.incoming.keypad == ['2'], account.incoming.keypad
print('Native keypad digit over negotiated media: passed', flush=True)
source.stopTransmit(outgoing.media); account.incoming.media.stopTransmit(sink)
outgoing.hangup(pj.CallOpParam())
deadline = time.monotonic() + 3
while not outgoing.ended and time.monotonic() < deadline: ep.libHandleEvents(20)
assert outgoing.ended
print('Native hangup confirmation: passed', flush=True)
source.__swig_destroy__(source); source.thisown = False
sink.__swig_destroy__(sink); sink.thisown = False
source = None; sink = None; outgoing = None; account.incoming = None
account.shutdown(); account = None
ep.libDestroy()
assert 'tuesday' in text.lower(), text
