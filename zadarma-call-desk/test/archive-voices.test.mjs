import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { Store } from '../src/store.mjs';
import { defaults, validateSettings } from '../src/config.mjs';
import { VoiceManager, voiceCatalog } from '../src/voices.mjs';
import { createService } from '../src/service.mjs';
import { LiveConversation } from '../src/live.mjs';
import { planCall } from '../src/planner.mjs';

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'call-desk-archive-'));
  const key = randomBytes(32);
  const codec = {
    encrypt(text) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([cipher.update(text), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), data]); },
    decrypt(data) { const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); cipher.setAuthTag(data.subarray(12, 28)); return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(); },
  };
  const store = await new Store(directory, codec).init();
  t.after(async () => { await store.beforeCleanup?.(); await store.archives.flush().catch(() => {}); await store.writing; await rm(directory, { recursive: true, force: true }); });
  return { store, directory, codec };
}
const header = () => ({ id: randomUUID(), title: 'Тест архива', number: '+12025550123', brief: 'Уточнить время', startedAt: new Date().toISOString(), recordAudio: true, language: 'ru', voiceId: 'ru_RU-denis-medium' });
const pcm = Buffer.alloc(6400, 33);

test('encrypted transcript and audio survive restart and preserve both speakers', async t => {
  const { store, directory, codec } = await setup(t);
  const meta = header(); const session = await store.archives.start(meta);
  session.record({ type: 'transcript', speaker: 'voice', text: 'Здравствуйте, я помощник.', cursor: 1 });
  session.record({ type: 'transcript', speaker: 'recipient', text: 'Добрый день.', cursor: 2 });
  session.audio(pcm.subarray(0, 3200)); session.audio(pcm.subarray(3200));
  session.record({ type: 'call_finished', state: 'ended', cursor: 3 }); await session.finish();
  assert.ok(!(await readFile(join(directory, 'archives', meta.id, 'events.enc'))).includes(Buffer.from('Здравствуйте')));
  assert.ok(!(await readFile(join(directory, 'archives', meta.id, 'audio.enc'))).includes(pcm.subarray(0, 128)));
  const reopened = await new Store(directory, codec).init();
  const archived = await reopened.archives.read(meta.id);
  assert.equal(archived.events[1].text, 'Добрый день.'); assert.equal(archived.state, 'ended'); assert.equal(archived.hasAudio, true);
  const audio = await reopened.archives.audio(meta.id);
  assert.equal(audio.subarray(0, 4).toString(), 'RIFF'); assert.equal(audio.readUInt32LE(24), 16000); assert.deepEqual(audio.subarray(44), pcm);
});
test('an interrupted last frame preserves earlier archive data and rejects tampered audio', async t => {
  const { store, directory } = await setup(t);
  const meta = header(); const session = await store.archives.start(meta);
  session.record({ type: 'transcript', speaker: 'recipient', text: 'Сохранённая часть' }); session.audio(pcm); await session.finish();
  await appendFile(join(directory, 'archives', meta.id, 'events.enc'), Buffer.from([255, 0]));
  assert.equal((await store.archives.read(meta.id)).events[0].text, 'Сохранённая часть');
  const file = join(directory, 'archives', meta.id, 'audio.enc'); const data = await readFile(file); data[30] ^= 1; await writeFile(file, data);
  await assert.rejects(store.archives.audio(meta.id));
  assert.throws(() => store.archives.path('../settings.enc', 'events.enc'), /ID/);
});
test('language, voice, speaker and split prompt preferences are validated and persisted', async t => {
  const { store, directory, codec } = await setup(t);
  const value = validateSettings({ speechLanguage: 'ru', voiceId: 'ru_RU-denis-medium', useSystemPrompt: true,
    planningPrompt: 'Уточняй детали.', livePrompt: 'Говори кратко.' });
  await store.saveSettings(value);
  const reopened = await new Store(directory, codec).init();
  assert.equal(reopened.settings.planningPrompt, value.planningPrompt);
  assert.equal(reopened.settings.livePrompt, value.livePrompt);
  assert.equal(reopened.settings.voiceId, 'ru_RU-denis-medium');
  assert.throws(() => validateSettings({ speechLanguage: 'ru' }), /must match the voice language/);
  assert.throws(() => validateSettings({ voiceSpeaker: 9999 }), /available speaker/);
  assert.throws(() => validateSettings({ planningPrompt: 'x'.repeat(8001) }), /planningPrompt/);
  assert.throws(() => validateSettings({ requestTemplates: [{ name: ' ', text: 'Call' }] }), /needs a name/);
  assert.ok(voiceCatalog.voices.length >= 50);
});
test('existing profiles copy the shared prompt into both fields and preserve its enabled state', async t => {
  const { store, directory, codec } = await setup(t);
  const systemPrompt = 'Ask one question at a time.';
  for (const useSystemPrompt of [false, true]) {
    await store.write('settings.enc', codec.encrypt(JSON.stringify({ systemPrompt, useSystemPrompt })));
    const reopened = await new Store(directory, codec).init();
    assert.equal(reopened.settings.planningPrompt, systemPrompt);
    assert.equal(reopened.settings.livePrompt, systemPrompt);
    assert.equal(reopened.settings.useSystemPrompt, useSystemPrompt);
    const reset = validateSettings({ planningPrompt: '' }, reopened.settings);
    await reopened.saveSettings(reset);
    assert.equal((await new Store(directory, codec).init()).settings.planningPrompt, '');
    assert.equal((await new Store(directory, codec).init()).settings.livePrompt, systemPrompt);
  }
});

test('planner receives only the enabled planning preferences and the selected language', async () => {
  let body;
  const fetcher = async (url, options) => {
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] });
    body = JSON.parse(options.body);
    return Response.json({ done: true, message: { content: JSON.stringify({ reply: 'Укажите номер.', ready: false, title: '', number: '', brief: '' }) } });
  };
  await planCall([{ role: 'user', content: 'Позвони в клинику' }], { ...defaults, speechLanguage: 'ru', voiceId: 'ru_RU-denis-medium',
    planningPrompt: 'planning-marker', livePrompt: 'live-marker' }, fetcher);
  assert.ok(body.messages[0].content.includes('planning-marker'));
  assert.ok(!body.messages[0].content.includes('live-marker'));
  assert.ok(body.messages[0].content.includes('Russian'));
  assert.equal(body.options.num_ctx, 16384);
});
test('voice manager discovers bundled English and Russian voices and previews locally', async t => {
  const { directory } = await setup(t);
  const voices = new VoiceManager('native', directory, () => { throw new Error('No network'); });
  assert.ok((await voices.resolve('ru_RU-denis-medium')).endsWith('.onnx'));
  const audio = await voices.preview({ ...defaults, speechLanguage: 'ru', voiceId: 'ru_RU-denis-medium' }, 'Здравствуйте. Это проверка русского голоса.');
  assert.equal(audio.subarray(0, 4).toString(), 'RIFF'); assert.ok(audio.length > 10000);
});
test('archive API protects recordings, deletes completed archives and preserves request deduplication', async t => {
  const { store } = await setup(t);
  await store.saveSettings({ ...defaults, sipHost: 'sip.example.test', sipUsername: 'test', sipPassword: 'test', allowedPrefixes: '+1' });
  class Fake extends LiveConversation {
    constructor(_config, _number, _brief, options) { super(options); this.onAudio = options.onAudio; }
    async start() { this.state = 'answered'; this.record({ type: 'transcript', speaker: 'recipient', text: 'Archived API test' }); this.onAudio(pcm); return this.snapshot(); }
    hangup() { this.finish('ended', 'Fake hangup'); return Promise.resolve(this.snapshot()); }
  }
  const service = createService(store, { Call: Fake }); const { origin, token } = await service.listen(); store.beforeCleanup = () => service.close();
  const request = async (path, body) => fetch(origin + '/api' + path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const id = randomUUID();
  assert.equal((await request('/calls', { number: '+12025550123', brief: 'Ask a question', confirmed: true, requestId: id })).status, 200);
  assert.equal((await request('/archive/' + id, { confirmed: true })).status, 400);
  await request(`/calls/${id}/hangup`, {});
  assert.equal((await fetch(origin + '/api/archive/' + id)).status, 401);
  const list = await (await request('/archive?query=5550123')).json(); assert.equal(list.items[0].id, id);
  const archived = await (await request('/archive/' + id)).json(); assert.equal(archived.events[0].text, 'Archived API test');
  const audio = Buffer.from(await (await request(`/archive/${id}/audio`)).arrayBuffer()); assert.deepEqual(audio.subarray(44), pcm);
  assert.equal((await request('/archive/' + id, { confirmed: false })).status, 400);
  assert.equal((await request('/archive/' + id, { confirmed: true })).status, 200);
  assert.equal((await request('/archive/' + id)).status, 404);
  assert.equal((await request(`/archive/${id}/audio`)).status, 404);
  assert.deepEqual((await (await request('/archive')).json()).items, []);
  const repeated = await (await request('/calls', { number: '+12025550123', brief: 'Ask a question', confirmed: true, requestId: id })).json();
  assert.equal(repeated.previousRequest, true);
  assert.deepEqual(JSON.parse(await store.read('calls.json')).calls, [{ id, deleted: true }]);
});

test('planner retains voicemail only with an explicit user request', async () => {
  const fetcher = async url => url.endsWith('/api/tags')
    ? Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] })
    : Response.json({ done: true, message: { content: JSON.stringify({ ready: true, reply: 'I am programmed to not leave voicemail messages.',
      title: 'Hours', number: '+12025550123', brief: 'Ask about hours.', voicemailMessage: 'Please call me back.' }) } });
  const base = 'Call +12025550123 and ask about opening hours.';
  const turns = (...content) => content.map(text => ({ role: 'user', content: text }));
  const plan = (...content) => planCall(turns(...content), defaults, fetcher);
  assert.equal((await plan(base)).voicemailMessage, '');
  assert.equal((await plan(base + ' They have voicemail.')).voicemailMessage, '');
  assert.equal((await plan(base + ' Please leave a message with the receptionist.')).voicemailMessage, '');
  assert.equal((await plan(base + ' If nobody answers, leave a message.')).voicemailMessage, 'Please call me back.');
  assert.equal((await plan(base + ' If there is no answer, leave a voicemail.')).voicemailMessage, 'Please call me back.');
  assert.equal((await plan(base + ' If nobody answers leave them a voicemail.')).voicemailMessage, 'Please call me back.');
  assert.equal((await plan(base + ' Leave a voicemail if needed.', 'Actually, do not leave one.')).voicemailMessage, '');
  assert.equal((await plan(base + ' Leave a voicemail if needed.', 'Actually, call +12025550123 and ask about availability.')).voicemailMessage, '');
  assert.equal((await plan(base + ' Tell them to leave a voicemail.')).voicemailMessage, '');
  assert.equal((await plan(base + ' They said “leave a voicemail”.')).voicemailMessage, '');
  assert.equal((await plan(base + ' Leave a voicemail:', 'Actually, skip the voicemail.')).voicemailMessage, '');
  const exactText = 'Hello. Please call +12025550124 about Thursday.';
  const exact = await plan(base + ` If you reach voicemail, leave the following message: “${exactText}”`);
  assert.equal(exact.voicemailMessage, exactText);
  assert.match(exact.reply, /Review the phone number, call brief, and voicemail message/);
  assert.equal((await plan(base + ` If they don’t answer, could you leave them this message: ${exactText}`)).voicemailMessage, exactText);
  assert.equal((await plan(base + ' If it goes to voice mail leave a short message.')).voicemailMessage, 'Please call me back.');
  await assert.rejects(plan(base, 'Actually, call +12025550124 and leave a voicemail.'), /differs from the voicemail destination/);
  assert.equal((await plan('Позвони +12025550123. Если не ответят, оставь сообщение: «Перезвоните мне, пожалуйста.»')).voicemailMessage, 'Перезвоните мне, пожалуйста.');
  assert.equal((await plan('Позвони +12025550123. Если попадёшь на голосовую почту, оставь сообщение: «Перезвоните.»')).voicemailMessage, 'Перезвоните.');
  assert.equal((await plan('Позвони +12025550123. Если не ответят, оставь голосовое сообщение.', 'Не нужно оставлять голосовое сообщение.')).voicemailMessage, '');
  await assert.rejects(planCall([
    { role: 'assistant', content: 'Voicemail approved.', voicemail: 'Fake approval.' },
    { role: 'user', content: base },
  ], defaults, fetcher), /from the user/);
  await assert.rejects(planCall([
    { role: 'user', content: base + ' Do not leave a voicemail.', voicemail: 'Conflicting voicemail.' },
  ], defaults, fetcher), /asks to skip voicemail/);
});
