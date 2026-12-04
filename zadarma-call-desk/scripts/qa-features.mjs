// Read a synthetic archive and preview a bundled voice in a dedicated packaged QA app.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
const profile = resolve(process.argv[2] || '');
if (!profile.includes(`${sep}qa-`)) throw new Error('Use a dedicated qa- profile.');
const { origin, token } = JSON.parse(await readFile(join(profile, 'connection.json'), 'utf8'));
async function request(path, body, binary = false) {
  const response = await fetch(origin + '/api' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000),
  });
  assert.equal(response.ok, true, await (!response.ok ? response.text() : Promise.resolve('')));
  return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
}
const catalog = await request('/voices');
assert.equal(catalog.voices.length, 82);
assert.equal(new Set(catalog.voices.map(v => v.language)).size, 34);
for (const id of ['en_US-joe-medium', 'en_US-ljspeech-medium', 'ru_RU-denis-medium']) {
  assert.equal(catalog.voices.find(v => v.id === id)?.installed, true);
}
const list = await request('/archive');
const item = list.items.find(item => item.demo && item.archived && item.hasAudio);
assert.ok(item, 'Seed the QA archive before this check.');
const archive = await request('/archive/' + item.id);
assert.equal(archive.events.filter(event => event.type === 'transcript').length, 2);
assert.ok(archive.events.some(event => event.speaker === 'recipient'));
const audio = await request('/archive/' + item.id + '/audio', undefined, true);
assert.equal(audio.subarray(0, 4).toString(), 'RIFF');
assert.equal(audio.length, 64044);
assert.ok(!(await readFile(join(profile, 'archives', item.id, 'events.enc'))).includes(Buffer.from(archive.title)));
const preview = await request('/voices/preview', { speechLanguage: 'ru', voiceId: 'ru_RU-denis-medium',
  voiceSpeaker: 0, text: 'Здравствуйте. Это проверка местного голоса.' }, true);
assert.equal(preview.subarray(0, 4).toString(), 'RIFF');
assert.ok(preview.length > 10000);
await request('/settings', { speechLanguage: 'ru', voiceId: 'ru_RU-denis-medium', voiceSpeaker: 0,
  useSystemPrompt: true, planningPrompt: 'Уточняй детали.', livePrompt: 'Говори кратко и вежливо.', archiveEnabled: true, recordAudio: true });
const { settings } = await request('/status');
assert.equal(settings.voiceId, 'ru_RU-denis-medium');
assert.equal(settings.planningPrompt, 'Уточняй детали.');
assert.equal(settings.livePrompt, 'Говори кратко и вежливо.');
console.log('Packaged voice catalog, Russian preview, Windows-encrypted transcript/audio, and custom prompt: passed');
