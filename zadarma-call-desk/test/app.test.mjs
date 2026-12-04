import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Store } from '../src/store.mjs';
import { defaults, validateSettings, publicSettings, liveConfig } from '../src/config.mjs';
import { createService } from '../src/service.mjs';
import { LiveConversation, LiveCall, liveSession } from '../src/live.mjs';
import { planCall } from '../src/planner.mjs';

const configured = { ...defaults, openaiKey: 'test-openai-key', sipHost: 'edge.example.test', sipPort: 5443,
  sipDomain: 'accounts.example.test', sipUsername: '123456', sipAuthUsername: 'login@example.test',
  sipPassword: 'test-sip-password', callerNumber: '+14165550100', allowedPrefixes: '+1', ownerName: 'Alex' };

async function makeStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'call-desk-test-'));
  const key = randomBytes(32);
  const codec = {
    encrypt(text) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), encrypted]); },
    decrypt(buffer) { const cipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12)); cipher.setAuthTag(buffer.subarray(12, 28)); return Buffer.concat([cipher.update(buffer.subarray(28)), cipher.final()]).toString(); },
  };
  const store = await new Store(directory, codec).init();
  t.after(async () => { await store.beforeCleanup?.(); await store.archives.flush().catch(() => {}); await store.writing; await rm(directory, { recursive: true, force: true }); });
  return { store, codec, directory };
}
class FakeCall extends LiveConversation {
  constructor(config, number, brief, options) {
    super(options);
    if (!/^\+[1-9]\d{6,14}$/.test(number) || !config.dialPrefixes.some(p => number.startsWith(p))) throw new Error('Destination prefix is not allowed.');
    if (typeof brief !== 'string' || !brief.trim()) throw new Error('Brief required.');
  }
  async start() { FakeCall.starts++; this.handleEvent({ type: 'transport.answered' }); return this.snapshot(); }
  hangup() { this.finish('ended', 'Test hangup confirmed.'); return Promise.resolve(this.snapshot()); }
}
FakeCall.starts = 0;
async function fixture(t, overrides = {}) {
  const { store, codec, directory } = await makeStore(t);
  await store.saveSettings(configured);
  const service = createService(store, { Call: FakeCall, ...overrides });
  const connection = await service.listen();
  store.beforeCleanup = () => service.close();
  const request = async (path, body, headers = {}) => {
    const response = await fetch(connection.origin + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${connection.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: response.status, body: await response.json() };
  };
  return { store, codec, directory, service, connection, request };
}
const callBody = () => ({ number: '+14165550123', brief: 'Ask about opening hours. Do not commit to anything.', requestId: randomUUID(), confirmed: true });

test('SIP configuration uses the configured TLS endpoint and account identity without exposing secrets', () => {
  const config = liveConfig(configured);
  assert.equal(config.trunk.provider_url, 'sips:edge.example.test:5443');
  assert.equal(config.sip.domain, 'accounts.example.test');
  assert.equal(config.sip.username, '123456');
  assert.equal(config.sip.authUsername, 'login@example.test');
  const exposed = JSON.stringify(publicSettings(configured));
  assert.ok(!exposed.includes(configured.openaiKey));
  assert.ok(!exposed.includes(configured.sipPassword));
});
test('changing the SIP credential destination requires a new password', () => {
  for (const change of [{ sipHost: 'other.example.test' }, { sipPort: 5061 }, { sipDomain: '' },
    { sipUsername: 'other' }, { sipAuthUsername: '' }]) {
    const changed = validateSettings(change, configured);
    assert.equal(changed.sipPassword, '');
    assert.throws(() => liveConfig(changed), /complete your SIP settings/);
    assert.equal(validateSettings({ ...change, sipPassword: 'replacement' }, configured).sipPassword, 'replacement');
  }
  for (const invalid of [{ sipHost: 'sips:example.test' }, { sipHost: 'edge.example.test:5061' },
    { sipDomain: 'example.test;transport=udp' }, { sipPort: 65536 }, { sipStunServer: 'stun.example.test:0' }]) {
    assert.throws(() => validateSettings(invalid, configured));
  }
});
test('existing encrypted profiles retain their original SIP settings during upgrade', async t => {
  const { store, directory, codec } = await makeStore(t);
  const old = { sipUsername: '123456', sipPassword: 'legacy-test-password', allowedPrefixes: '+1' };
  await store.saveSettings(old);
  const reopened = await new Store(directory, codec).init();
  assert.equal(reopened.settings.sipHost, 'sip.zadarma.com');
  assert.equal(reopened.settings.sipPort, 5061);
  assert.equal(reopened.settings.sipStunServer, 'stun.zadarma.com:3478');
  assert.equal(reopened.settings.sipPassword, old.sipPassword);
  assert.equal(liveConfig(reopened.settings).sip.authUsername, old.sipUsername);
});
test('settings reject invalid destinations, prefixes and limits; blank secrets are preserved', () => {
  for (const value of [{ maxMinutes: 31 }, { maxMinutes: 1.5 }, { allowedPrefixes: '*' }, { callerNumber: '4165550123' }]) assert.throws(() => validateSettings(value, configured));
  const value = validateSettings({ openaiKey: '', sipPassword: '', maxMinutes: 7 }, configured);
  assert.equal(value.openaiKey, configured.openaiKey);
  assert.equal(value.sipPassword, configured.sipPassword);
});
test('encrypted settings survive restart without plaintext credentials on disk', async t => {
  const { store, directory, codec } = await makeStore(t);
  await store.saveSettings(configured);
  const raw = await readFile(join(directory, 'settings.enc'));
  assert.ok(!raw.includes(Buffer.from(configured.openaiKey)));
  assert.ok(!raw.includes(Buffer.from(configured.sipPassword)));
  const reopened = await new Store(directory, codec).init();
  assert.deepEqual(reopened.settings, configured);
});
test('API denies missing auth and foreign browser origins; status contains no passwords', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/status', undefined, { Authorization: '' })).code, 401);
  assert.equal((await f.request('/api/status', undefined, { Origin: 'https://example.com' })).code, 403);
  assert.equal((await f.request('/api/status', undefined, { 'Sec-Fetch-Site': 'cross-site' })).code, 403);
  const result = await f.request('/api/status');
  assert.equal(result.body.configured, true);
  assert.ok(!JSON.stringify(result.body).includes(configured.sipPassword));
});
test('a real call requires confirmation, allowed destination and complete setup', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/calls', { ...callBody(), confirmed: false })).code, 400);
  assert.equal((await f.request('/api/calls', { ...callBody(), number: '+442079460123' })).code, 400);
  f.store.settings.sipPassword = '';
  assert.equal((await f.request('/api/calls', callBody())).code, 400);
});
test('repeated and concurrent call requests dial once and another active call is rejected', async t => {
  const f = await fixture(t);
  const body = callBody();
  const before = FakeCall.starts;
  const [a, b] = await Promise.all([f.request('/api/calls', body), f.request('/api/calls', body)]);
  assert.equal(a.code, 200); assert.equal(b.code, 200);
  assert.equal(a.body.id, b.body.id);
  assert.equal(FakeCall.starts, before + 1);
  assert.equal((await f.request('/api/calls', callBody())).code, 400);
  assert.equal((await f.request(`/api/calls/${body.requestId}/hangup`, {})).body.state, 'ended');
});
test('a persisted request ID never redials after app restart', async t => {
  const f = await fixture(t);
  const body = callBody();
  await f.request('/api/calls', body);
  await f.request(`/api/calls/${body.requestId}/hangup`, {});
  await f.store.writing;
  const restarted = await new Store(f.directory, f.codec).init();
  const service = createService(restarted, { Call: FakeCall });
  const connection = await service.listen();
  t.after(() => service.close());
  const before = FakeCall.starts;
  const result = await fetch(connection.origin + '/api/calls', { method: 'POST', headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  assert.equal(result.previousRequest, true);
  assert.equal(FakeCall.starts, before);
});
test('crash recovery blocks new real calls until provider state is explicitly checked', async t => {
  const f = await fixture(t);
  f.store.journal.unresolved = { id: randomUUID(), number: '+14165550123', reason: 'Unconfirmed.' };
  await f.store.saveJournal();
  assert.equal((await f.request('/api/calls', callBody())).code, 400);
  assert.equal((await f.request('/api/recovery', {})).code, 400);
  assert.equal((await f.request('/api/recovery', { checkedProvider: true })).code, 200);
  assert.equal((await f.request('/api/calls', callBody())).code, 200);
});
test('demo needs no credentials and invokes no external API', async t => {
  let requests = 0;
  const f = await fixture(t, { fetcher: () => { requests++; throw new Error('No network expected'); } });
  f.store.settings = { ...defaults };
  const result = await f.request('/api/calls', { demo: true, requestId: randomUUID() });
  assert.equal(result.code, 200); assert.equal(result.body.demo, true);
  await f.request(`/api/calls/${result.body.id}/hangup`, {});
  assert.equal(requests, 0);
});
test('call event cursor is validated and settings cannot change during a call', async t => {
  const f = await fixture(t);
  const result = await f.request('/api/calls', callBody());
  assert.equal((await f.request(`/api/calls/${result.body.id}?after=999999`)).code, 400);
  assert.equal((await f.request('/api/settings', { ownerName: 'New name' })).code, 400);
  assert.equal((await f.request(`/api/calls/${result.body.id}?after=0`)).body.events[0].type, 'transport.answered');
});
test('the planner cannot invent a destination and sends structured nonstored requests', async () => {
  let payload;
  const fetcher = async (_url, options) => {
    if (_url.endsWith('/api/tags')) return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] });
    payload = JSON.parse(options.body);
    return Response.json({ done: true, message: { content: JSON.stringify({ reply: 'Ready.', ready: true, title: 'Opening hours', number: '+14165550123', brief: 'Ask about opening hours.' }) } });
  };
  const result = await planCall([{ role: 'user', content: 'Call +1 (416) 555-0123 and ask about opening hours.' }], configured, fetcher);
  assert.equal(result.number, '+14165550123');
  assert.equal(payload.stream, false);
  assert.equal(payload.format.additionalProperties, false);
  assert.equal(payload.model, defaults.plannerModel);
  await assert.rejects(planCall([{ role: 'user', content: 'Call the dentist' }], configured, fetcher), /exact destination/);
});
test('planning and API access checks do not create a SIP call', async t => {
  const f = await fixture(t, { fetcher: async url => {
    assert.ok(!url.includes('/live/sessions'));
    return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] });
  } });
  const before = FakeCall.starts;
  assert.equal((await f.request('/api/check', {})).code, 200);
  assert.equal(FakeCall.starts, before);
});
test('a follow-up that revokes voicemail invalidates the earlier call card', async t => {
  let ready = true;
  const f = await fixture(t, { fetcher: async url => url.endsWith('/api/tags')
    ? Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] })
    : Response.json({ done: true, message: { content: JSON.stringify({
      ready, reply: ready ? 'Review the call.' : 'What should I ask?', title: 'Opening hours',
      number: '+14165550123', brief: 'Ask about opening hours.', voicemailMessage: '',
    }) } }) });
  const messages = [{ role: 'user', content: 'Call +14165550123. If you reach voicemail, leave this message: “Please call me back.”' }];
  const planned = await f.request('/api/plan', { messages });
  assert.equal(planned.body.voicemailMessage, 'Please call me back.');
  ready = false;
  messages.push({ role: 'user', content: 'Do not leave a voicemail.' });
  assert.equal((await f.request('/api/plan', { messages })).body.planId, null);
  const before = FakeCall.starts;
  const stale = await f.request('/api/calls', { planId: planned.body.planId, requestId: randomUUID(), confirmed: true });
  assert.match(stale.body.error, /plan expired/i);
  assert.equal(FakeCall.starts, before);
});
test('an explicit voicemail field stays tied to the destination and reaches only the confirmed call', async t => {
  const number = '+14165550123';
  const voicemail = 'Hello. Please call +14165550124 back about Thursday.';
  let chosenNumber = number;
  let sentToWorker;
  const f = await fixture(t, {
    Call: class extends FakeCall {
      constructor(config, destination, brief, options) {
        super(config, destination, brief, options);
        sentToWorker = { destination, voicemail: options.voicemailMessage };
      }
    },
    fetcher: async (url, options) => {
      if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] });
      assert.ok(!options.body.includes(voicemail));
      return Response.json({ done: true, message: { content: JSON.stringify({
        ready: true, reply: 'Review the call.', title: 'Opening hours', number: chosenNumber,
        brief: 'Ask about opening hours.', voicemailMessage: 'This model-generated draft must not be used.',
      }) } });
    },
  });
  const prompt = { role: 'user', content: `Call ${number} to ask about opening hours.` };
  const messages = [prompt, { role: 'user', content: 'If you reach voicemail, leave the message below.', voicemail }];
  const prepared = await f.request('/api/plan', { messages });
  assert.equal(prepared.code, 200);
  assert.equal(prepared.body.voicemailMessage, voicemail);
  const confirm = { planId: prepared.body.planId, requestId: randomUUID() };
  assert.equal((await f.request('/api/calls', confirm)).code, 400);
  assert.equal(sentToWorker, undefined);
  assert.equal((await f.request('/api/calls', { ...confirm, confirmed: true })).code, 200);
  assert.deepEqual(sentToWorker, { destination: number, voicemail });
  assert.equal((await f.store.archives.read(confirm.requestId)).voicemailMessage, voicemail);
  chosenNumber = '+14165550124';
  const mismatch = await f.request('/api/plan', { messages });
  assert.equal(mismatch.code, 400);
  assert.match(mismatch.body.error, /cannot invent or change the number/);
});
test('a plan preview uses draft preferences without saving them or replacing the reviewed call', async t => {
  const prompts = [];
  const number = '+14165550123';
  const f = await fixture(t, { fetcher: async (url, options) => {
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion'] }] });
    prompts.push(JSON.parse(options.body).messages[0].content);
    return Response.json({ done: true, message: { content: JSON.stringify({
      ready: true, reply: 'Review the call.', title: 'Hours', number, brief: 'Ask about hours.', voicemailMessage: 'Please call back.',
    }) } });
  } });
  const request = `Call ${number} and ask about opening hours.`;
  const { body: approved } = await f.request('/api/plan', { messages: [{ role: 'user', content: request }] });
  const before = FakeCall.starts;
  const preview = await f.request('/api/plan/preview', { request, planningPrompt: 'Please plan briefly.', useSystemPrompt: true });
  assert.equal(preview.code, 200);
  assert.equal(preview.body.ready, true);
  assert.equal(preview.body.planId, undefined);
  assert.equal(preview.body.voicemailMessage, '');
  assert.match(prompts.at(-1), /Please plan briefly/);
  assert.equal(f.store.settings.planningPrompt, '');
  assert.equal(FakeCall.starts, before);
  const call = await f.request('/api/calls', { planId: approved.planId, requestId: randomUUID(), confirmed: true });
  assert.equal(call.code, 200);
  assert.equal(FakeCall.starts, before + 1);
});
test('disconnect requires confirmation and removes saved credentials', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/disconnect', {})).code, 400);
  const result = await f.request('/api/disconnect', { confirmed: true });
  assert.equal(result.body.configured, false);
  assert.equal(result.body.settings.hasOpenaiKey, false);
  assert.equal(result.body.settings.hasSipPassword, false);
  const reopened = await new Store(f.directory, f.codec).init();
  assert.equal(reopened.settings.openaiKey, '');
});
test('voice session discloses AI role and has client delegation with storage disabled', () => {
  const session = liveSession('Ask about opening hours.');
  assert.equal(session.store, false);
  assert.equal(session.delegation.type, 'client');
  assert.match(session.instructions, /introduce yourself as an AI assistant/);
});
test('uncertain live creation is never retried or reported as a confirmed failure', async () => {
  let attempts = 0;
  const call = new LiveCall(liveConfig(configured), '+14165550123', 'Ask opening hours.', { fetch: async () => { attempts++; throw new Error('Network lost'); } });
  const result = await call.start();
  assert.equal(attempts, 1);
  assert.equal(result.state, 'unconfirmed');
});
test('long polling releases on delegation and preserves transcript events', async () => {
  const call = new LiveConversation();
  call.state = 'answered';
  const pending = call.waitForEvents(0, { waitMs: 1000, important: true, signal: new AbortController().signal });
  call.handleEvent({ type: 'session.input_transcript.delta', delta: 'Would Tuesday work?' });
  call.handleEvent({ type: 'session.delegation.created', delegation: { target: 'client', id: 'decision-1' } });
  const result = await pending;
  assert.equal(result.events[0].text, 'Would Tuesday work?');
  assert.equal(result.events[1].type, 'decision_requested');
  call.finish('ended', 'Done');
});
