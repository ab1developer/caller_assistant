import { mkdir, readFile, writeFile, rename, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { defaults, splitLegacyPrompt } from './config.mjs';
import { ArchiveStore } from './archive.mjs';

export class Store {
  constructor(directory, { encrypt, decrypt }) {
    this.directory = directory;
    this.encrypt = encrypt;
    this.decrypt = decrypt;
    this.settings = { ...defaults };
    this.journal = { calls: [], unresolved: null };
    this.writing = Promise.resolve();
    this.archives = new ArchiveStore(this);
  }
  async init() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const config = await this.read('settings.enc');
    if (config) {
      const saved = JSON.parse(this.decrypt(config));
      this.settings = { ...defaults, ...splitLegacyPrompt(saved) };
      // Older profiles had an implicit SIP server and STUN endpoint.
      if (!Object.hasOwn(saved, 'sipHost') && (saved.sipUsername || saved.sipPassword)) {
        this.settings.sipHost = 'sip.zadarma.com';
        this.settings.sipStunServer = 'stun.zadarma.com:3478';
      }
      if (this.settings.plannerModel.startsWith('gpt-')) this.settings.plannerModel = defaults.plannerModel;
    }
    const journal = await this.read('calls.json');
    if (journal) this.journal = JSON.parse(journal.toString());
    for (const entry of this.journal.calls.filter(call => call.deleting)) {
      // Resume a deletion after an interrupted shutdown. Locked files can be retried in history.
      await this.deleteCallRecord(entry).catch(() => {});
    }
    // A process restart loses the control connection; never silently redial.
    return this;
  }
  async read(name) {
    try { return await readFile(join(this.directory, name)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  write(name, data) {
    const operation = this.writing.then(async () => {
      const path = join(this.directory, name);
      await writeFile(path + '.tmp', data, { mode: 0o600 });
      await chmod(path + '.tmp', 0o600);
      await rename(path + '.tmp', path);
    });
    this.writing = operation.catch(() => {});
    return operation;
  }
  async saveSettings(settings) {
    settings = splitLegacyPrompt(settings);
    await this.write('settings.enc', this.encrypt(JSON.stringify(settings)));
    this.settings = { ...settings };
  }
  async saveJournal() { await this.write('calls.json', JSON.stringify(this.journal)); }
  async deleteCallRecord(entry) {
    entry.deleting = true;
    await this.saveJournal();
    await this.archives.remove(entry.id);
    const index = this.journal.calls.indexOf(entry);
    this.journal.calls[index] = { id: entry.id, deleted: true };
    try { await this.saveJournal(); }
    catch (error) { this.journal.calls[index] = entry; throw error; }
  }
}
