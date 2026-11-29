import { readFile, access, mkdir, rename, rm, writeFile, open } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export const voiceCatalog = JSON.parse(await readFile(fileURLToPath(new URL('../assets/voice-catalog.json', import.meta.url)), 'utf8'));
export function voiceById(id) {
  const voice = voiceCatalog.voices.find(v => v.id === id);
  if (!voice) throw new Error('Choose a voice from the catalog.');
  return voice;
}
export function languageName(code) { return voiceCatalog.voices.find(v => v.language === code)?.languageName ?? code; }
export function validateVoice(settings) {
  const voice = voiceById(settings.voiceId);
  if (voice.language !== settings.speechLanguage) throw new Error('The call language must match the voice language.');
  if (!Number.isInteger(settings.voiceSpeaker) || settings.voiceSpeaker < 0 || settings.voiceSpeaker >= voice.speakers) throw new Error('Choose an available speaker for this voice.');
  return voice;
}
export class VoiceManager {
  constructor(nativeRoot, dataDirectory, fetcher = fetch) {
    this.nativeRoot = resolve(nativeRoot); this.directory = join(resolve(dataDirectory), 'voices'); this.fetcher = fetcher;
    this.tasks = new Map();
  }
  async resolve(id) {
    voiceById(id);
    for (const folder of [join(this.directory, voiceCatalog.revision, id), join(this.nativeRoot, 'models')]) {
      const path = join(folder, id + '.onnx');
      try { await access(path); await access(path + '.json'); await access(join(folder, id + '.MODEL_CARD')); return path; } catch {}
    }
    throw new Error('Download this voice in Settings before using it.');
  }
  async list() {
    return Promise.all(voiceCatalog.voices.map(async voice => ({ ...voice, files: undefined,
      installed: await this.resolve(voice.id).then(() => true, () => false),
      size: Object.values(voice.files).reduce((sum, f) => sum + f.size_bytes, 0) })));
  }
  install(id) {
    voiceById(id);
    const existing = [...this.tasks.values()].find(t => t.state === 'downloading');
    if (existing) { if (existing.voiceId === id) return existing; throw new Error('Wait for the current voice download to finish.'); }
    const task = { id: randomUUID(), voiceId: id, state: 'downloading', received: 0, total: 0 };
    this.tasks.set(task.id, task);
    void this.download(task);
    return task;
  }
  async download(task) {
    const voice = voiceById(task.voiceId);
    const folder = join(this.directory, voiceCatalog.revision, voice.id);
    const staging = folder + '.' + task.id + '.partial';
    try {
      try { await this.resolve(voice.id); task.state = 'complete'; return; } catch {}
      await mkdir(staging, { recursive: true });
      task.total = Object.values(voice.files).reduce((sum, f) => sum + f.size_bytes, 0);
      for (const [source, expected] of Object.entries(voice.files)) {
        const name = source.endsWith('/MODEL_CARD') ? voice.id + '.MODEL_CARD' : source.split('/').at(-1);
        if (!/^[A-Za-z0-9_.-]+$/.test(name)) throw new Error('Invalid model file path.');
        const response = await this.fetcher(`https://huggingface.co/rhasspy/piper-voices/resolve/${voiceCatalog.revision}/${source}`, { signal: AbortSignal.timeout(300000) });
        if (!response.ok || !response.body) throw new Error(`Voice download failed (HTTP ${response.status}).`);
        const handle = await open(join(staging, name), 'wx', 0o600);
        const hash = createHash('md5'); let size = 0;
        try {
          for await (const chunk of response.body) {
            size += chunk.length; task.received += chunk.length;
            if (size > expected.size_bytes + 1024) throw new Error('The downloaded file is larger than expected.');
            hash.update(chunk); await handle.write(chunk);
          }
        } finally { await handle.close(); }
        if (size !== expected.size_bytes || hash.digest('hex') !== expected.md5_digest) throw new Error('The downloaded voice failed its integrity check.');
      }
      await mkdir(dirname(folder), { recursive: true });
      await rename(staging, folder);
      task.state = 'complete';
    } catch (error) { task.state = 'failed'; task.error = error.message; }
    finally { await rm(staging, { recursive: true, force: true }).catch(() => {}); }
  }
  async preview(settings, text = settings.speechLanguage === 'ru'
    ? 'Здравствуйте! Я ваш персональный помощник. Чем я могу вам помочь?'
    : 'Hello! I am your personal assistant. How can I help you today?') {
    validateVoice(settings);
    if (typeof text !== 'string' || !text.trim() || text.length > 500) throw new Error('Enter preview text of up to 500 characters.');
    const modelPath = await this.resolve(settings.voiceId);
    return new Promise((resolve, reject) => {
      const worker = spawn(join(this.nativeRoot, 'runtime/python.exe'), ['-u', join(this.nativeRoot, 'engine.py'), '--voice-preview'], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: this.nativeRoot,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1', HF_HUB_OFFLINE: '1' },
      });
      let result;
      const timer = setTimeout(() => { worker.kill(); reject(new Error('The voice preview timed out after 45 seconds.')); }, 45000);
      worker.stderr.on('data', () => {});
      createInterface({ input: worker.stdout }).on('line', line => {
        if (!line.startsWith('@CALLDESK@')) return;
        try { const data = JSON.parse(line.slice(10)); if (data.type === 'voice_preview') result = Buffer.from(data.wav, 'base64'); } catch {}
      });
      worker.on('error', error => { clearTimeout(timer); reject(error); });
      worker.on('exit', () => { clearTimeout(timer); result ? resolve(result) : reject(new Error('Could not generate a preview. Check the selected voice.')); });
      worker.stdin.end(JSON.stringify({ voicePath: modelPath, voiceSpeaker: settings.voiceSpeaker, text }) + '\n');
    });
  }
}
