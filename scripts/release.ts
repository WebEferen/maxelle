import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Bump = 'patch' | 'minor' | 'major';
type Version = [number, number, number];

const parse = (text: string): Version | undefined => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
};
const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The newest release tag, or an empty string. */
export const latestTag = (tags: readonly string[]): string =>
  tags
    .flatMap((tag) => {
      const version = tag.startsWith('v') ? parse(tag) : undefined;
      return version ? [{ tag, version }] : [];
    })
    .sort((a, b) => compare(b.version, a.version))[0]?.tag ?? '';

/** The first release takes the version in the code, later ones count up from the last tag. */
export function nextVersion(inCode: string, last: string, bump: Bump): string {
  const code = parse(inCode);
  if (!code) throw new Error('Not a version: ' + inCode);
  const previous = parse(last);
  if (!previous || compare(code, previous) > 0) return code.join('.');
  const [major, minor, patch] = previous;
  if (bump === 'major') return `${major + 1}.0.0`;
  return bump === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

const inside =
  /^(?:Merge|Bump|Format|Revert "Revert|Release|Refactor|Test|Tidy|Lint|CI|Update (?:README|docs|dependencies))\b|\b(?:README|landing|workflow|GitHub Actions|CI)\b/i;
const groups: readonly [title: string, belongs: RegExp][] = [
  ['Fixed', /^(?:Fix|Repair|Stop|Prevent|Keep|Correct|Restore|Close)\b/i],
  ['New', /^(?:Add|Connect|Introduce|Show|Suggest|Let|Offer|Support|Give)\b/i],
  ['Improved', /./],
];

/**
 * One commit as people should read it: its first line, or the words after `Changelog:` at the end of
 * its message. `Changelog: skip` leaves it out.
 */
export function noted(commit: string): string {
  const [subject = '', said = ''] = commit.split('\0');
  const own = said.trim();
  return own.toLowerCase() === 'skip' ? '' : own || subject;
}

/** What changed, from the first lines of the commits, for people who use the app. */
export function releaseNotes(subjects: readonly string[]): string {
  const lines = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const raw of subjects) {
    const subject = raw.trim().replace(/\s*\(#\d+\)$/, '');
    if (!subject || inside.test(subject) || seen.has(subject.toLowerCase())) continue;
    seen.add(subject.toLowerCase());
    const title = groups.find(([, belongs]) => belongs.test(subject))![0];
    lines.set(title, [...(lines.get(title) ?? []), '- ' + subject]);
  }
  return ['New', 'Improved', 'Fixed']
    .flatMap((title) => {
      const found = lines.get(title);
      return found ? [`### ${title}\n\n${found.join('\n')}`] : [];
    })
    .join('\n\n');
}

/** Notes written by hand for one version. What was committed after them is added, never lost. */
export function writtenNotes(written: string, later: readonly string[]): string {
  const added = releaseNotes(later)
    .split('\n')
    .filter((line) => line.startsWith('- '));
  const also = added.length ? '\n\n### Also in this version\n\n' + added.join('\n') : '';
  return written.trim() + also;
}

export const installers = {
  mac: 'Maxelle-macOS-arm64.dmg',
  windows: 'Maxelle-Windows-x64.exe',
  linux: 'Maxelle-Linux-x64.deb',
  macUpdate: 'Maxelle-macOS-arm64.app.tar.gz',
} as const;

/** The file installed apps read. Every address names its version, so it never changes under them. */
export function updateFeed(
  repository: string,
  version: string,
  notes: string,
  signatures: { mac: string; windows: string },
  now = new Date(),
): string {
  if (!signatures.mac.trim() || !signatures.windows.trim())
    throw new Error('A release needs signed updates for macOS and Windows.');
  const base = `https://github.com/${repository}/releases/download/v${version}/`;
  return JSON.stringify(
    {
      version,
      notes,
      pub_date: now.toISOString(),
      platforms: {
        'darwin-aarch64': { url: base + installers.macUpdate, signature: signatures.mac.trim() },
        'windows-x86_64': { url: base + installers.windows, signature: signatures.windows.trim() },
        // Linux only learns that a version exists and gets it from the download page.
        'linux-x86_64': { url: base + installers.linux, signature: '' },
      },
    },
    null,
    2,
  );
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });

async function plan(bump: Bump): Promise<void> {
  const project = fileURLToPath(new URL('../', import.meta.url));
  const config: { version: string } = JSON.parse(
    await readFile(join(project, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
  );
  const last = latestTag(git('tag', '--list', 'v*').split('\n'));
  const format = '--format=%s%x00%(trailers:key=Changelog,valueonly,separator=%x20)';
  const since = (start: string) =>
    git('log', '--no-merges', format, start ? start + '..HEAD' : 'HEAD')
      .split('\n')
      .map(noted);
  const changes = releaseNotes(since(last));
  const version = nextVersion(config.version, last, bump);
  const page = join(project, `docs/releases/${version}.md`);
  const written = existsSync(page) ? await readFile(page, 'utf8') : '';
  const writtenAt = written.trim() && git('log', '-1', '--format=%H', '--', page).trim();
  const notes = written.trim()
    ? writtenNotes(written, writtenAt ? since(writtenAt) : [])
    : last
      ? changes
      : 'The first public version of Maxelle.';
  await writeFile('release-notes.md', notes + '\n');
  const result = `version=${version}\nprevious=${last}\nchanged=${changes !== ''}\n`;
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, result);
  console.log(result + '\n' + notes);
}

async function feed(version: string, folder: string): Promise<void> {
  const read = (name: string) => readFile(join(folder, name), 'utf8');
  const signatures = {
    mac: await read(installers.macUpdate + '.sig'),
    windows: await read(installers.windows + '.sig'),
  };
  const notes = (await readFile('release-notes.md', 'utf8')).trim();
  const repository = process.env.GITHUB_REPOSITORY ?? 'WebEferen/maxelle';
  await writeFile(join(folder, 'latest.json'), updateFeed(repository, version, notes, signatures));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , command, first = '', second = ''] = process.argv;
  if (command === 'plan' && /^(?:patch|minor|major)$/.test(first)) await plan(first as Bump);
  else if (command === 'feed' && parse(first) && second) await feed(first, second);
  else throw new Error('Usage: release.ts plan <patch|minor|major> | feed <version> <folder>');
}
