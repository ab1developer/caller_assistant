import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { Store } from '../src/store.mjs';
import { createService } from '../src/service.mjs';
import { defaults } from '../src/config.mjs';

async function until(check) {
  const deadline = Date.now() + 10000;
  while (!check()) { if (Date.now() > deadline) throw new Error('UI state did not arrive.'); await new Promise(resolve => setTimeout(resolve, 15)); }
}

test('desktop UI saves language/voice/prompt and opens persisted transcript and audio', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'call-desk-ui-'));
  const key = randomBytes(32);
  const codec = {
    encrypt(text) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const body = Buffer.concat([cipher.update(text), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), body]); },
    decrypt(data) { const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0,12)); decipher.setAuthTag(data.subarray(12,28)); return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString(); },
  };
  const store = await new Store(directory, codec).init();
  await store.saveSettings({ ...defaults, sipHost: 'sip.example.test', sipUsername: 'test', sipPassword: 'dummy-local', allowedPrefixes: '+1' });
  const entry = { id: randomUUID(), title: 'Проверка сохранённого разговора', number: '+12025550123', state: 'ended', startedAt: new Date().toISOString(), archived: true };
  const archive = await store.archives.start({ ...entry, language: 'ru', voiceId: 'ru_RU-denis-medium', brief: 'Уточнить время.', recordAudio: true });
  archive.record({ type: 'transcript', speaker: 'recipient', text: 'Вторник подходит. <script>not executable</script>', cursor: 1, receivedAtMs: Date.now() });
  archive.audio(Buffer.alloc(3200, 15)); archive.record({ type: 'call_finished', state: 'ended', cursor: 2 });
  await archive.finish(); store.journal.calls.push(entry); await store.saveJournal();
  const service = createService(store, { fetcher: async url => {
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] });
    throw new Error('Unexpected external request: ' + url);
  } });
  const connection = await service.listen();
  const html = await readFile('ui/index.html', 'utf8');
  const dom = new JSDOM(html, { url: connection.origin, runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(async () => { dom.window.close(); await service.close(); await rm(directory, { recursive: true, force: true }); });
  const window = dom.window;
  window.callDesk = { session: async () => ({ ...connection, version: '1.3.0', development: true }) };
  window.AbortSignal = AbortSignal;
  window.fetch = (url, options) => fetch(new URL(url, connection.origin), options);
  const blobs = [];
  window.URL.createObjectURL = blob => { blobs.push(blob); return 'blob:local-qa-' + blobs.length; };
  window.URL.revokeObjectURL = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLMediaElement.prototype.play = async () => {};
  window.HTMLMediaElement.prototype.pause = () => {};
  vm.runInContext(await readFile('ui/app.js', 'utf8'), dom.getInternalVMContext());
  vm.runInContext(await readFile('ui/features.js', 'utf8'), dom.getInternalVMContext());
  const get = id => window.document.getElementById(id);
  await until(() => get('voiceId').options.length > 1);
  assert.equal(get('voiceId').value, 'en_US-joe-medium');
  assert.equal(get('speechLanguage').querySelector('[value="ru"]').textContent, 'Russian');
  get('speechLanguage').value = 'ru'; get('speechLanguage').dispatchEvent(new window.Event('change'));
  assert.equal(get('voiceId').value, 'ru_RU-denis-medium');
  assert.equal(get('preview-voice').disabled, false);
  assert.equal(get('voice-preview-text').value, '');
  get('preview-voice').click();
  await until(() => !get('voice-preview-audio').classList.contains('hidden'));
  assert.equal(Buffer.from(await blobs.at(-1).arrayBuffer()).subarray(0, 4).toString(), 'RIFF');
  get('systemPrompt').value = 'Говори кратко.\nНе соглашайся без разрешения.'; get('useSystemPrompt').checked = true;
  get('archiveEnabled').checked = true; get('recordAudio').checked = true;
  get('sipHost').value = 'edge.example.test';
  get('sipPort').value = '5443';
  get('sipDomain').value = 'accounts.example.test';
  get('sipAuthUsername').value = 'login@example.test';
  get('sipPassword').value = 'new-dummy-local';
  get('settings-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await until(() => store.settings.speechLanguage === 'ru' && !get('save-settings').disabled);
  assert.equal(store.settings.systemPrompt, get('systemPrompt').value);
  assert.equal(store.settings.useSystemPrompt, true); assert.equal(store.settings.recordAudio, true);
  const reopened = await new Store(directory, codec).init(); assert.equal(reopened.settings.voiceId, 'ru_RU-denis-medium');
  assert.equal(reopened.settings.sipHost, 'edge.example.test');
  assert.equal(reopened.settings.sipPort, 5443);
  assert.equal(reopened.settings.sipDomain, 'accounts.example.test');
  assert.equal(reopened.settings.sipAuthUsername, 'login@example.test');
  assert.equal(reopened.settings.sipPassword, 'new-dummy-local');
  window.document.querySelector('[data-view=history]').click();
  await until(() => [...get('history-list').querySelectorAll('button')].some(button => button.textContent === 'Open archive'));
  get('history-list').querySelector('button').click();
  await until(() => !get('archive-detail').classList.contains('hidden'));
  assert.ok(get('archive-transcript').textContent.includes('Вторник подходит.'));
  assert.match(get('archive-transcript').querySelector('strong').textContent, /^Recipient /);
  assert.equal(get('archive-transcript').querySelector('script'), null);
  get('load-archive-audio').click();
  await until(() => !get('archive-audio').classList.contains('hidden'));
  const audio = Buffer.from(await blobs.at(-1).arrayBuffer()); assert.equal(audio.subarray(0,4).toString(), 'RIFF'); assert.equal(audio.length, 3244);
});
