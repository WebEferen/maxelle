import type { Keys } from './seal.js';

/** Characters of base64 in one part. It divides by four, so parts join without padding between. */
const partLength = 2_600_000;
export type Post = (body: Record<string, unknown>) => Promise<unknown>;

/** The number of parts is in the name, so a missing or a swapped one cannot go unnoticed. */
const nameOf = (keys: Keys, file: string, part: number, parts: number) =>
  keys.name(`file:${file}:${part}/${parts}`);

/** Leaves a file for another device, sealed part by part. `data` is base64. Gives the number of parts. */
export async function sendParcel(
  keys: Keys,
  post: Post,
  file: string,
  data: string,
): Promise<number> {
  const parts = Math.max(1, Math.ceil(data.length / partLength));
  for (let part = 0; part < parts; part++) {
    const id = await nameOf(keys, file, part, parts);
    const sealed = await keys.seal(id, data.slice(part * partLength, (part + 1) * partLength));
    await post({ proof: keys.proof, put: { id, sealed } });
  }
  return parts;
}

/** Takes the file, then clears it from the service. Nothing means it is no longer there. */
export async function takeParcel(
  keys: Keys,
  post: Post,
  file: string,
  parts: number,
): Promise<string | undefined> {
  let data = '';
  const ids: string[] = [];
  for (let part = 0; part < parts; part++) {
    const id = await nameOf(keys, file, part, parts);
    const { sealed } = (await post({ proof: keys.proof, take: id })) as { sealed: string | null };
    if (typeof sealed !== 'string') return undefined;
    const text = await keys.open(id, sealed);
    if (typeof text !== 'string') return undefined;
    data += text;
    ids.push(id);
  }
  // It expires by itself, so a failure here loses nothing.
  await post({ proof: keys.proof, drop: ids }).catch(() => {});
  return data;
}
