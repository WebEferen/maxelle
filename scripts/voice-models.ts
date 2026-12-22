import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const releases = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/';
const models = {
  hear: {
    release: 'asr-models',
    name: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-redux-int8',
    sha256: '6f76c0ff70de59cc4f23fa046a7449e6d7448ac6473496e923b2a65afe4dba32',
    files: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
  },
  say: {
    release: 'tts-models',
    name: 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11',
    sha256: '82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427',
    files: [
      'duration_predictor.int8.onnx',
      'text_encoder.int8.onnx',
      'vector_estimator.int8.onnx',
      'vocoder.int8.onnx',
      'tts.json',
      'unicode_indexer.bin',
      'voice.bin',
    ],
  },
};
const cache = fileURLToPath(new URL('../apps/desktop/.voice-models/', import.meta.url));

async function fetchArchive(url: string, sha256: string, target: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(900_000) });
  if (!response.ok) throw new Error('Could not download ' + url);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== sha256)
    throw new Error('Unexpected contents of ' + url);
  await writeFile(target, archive);
}

/** Puts both speech models into the staged runtime. They are downloaded once per version. */
export async function stageVoiceModels(target: string): Promise<void> {
  await mkdir(cache, { recursive: true });
  for (const [task, model] of Object.entries(models)) {
    const kept = join(cache, model.sha256);
    const found = await access(kept).then(
      () => true,
      () => false,
    );
    if (!found) {
      const work = join(cache, 'new-' + task);
      await rm(work, { recursive: true, force: true });
      await mkdir(work);
      await fetchArchive(
        `${releases}${model.release}/${model.name}.tar.bz2`,
        model.sha256,
        join(work, 'model.tar.bz2'),
      );
      const unpacked = spawnSync(
        'tar',
        ['-xjf', 'model.tar.bz2', ...model.files.map((file) => `${model.name}/${file}`)],
        { cwd: work, stdio: 'inherit', windowsHide: true, timeout: 600_000 },
      );
      if (unpacked.error) throw unpacked.error;
      if (unpacked.status !== 0) throw new Error('Could not unpack ' + model.name);
      await rename(join(work, model.name), kept);
      await rm(work, { recursive: true, force: true });
    }
    const staged = join(target, 'voice', task);
    await mkdir(staged, { recursive: true });
    for (const file of model.files)
      await copyFile(join(kept, file), join(staged, file), constants.COPYFILE_FICLONE);
    // The app looks for this file, so a stage without the models has no voice.
    await writeFile(join(staged, 'ready'), model.name + '\n');
  }
}
