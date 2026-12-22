export const repository = 'WebEferen/maxelle';
export const site = 'https://maxelle.ai/';

export interface Release {
  version: string;
  date: string;
  notes: string;
  /** Sizes in bytes by file name. */
  files: Record<string, number>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function readReleases(value: unknown): Release[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry) || entry.draft || entry.prerelease) return [];
    const version = /^v(\d+\.\d+\.\d+)$/.exec(String(entry.tag_name))?.[1];
    if (!version || typeof entry.published_at !== 'string') return [];
    const files: Record<string, number> = {};
    for (const asset of Array.isArray(entry.assets) ? entry.assets : [])
      if (isRecord(asset)) files[String(asset.name)] = Number(asset.size) || 0;
    const notes = typeof entry.body === 'string' ? entry.body : '';
    return [{ version, date: entry.published_at.slice(0, 10), notes, files }];
  });
}

/** Asked without any login on purpose: only what visitors can reach may be offered to them. */
export async function publicReleases(): Promise<Release[]> {
  const url = `https://api.github.com/repos/${repository}/releases?per_page=50`;
  const response = await fetch(url, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for the releases.`);
  return readReleases(await response.json());
}
