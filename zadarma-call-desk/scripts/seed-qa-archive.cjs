// Seed only a dedicated QA profile with a synthetic encrypted conversation.
const { app, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const profile = path.resolve(process.argv[2] || '');
if (!profile.includes(`${path.sep}qa-`)) throw new Error('Use a dedicated qa- profile.');
fs.mkdirSync(profile, { recursive: true }); app.setPath('userData', profile);
app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const { Store } = await import(pathToFileURL(path.join(root, 'src/store.mjs')).href);
  const { defaults } = await import(pathToFileURL(path.join(root, 'src/config.mjs')).href);
  const store = await new Store(profile, { encrypt: text => safeStorage.encryptString(text), decrypt: data => safeStorage.decryptString(data) }).init();
  await store.saveSettings({ ...defaults, speechLanguage: 'ru', voiceId: 'ru_RU-denis-medium',
    planningPrompt: 'Уточняй детали, не выдумывай факты.', livePrompt: 'Говори кратко и вежливо.' });
  const id = randomUUID(), now = Date.now();
  const entry = { id, title: 'Локальная проверка архива', number: 'Демонстрация', demo: true, state: 'ended', archived: true, hasAudio: true, language: 'ru', voiceId: 'ru_RU-denis-medium', startedAt: new Date(now).toISOString() };
  const archive = await store.archives.start({ ...entry, brief: 'Проверить сохранение и воспроизведение разговора.', recordAudio: true,
    planningPrompt: store.settings.planningPrompt, livePrompt: store.settings.livePrompt });
  archive.record({ type: 'transcript', speaker: 'voice', text: 'Здравствуйте. Я ваш помощник. Подойдёт ли вторник в десять утра?', receivedAtMs: now, cursor: 1 });
  archive.record({ type: 'transcript', speaker: 'recipient', text: 'Да, вторник подходит. Спасибо.', receivedAtMs: now + 5000, cursor: 2 });
  const pcm = Buffer.alloc(64000);
  for (let sample = 0; sample < pcm.length / 2; sample++) pcm.writeInt16LE(Math.round(1000 * Math.sin(sample * 2 * Math.PI * 440 / 16000)), sample * 2);
  archive.audio(pcm);
  archive.record({ type: 'call_finished', state: 'ended', reason: 'Синтетическая проверка, без телефонного звонка.', cursor: 3, receivedAtMs: now + 7000 });
  await archive.finish(); store.journal.calls.push(entry); await store.saveJournal();
  console.log('Seeded encrypted synthetic transcript and test tone in QA profile.'); app.quit();
}).catch(error => { fs.writeFileSync(path.join(profile, 'seed-error.log'), error.stack); app.exit(1); });
