import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validateSettings, liveConfig } from '../src/config.mjs';
import { localModels, localChat } from '../src/ollama.mjs';
import { LocalCall } from '../src/local-call.mjs';
import { sipFrames, translateSip } from '../src/sip-tunnel.mjs';

test('local setup does not require an OpenAI key and rejects cloud endpoints', () => {
  const settings = { ...defaults, sipHost: 'sip.example.test', sipUsername: 'test', sipPassword: 'test', allowedPrefixes: '+1' };
  assert.ok(liveConfig(settings));
  assert.throws(() => validateSettings({ ollamaOrigin: 'https://ollama.com' }), /local address/);
  assert.throws(() => validateSettings({ plannerModel: 'gpt-oss:120b-cloud' }), /local Ollama/);
});
test('model discovery excludes remote and non-language models', async () => {
  const models = await localModels(defaults, async () => Response.json({ models: [
    { name: 'llama3.1:latest', capabilities: ['completion'] },
    { name: 'remote:latest', remote_model: 'remote', capabilities: ['completion'] },
    { name: 'remote:cloud', capabilities: ['completion'] },
    { name: 'image:latest', capabilities: ['image'] },
  ] }));
  assert.deepEqual(models.map(m => m.name), ['llama3.1:latest']);
});
test('local chat sends no credentials and disables thinking only when supported', async () => {
  let body;
  const result = await localChat({ ...defaults, openaiKey: 'must-not-be-sent' }, [{ role: 'user', content: 'Hello' }], { type: 'object' }, { fetcher: async (url, options) => {
    assert.ok(url.startsWith('http://127.0.0.1:11434/'));
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: defaults.plannerModel, capabilities: ['completion', 'thinking'] }] });
    assert.equal(options.headers.Authorization, undefined);
    assert.ok(!options.body.includes('must-not-be-sent'));
    body = JSON.parse(options.body);
    return Response.json({ done: true, message: { content: '{"reply":"Hello"}' } });
  } });
  assert.equal(body.think, false);
  assert.equal(result.reply, 'Hello');
});
test('SIP framing preserves binary bodies across fragmented and combined messages', () => {
  const output = [];
  const body = Buffer.from([0, 200, 10, 255]);
  const message = Buffer.concat([Buffer.from('SIP/2.0 200 OK\r\nContent-Length: 4\r\n\r\n'), body]);
  const parse = sipFrames((header, value) => output.push({ header, value }));
  parse(message.subarray(0, 11)); parse(Buffer.concat([message.subarray(11), message]));
  assert.equal(output.length, 2); assert.deepEqual(output[0].value, body);
});
test('TLS gateway preserves Digest URI and restores carrier dialog routes', () => {
  const dialogs = new Map();
  const response = 'SIP/2.0 200 OK\r\nVia: SIP/2.0/TLS 127.0.0.1:1000;branch=test\r\nCall-ID: call-one\r\nCSeq: 1 INVITE\r\nRecord-Route: <sip:carrier.example:5061;transport=tls;lr>\r\nContent-Length: 0';
  const internal = translateSip(response, 2222, false, dialogs);
  assert.match(internal, /Record-Route: <sip:127.0.0.1:2222;transport=tcp;lr>/);
  const reinviteResponse = response.replace('CSeq: 1 INVITE', 'CSeq: 2 INVITE')
    .replace('Call-ID:', 'i:').replace(/Record-Route:[^\r\n]+\r\n/, '');
  translateSip(reinviteResponse, 2222, false, dialogs);
  const bye = 'BYE sip:remote@carrier.example;transport=tls SIP/2.0\r\nVia: SIP/2.0/TCP 127.0.0.1:1000\r\nCall-ID: call-one\r\nCSeq: 2 BYE\r\nRoute: <sip:127.0.0.1:2222;transport=tcp;lr>\r\nAuthorization: Digest uri="sip:remote@carrier.example;transport=tls", response="unchanged"\r\nContent-Length: 0';
  const external = translateSip(bye, 2222, true, dialogs);
  assert.ok(external.startsWith('BYE sip:remote@carrier.example;transport=tls SIP/2.0'));
  assert.match(external, /Route: <sip:carrier.example:5061;transport=tls;lr>/);
  assert.ok(!external.includes('127.0.0.1:2222'));
  assert.match(external, /response="unchanged"/);
});
test('local dialogue delegates missing decisions and can relay an exact owner answer', async () => {
  const settings = { ...defaults, sipHost: 'sip.example.test', sipUsername: 'test', sipPassword: 'test', allowedPrefixes: '+1',
    planningPrompt: 'planning-only', livePrompt: 'live-only' };
  const commands = [];
  const call = new LocalCall(liveConfig(settings), '+14165550123', 'Ask for Monday; check before another day.', { fetch: async (url, options) => {
    assert.ok(url.startsWith(settings.ollamaOrigin));
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: settings.plannerModel, capabilities: ['completion'] }] });
    const body = JSON.parse(options.body);
    assert.match(body.messages[0].content, /live-only/);
    assert.doesNotMatch(body.messages[0].content, /planning-only/);
    assert.equal(body.options.num_ctx, 16384);
    return Response.json({ done: true, message: { content: JSON.stringify({ speech: 'Let me check.', needsOwner: true, question: 'Would Tuesday work?', endCall: false }) } });
  } });
  call.worker = { exitCode: 0, stdin: { writable: true, write: line => commands.push(JSON.parse(line)), end() {} } };
  call.state = 'answered';
  call.pending.push({ role: 'user', content: 'Tuesday is available instead.' });
  await call.respond();
  const decision = call.events.find(e => e.type === 'decision_requested');
  assert.equal(decision.question, 'Would Tuesday work?');
  call.send('say', 'Tuesday at 10 works.', decision.delegationId);
  assert.equal(commands.at(-1).text, 'Tuesday at 10 works.');
  assert.equal(call.waitingOwner, false);
  call.finish('ended', 'Test complete');
});
test('native disconnection does not report confirmed hangup without a carrier acknowledgement', async () => {
  const settings = { ...defaults, sipHost: 'sip.example.test', sipUsername: 'test', sipPassword: 'test', allowedPrefixes: '+1' };
  const call = new LocalCall(liveConfig(settings), '+14165550123', 'Ask opening hours.');
  call.state = 'answered'; call.answered = true; call.attempted = true;
  call.onNative({ type: 'ended', reason: 'Local disconnect' });
  assert.equal(call.state, 'answered');
  const result = await call.waitForEvents(call.cursor, { waitMs: 3500, important: true, signal: new AbortController().signal });
  assert.equal(result.state, 'unconfirmed');
});

function routedCall(t, { reply, ...options } = {}) {
  const settings = { ...defaults, ...options.settings, sipHost: 'sip.example.test', sipUsername: 'test', sipPassword: 'test', allowedPrefixes: '+1' };
  const sent = [];
  const call = new LocalCall(liveConfig(settings), '+14165550123', 'Ask to reschedule an existing appointment.', {
    ...options,
    fetch: async url => url.endsWith('/api/tags')
      ? Response.json({ models: [{ name: settings.plannerModel, capabilities: ['completion'] }] })
      : Response.json({ done: true, message: { content: JSON.stringify(reply) } }),
  });
  call.worker = { exitCode: 0, stdin: { writable: true, write: line => sent.push(JSON.parse(line)), end() {} } };
  call.state = 'answered';
  t.after(() => call.finish('ended', 'Test complete'));
  return { call, sent };
}

test('voicemail requires both a reviewed draft and a recording cue and only plays once', t => {
  const greeting = { type: 'transcript', text: 'Please leave a message after the beep.' };
  const toneOnly = routedCall(t, { voicemailMessage: 'Please call the owner back.' });
  toneOnly.call.onNative({ type: 'mailbox_tone' });
  toneOnly.call.onNative({ type: 'transcript', text: '' });
  assert.equal(toneOnly.sent.length, 0);
  assert.equal(toneOnly.call.waitingOwner, true);

  const unauthorized = routedCall(t);
  unauthorized.call.onNative(greeting);
  unauthorized.call.onNative({ type: 'mailbox_tone' });
  assert.deepEqual(unauthorized.sent.map(command => command.type), ['hangup']);

  const { call, sent } = routedCall(t, { voicemailMessage: 'This is an AI assistant. Please call the owner back.' });
  call.onNative(greeting);
  assert.equal(sent.length, 0);
  call.onNative({ type: 'mailbox_tone' });
  call.onNative({ type: 'mailbox_tone' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'This is an AI assistant. Please call the owner back.');
  call.onNative({ type: 'speech_finished', commandId: sent[0].commandId });
  assert.equal(call.disposition, 'Voicemail played');
  assert.equal(sent[1].type, 'hangup');
});

test('voicemail greeting with post-recording keypad instructions plays the approved text', async t => {
  const { call, sent } = routedCall(t, { voicemailMessage: 'Please call the owner back.' });
  call.askOwner('Which option should I choose?');
  call.onNative({ type: 'transcript',
    text: 'Hello, you achieve a date, please leave your message. Bye. After leaving a message, you can hang up or press pound for more options.' });
  assert.equal(sent.length, 0);
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.deepEqual(sent.map(command => [command.type, command.text]), [['speak', 'Please call the owner back.']]);
  assert.ok(call.events.some(event => event.type === 'decision_cleared'));
  assert.throws(() => call.send('steer', 'оставь голосовое сообщение'), /approved in the reviewed call brief/);
  call.onNative({ type: 'speech_finished', commandId: sent[0].commandId });
  assert.equal(call.disposition, 'Voicemail played');
  assert.equal(sent[1].type, 'hangup');
});

test('voicemail recovery uses the recording option once and waits for the cue', t => {
  const menus = [
    'Your message is too short. Please try again. To leave a callback number, press 1. To leave a voice message, press 7.',
    'Press seven to leave a voice message. Press one to leave a callback number.',
    'Чтобы оставить колпакт номер, пресс-1. Чтобы оставить голос-мессендж, пресс-7.',
  ];
  for (const text of menus) {
    const { call, sent } = routedCall(t, { voicemailMessage: 'Please call the owner back.' });
    call.onNative({ type: 'mailbox_tone' }); // A tone heard before the recording option is stale.
    call.onNative({ type: 'transcript', text });
    assert.deepEqual(sent.map(command => [command.type, command.digit]), [['dtmf', '7']]);
    call.onNative({ type: 'dtmf_sent', commandId: sent[0].commandId });
    call.onNative({ type: 'transcript', text: 'One to leave a voice message press seven' });
    assert.equal(sent.length, 1);
    call.onNative({ type: 'mailbox_tone' });
    assert.equal(sent[1].text, 'Please call the owner back.');
  }
  const unauthorized = routedCall(t);
  unauthorized.call.onNative({ type: 'transcript', text: menus[0] });
  assert.deepEqual(unauthorized.sent.map(command => command.type), ['hangup']);
  const split = routedCall(t, { voicemailMessage: 'Please call the owner back.' });
  split.call.onNative({ type: 'mailbox_tone' });
  split.call.onNative({ type: 'transcript', text: 'Your message is too short. Please try again.' });
  assert.equal(split.sent.length, 0);
  split.call.onNative({ type: 'transcript', text: 'To leave a voice message, press 7.' });
  assert.deepEqual(split.sent.map(command => command.digit), ['7']);
});

test('a private instruction at a decision is not relayed as the owner’s exact words', async t => {
  const text = 'оставь голосовое сообщение';
  const { call, sent } = routedCall(t, { reply: { speech: text, endCall: false, needsOwner: false, question: '' } });
  call.askOwner('Which option should I choose?');
  call.send('steer', text);
  await new Promise(setImmediate);
  assert.equal(sent.length, 0);
  assert.ok(call.events.some(event => event.type === 'decision_cleared'));
  assert.ok(call.events.some(event => event.question?.includes('repeated your private instruction')));
});

test('menu sends one offered option and delegates a repeated menu', async t => {
  const heard = 'For existing appointments, press two.';
  const { call, sent } = routedCall(t, { reply: {
    speech: '', endCall: false, needsOwner: false, question: '', menuMode: 'keypad', menuChoice: '2', menuEvidence: heard,
  } });
  call.lastHeard = heard;
  call.pending.push({ role: 'user', content: heard });
  await call.respond();
  assert.equal(sent[0].digit, '2');
  call.onNative({ type: 'dtmf_sent', commandId: sent[0].commandId });
  call.pending.push({ role: 'user', content: heard });
  await call.respond();
  assert.equal(sent.length, 1);
  assert.ok(call.events.some(event => event.type === 'decision_requested'));
});

test('menu uses a spoken option and declines a digit absent from the menu', async t => {
  const spoken = 'For existing appointments, say reschedule.';
  const yes = routedCall(t, { reply: { speech: '', endCall: false, needsOwner: false, question: '', menuMode: 'speech', menuChoice: 'reschedule', menuEvidence: spoken } });
  yes.call.lastHeard = spoken;
  yes.call.pending.push({ role: 'user', content: spoken });
  await yes.call.respond();
  assert.equal(yes.sent[0].text, 'reschedule');
  const keypad = 'For existing appointments, press two.';
  const no = routedCall(t, { reply: { speech: '', endCall: false, needsOwner: false, question: '', menuMode: 'keypad', menuChoice: '3', menuEvidence: keypad } });
  no.call.lastHeard = keypad;
  no.call.pending.push({ role: 'user', content: keypad });
  await no.call.respond();
  assert.equal(no.sent.length, 0);
  assert.equal(no.call.waitingOwner, true);
});

test('detected language switches to an installed voice before the reply', async t => {
  const { call, sent } = routedCall(t, {
    settings: { detectCallLanguage: true },
    voices: { resolve: async id => id === 'ru_RU-denis-medium' ? 'installed-denis.onnx' : Promise.reject(new Error('Not installed')) },
    reply: { speech: 'Здравствуйте.', endCall: false, needsOwner: false, question: '' },
  });
  call.onNative({ type: 'transcript', text: 'Здравствуйте, что вы хотели узнать?', language: 'ru', languageConfidence: 0.96 });
  await new Promise(setImmediate);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].voicePath, 'installed-denis.onnx');
  call.onNative({ type: 'language_changed', commandId: sent[0].commandId });
  await new Promise(setImmediate);
  assert.equal(call.language, 'ru');
  assert.equal(sent[1].text, 'Здравствуйте.');
});
