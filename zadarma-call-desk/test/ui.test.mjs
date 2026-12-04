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

test('desktop UI saves speech settings and can delete a planning prompt and a finished archive', async t => {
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
  const plannedMessages = [];
  const service = createService(store, { fetcher: async (url, options) => {
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] });
    if (url.endsWith('/api/chat')) {
      plannedMessages.push(JSON.parse(options.body).messages);
      return Response.json({ done: true, message: { content: JSON.stringify({
        ready: true, reply: 'Review the plan.', title: 'Ask about opening hours', number: '+12025550123',
        brief: 'Ask about opening hours.', voicemailMessage: 'Please call back about your opening hours.',
      }) } });
    }
    throw new Error('Unexpected external request: ' + url);
  } });
  const connection = await service.listen();
  const html = await readFile('ui/index.html', 'utf8');
  const dom = new JSDOM(html, { url: connection.origin, runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(async () => { dom.window.close(); await service.close(); await rm(directory, { recursive: true, force: true }); });
  const window = dom.window;
  window.callDesk = { session: async () => ({ ...connection, version: '1.5.2', development: true }) };
  window.confirm = () => true;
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
  get('planningPrompt').value = 'Уточняй детали.';
  get('livePrompt').value = 'Говори кратко.';
  get('useSystemPrompt').checked = true;
  get('add-template').click();
  const template = get('template-editor').lastElementChild;
  template.querySelector('.template-name').value = 'Reschedule an appointment';
  template.querySelector('.template-text').value = 'Call [number] and ask to reschedule my appointment to [day].';
  get('plan-preview-request').value = 'Call +12025550123 and ask what time they open.';
  get('preview-plan').click();
  await until(() => !get('preview-plan').disabled && get('plan-preview-result').querySelector('.plan'));
  assert.equal(get('plan-preview-result').querySelector('button'), null);
  assert.equal(store.settings.planningPrompt, '');
  assert.match(plannedMessages[0][0].content, /Уточняй детали/);
  assert.doesNotMatch(plannedMessages[0][0].content, /Говори кратко/);
  get('archiveEnabled').checked = true; get('recordAudio').checked = true;
  get('detectCallLanguage').checked = true;
  get('sipHost').value = 'edge.example.test';
  get('sipPort').value = '5443';
  get('sipDomain').value = 'accounts.example.test';
  get('sipAuthUsername').value = 'login@example.test';
  get('sipPassword').value = 'new-dummy-local';
  get('settings-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await until(() => store.settings.speechLanguage === 'ru' && !get('save-settings').disabled);
  assert.equal(store.settings.planningPrompt, get('planningPrompt').value);
  assert.equal(store.settings.livePrompt, get('livePrompt').value);
  assert.equal(store.settings.useSystemPrompt, true); assert.equal(store.settings.recordAudio, true);
  assert.equal(store.settings.detectCallLanguage, true);
  const reopened = await new Store(directory, codec).init(); assert.equal(reopened.settings.voiceId, 'ru_RU-denis-medium');
  assert.equal(reopened.settings.requestTemplates.at(-1).name, 'Reschedule an appointment');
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
  window.document.querySelector('.delete-call').click();
  await until(() => get('archive-detail').classList.contains('hidden') && !window.document.querySelector('.delete-call'));
  assert.equal(await store.archives.read(entry.id).catch(error => error.code), 'ENOENT');
  window.document.querySelector('[data-view=assistant]').click();
  get('request-template').value = '2';
  get('request-template').dispatchEvent(new window.Event('change'));
  assert.equal(get('prompt').value, reopened.settings.requestTemplates[2].text);
  assert.equal(get('prompt').value.slice(get('prompt').selectionStart, get('prompt').selectionEnd), '[number]');
  assert.equal(plannedMessages.length, 1);
  const removed = 'Call +12025550123 and ask whether Saturday is possible. If nobody answers, leave a voicemail.';
  const kept = 'Call +12025550123 and ask what time they open.';
  const send = text => {
    get('prompt').value = text;
    get('chat-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  };
  send(removed);
  await until(() => !get('send').disabled && get('messages').querySelector('.plan'));
  assert.match(get('messages').querySelector('.plan').textContent, /Please call back about your opening hours/);
  send(kept);
  await until(() => !get('send').disabled && get('messages').querySelectorAll('.plan').length === 2);
  window.document.querySelector('.delete-prompt').click();
  await until(() => !get('send').disabled && !get('messages').querySelector('.plan'));
  assert.ok(!get('messages').textContent.includes(removed));
  assert.ok(get('messages').textContent.includes(kept));
  send('Ask about Sunday.');
  await until(() => !get('send').disabled && plannedMessages.length === 4);
  assert.ok(!plannedMessages.at(-1).some(message => message.content === removed));
  assert.ok(plannedMessages.at(-1).some(message => message.content === kept));
  const noVoicemail = get('messages').querySelector('.plan');
  assert.match(noVoicemail.textContent, /Call without voicemail/);
  noVoicemail.querySelector('button.secondary').click();
  assert.equal(get('voicemail-request').open, true);
  assert.equal(window.document.activeElement, get('voicemail-text'));
  get('voicemail-text').value = 'Please call me back about Sunday.';
  send('');
  await until(() => !get('send').disabled && plannedMessages.length === 5);
  assert.match(get('messages').lastElementChild.textContent, /Please call me back about Sunday/);
  assert.match(get('messages').lastElementChild.textContent, /Call with voicemail ready/);
  assert.ok(!plannedMessages.at(-1).some(message => message.content.includes('Please call me back about Sunday')));
  window.document.querySelector('[data-view=settings]').click();
  window.document.querySelector('[data-reset-prompt=planningPrompt]').click();
  assert.equal(get('planningPrompt').value, '');
  assert.equal(get('livePrompt').value, 'Говори кратко.');

  const updates = [];
  const appFetch = window.fetch;
  window.fetch = (url, options) => {
    if (!String(url).startsWith('/api/calls/ui-decision/')) return appFetch(url, options);
    updates.push({ action: String(url).split('/').at(-1), ...JSON.parse(options.body) });
    return Promise.resolve(Response.json({ state: 'sent' }));
  };
  const context = dom.getInternalVMContext();
  vm.runInContext(`setCall({ id: 'ui-decision', state: 'answered' });
    processEvents([{ cursor: 1, type: 'decision_requested', delegationId: 'decision-1', question: 'Which option?' }]);`, context);
  send('Choose the option for appointments.');
  await until(() => !get('send').disabled && updates.length === 1);
  assert.deepEqual(updates[0], { action: 'steer', text: 'Choose the option for appointments.' });
  vm.runInContext(`processEvents([{ cursor: 2, type: 'decision_requested', delegationId: 'decision-2', question: 'What should I tell them?' }]);`, context);
  get('prompt').value = 'Thursday at two works.';
  get('relay-answer').click();
  await until(() => !get('send').disabled && updates.length === 2);
  assert.deepEqual(updates[1], { action: 'say', text: 'Thursday at two works.', delegationId: 'decision-2' });
});
