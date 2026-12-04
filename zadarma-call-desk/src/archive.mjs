import { mkdir, readFile, appendFile, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const pack = data => { const length = Buffer.alloc(4); length.writeUInt32LE(data.length); return Buffer.concat([length, data]); };
function unpack(buffer) {
  const items = []; let offset = 0;
  while (offset + 4 <= buffer.length) {
    const size = buffer.readUInt32LE(offset);
    if (size > 2000000) throw new Error('The archive file is damaged.');
    if (offset + 4 + size > buffer.length) break; // Preserve complete frames after an interrupted write.
    items.push(buffer.subarray(offset + 4, offset + 4 + size)); offset += 4 + size;
  }
  return items;
}
export function wav(pcm, rate = 16000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(pcm.length + 36, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
export class ArchiveStore {
  constructor(store) { this.store = store; this.directory = join(store.directory, 'archives'); this.sessions = new Set(); }
  path(id, name) { if (!validId.test(id)) throw new Error('Invalid conversation ID.'); return join(this.directory, id, name); }
  async key() {
    if (!this.keyPromise) this.keyPromise = (async () => {
      const data = await this.store.read('archive-key.enc');
      if (data) return Buffer.from(this.store.decrypt(data), 'base64');
      const key = randomBytes(32); await this.store.write('archive-key.enc', this.store.encrypt(key.toString('base64'))); return key;
    })();
    return this.keyPromise;
  }
  async start(header) {
    const directory = this.path(header.id, '.');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const key = header.recordAudio ? await this.key() : null;
    const session = { id: header.id, pending: Promise.resolve(), error: null, audioBytes: 0, closed: false };
    const enqueue = operation => {
      session.pending = session.pending.then(operation).catch(error => { session.error = error.message; });
    };
    session.record = event => {
      const encrypted = this.store.encrypt(JSON.stringify(event));
      enqueue(() => appendFile(this.path(header.id, 'events.enc'), pack(encrypted), { mode: 0o600 }));
    };
    session.audio = pcm => {
      if (!key || session.closed || !pcm.length) return;
      const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encoded = Buffer.concat([iv, cipher.update(pcm), cipher.final(), cipher.getAuthTag()]);
      session.audioBytes += pcm.length;
      enqueue(() => appendFile(this.path(header.id, 'audio.enc'), pack(encoded), { mode: 0o600 }));
    };
    session.flush = async () => { await session.pending; if (session.error) throw new Error(session.error); };
    session.finish = async () => {
      session.closed = true;
      try { await session.flush(); }
      finally { this.sessions.delete(session); }
    };
    this.sessions.add(session);
    session.record({ type: 'archive_header', version: 1, ...header });
    await session.flush(); return session;
  }
  async read(id) {
    const frames = unpack(await readFile(this.path(id, 'events.enc')));
    const decoded = frames.map(frame => JSON.parse(this.store.decrypt(frame)));
    const header = decoded.shift();
    if (!header || header.type !== 'archive_header') throw new Error('The archive header is missing.');
    const events = decoded.filter(e => e.type !== 'archive_header');
    const end = events.findLast(e => e.type === 'call_finished');
    const hasAudio = await stat(this.path(id, 'audio.enc')).then(info => info.size > 0, () => false);
    return { ...header, state: end?.state ?? 'interrupted', reason: end?.reason, events, hasAudio };
  }
  async audio(id) {
    const buffer = await readFile(this.path(id, 'audio.enc'));
    if (buffer.length > 150000000) throw new Error('The recording exceeds the supported size.');
    const key = await this.key();
    const pcm = unpack(buffer).map(frame => {
      if (frame.length < 28) throw new Error('The audio recording is damaged.');
      const decipher = createDecipheriv('aes-256-gcm', key, frame.subarray(0, 12));
      decipher.setAuthTag(frame.subarray(-16));
      return Buffer.concat([decipher.update(frame.subarray(12, -16)), decipher.final()]);
    });
    return wav(Buffer.concat(pcm));
  }
  async remove(id) {
    if ([...this.sessions].some(session => session.id === id)) throw new Error('Wait for the call archive to finish saving.');
    await rm(this.path(id, '.'), { recursive: true, force: true });
  }
  async flush(id) { await Promise.all([...this.sessions].filter(session => !id || session.id === id).map(session => session.flush())); }
}
