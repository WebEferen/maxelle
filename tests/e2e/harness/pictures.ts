/**
 * Stored pictures of screens, at half size to keep the repository small. They are made on Linux,
 * the system of the CI job, because fonts render differently everywhere else. Elsewhere the same
 * test compares with pictures of its own under .build, which show what a change did locally.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { failures } from './walk.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const folder = join(
  root,
  process.platform === 'linux' ? 'tests/e2e/pictures' : '.build/e2e-pictures',
);
/** The share of pixels that may differ, and by how much a channel has to for a pixel to count. */
const tolerance = 0.002;
const step = 32;
/** Whether pictures were stored before this run. A folder that has some has to have all. */
const had = readdir(folder).then(
  (names) => names.length > 0,
  () => false,
);

/** Draws on a blank page of the browser, so comparing pictures needs no package. */
function work(drawing: Page, shot: string, before: string | undefined) {
  return drawing.evaluate(
    async ([now, old, step]) => {
      const load = async (data: string) =>
        createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const full = await load(now as string);
      canvas.width = Math.round(full.width / 2);
      canvas.height = Math.round(full.height / 2);
      context.drawImage(full, 0, 0, canvas.width, canvas.height);
      const small = canvas.toDataURL('image/png').split(',')[1]!;
      if (!old) return { small, share: 0, diff: '' };
      const mine = context.getImageData(0, 0, canvas.width, canvas.height);
      const stored = await load(old as string);
      if (stored.width !== canvas.width || stored.height !== canvas.height)
        return { small, share: 1, diff: '' };
      context.drawImage(stored, 0, 0);
      const theirs = context.getImageData(0, 0, canvas.width, canvas.height);
      let off = 0;
      for (let at = 0; at < mine.data.length; at += 4) {
        const far = [0, 1, 2].some(
          (c) => Math.abs(mine.data[at + c]! - theirs.data[at + c]!) > (step as number),
        );
        if (far) off++;
        // The differing pixels in red over a faint copy of the screen.
        mine.data.set(far ? [255, 0, 60] : mine.data.slice(at, at + 3).map((v) => v / 4), at);
      }
      context.putImageData(mine, 0, 0);
      return {
        small,
        share: off / (canvas.width * canvas.height),
        diff: canvas.toDataURL('image/png').split(',')[1]!,
      };
    },
    [shot, before, step] as const,
  );
}

/** Says what is wrong, or nothing. `update` replaces the stored picture. */
export async function compare(
  drawing: Page,
  name: string,
  shot: Buffer,
  update = !!process.env.E2E_UPDATE,
): Promise<string | undefined> {
  const file = join(folder, name + '.png');
  const stored = update ? undefined : await readFile(file).catch(() => undefined);
  const { small, share, diff } = await work(
    drawing,
    shot.toString('base64'),
    stored?.toString('base64'),
  );
  const write = async (path: string, data: string | Buffer) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof data === 'string' ? Buffer.from(data, 'base64') : data);
  };
  if (!stored) {
    const missing = !update && (await had);
    await write(missing ? join(failures, 'visual', name + '.new.png') : file, small);
    return missing ? `${name}: no stored picture` : undefined;
  }
  if (share <= tolerance) return undefined;
  const out = join(failures, 'visual', name);
  await write(out + '.old.png', stored);
  await write(out + '.new.png', small);
  if (diff) await write(out + '.diff.png', diff);
  return `${name}: ${(share * 100).toFixed(2)}% of the picture differs`;
}
