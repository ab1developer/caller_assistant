import { writeFile } from 'node:fs/promises';
const info = await fetch('https://huggingface.co/api/models/rhasspy/piper-voices').then(r => r.json());
if (!/^[a-f0-9]{40}$/.test(info.sha)) throw new Error('Missing voice repository revision.');
const voices = await fetch(`https://huggingface.co/rhasspy/piper-voices/resolve/${info.sha}/voices.json`).then(r => r.json());
const licensing = await fetch('https://raw.githubusercontent.com/OHF-Voice/piper1-gpl/main/docs/COMMERCIAL_USE.md').then(r => r.text());
const permitted = new Map();
for (const line of licensing.split('\n')) {
  if (!line.startsWith('|')) continue;
  const match = line.match(/^\|\s*`([^`]+)`[^|]*\|\s*([^|]+)\|/);
  if (match) permitted.set(match[1], match[2].trim());
}
const supported = new Set(['af','ar','bg','bn','ca','cs','cy','da','de','el','en','es','et','eu','fa','fi','fr','gu','hi','hu','is','it','ka','kk','kn','ko','lb','lt','lv','ml','mr','ne','nl','no','pl','pt','ro','ru','si','sk','sl','sr','sv','sw','ta','te','th','tr','uk','ur','vi','zh']);
const entries = Object.values(voices).filter(v => permitted.has(v.key) && supported.has(v.language.family)).map(v => ({
  id: v.key, name: v.name, language: v.language.family, locale: v.language.code,
  languageName: v.language.name_english,
  quality: v.quality, speakers: v.num_speakers, speakerNames: v.speaker_id_map,
  datasetLicense: permitted.get(v.key), files: v.files,
}));
for (const id of ['en_US-joe-medium','ru_RU-denis-medium','en_US-ljspeech-medium']) if (!entries.some(v => v.id === id)) throw new Error(`Missing default ${id}`);
await writeFile('assets/voice-catalog.json', JSON.stringify({ revision: info.sha, source: 'rhasspy/piper-voices', licensingSource: 'https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/COMMERCIAL_USE.md', voices: entries }, null, 2));
console.log(`Pinned ${entries.length} voices in ${new Set(entries.map(v => v.language)).size} languages at ${info.sha}`);
