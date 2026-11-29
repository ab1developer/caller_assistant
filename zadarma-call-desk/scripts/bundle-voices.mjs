import { VoiceManager } from '../src/voices.mjs';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
const manager = new VoiceManager('native', '.data/voice-bundle');
for (const id of ['en_US-joe-medium', 'en_US-ljspeech-medium', 'ru_RU-denis-medium']) {
  const task = manager.install(id);
  while (task.state === 'downloading') await new Promise(resolve => setTimeout(resolve, 200));
  if (task.state !== 'complete') throw new Error(task.error);
  const model = await manager.resolve(id);
  await mkdir('native/models', { recursive: true });
  for (const suffix of ['.onnx', '.onnx.json', '.MODEL_CARD']) await copyFile(join(dirname(model), id + suffix), join('native/models', id + suffix));
  console.log('Bundled', id);
}
