import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export class Refused extends Error {}

const secretName =
  /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|keystore|jks|ppk)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|\.?credentials(?:\.(?:json|ya?ml|toml|ini|env|txt|xml))?|secrets?\.(?:json|ya?ml|toml|ini|env|txt)|\.npmrc|\.netrc|\.pypirc|\.git-credentials|.*service[-_]?account.*\.json|.*\.tfstate(?:\..*)?)$/i;
const placeholder = /^\.env\.(?:example|sample|template|dist|defaults)$/i;

export function isSecretPath(path: string): boolean {
  const parts = path.split(/[\\/]/);
  if (parts.some((part) => /^\.(?:ssh|aws|gnupg)$/i.test(part))) return true;
  const name = parts.at(-1) ?? '';
  return secretName.test(name) && !placeholder.test(name);
}

/**
 * Names that a file system reads as `.git`: any case, trailing dots and spaces and streams on
 * Windows, the short name there, and the characters HFS ignores.
 */
export function isGitName(part: string): boolean {
  const name = part
    .replace(/[\u200b-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, '')
    .replace(/:.*$/, '')
    .replace(/[. ]+$/, '')
    .toLowerCase();
  return name === '.git' || /^git~\d+$/.test(name);
}

/** A relative path as the model writes it, with no way out and nothing of git. */
export function cleanPath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\0\r\n\\]/.test(value))
    throw new Refused('Give a path inside the project, with forward slashes.');
  if (isAbsolute(value) || /^[a-z]:/i.test(value) || value.startsWith('~'))
    throw new Refused('Give a path relative to the project.');
  const parts = value.split('/').filter((part) => part && part !== '.');
  if (parts.includes('..')) throw new Refused('A path cannot leave the project.');
  if (parts.some(isGitName)) throw new Refused('The .git folder is not for the agent.');
  return parts.join('/');
}

export const within = (root: string, path: string): boolean =>
  path === root || path.startsWith(root + sep);

/**
 * The real location of a path, followed through links, which has to stay inside `root`. Parts that
 * do not exist yet are appended to the real location of the last one that does.
 */
export async function realWithin(root: string, path: string): Promise<string> {
  const base = await realpath(root);
  let existing = resolve(base, path);
  const missing: string[] = [];
  for (;;) {
    try {
      existing = await realpath(existing);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw new Refused('This path cannot be used.');
      // A link to nowhere would be followed by a write.
      if (await isLink(existing)) throw new Refused('A path cannot leave the project.');
      missing.unshift(existing.slice(dirname(existing).length + 1));
      existing = dirname(existing);
    }
  }
  const real = missing.length ? join(existing, ...missing) : existing;
  if (!within(base, real)) throw new Refused('A path cannot leave the project.');
  if (relative(base, real).split(sep).some(isGitName))
    throw new Refused('The .git folder is not for the agent.');
  return real;
}

async function isLink(path: string): Promise<boolean> {
  return lstat(path).then(
    (entry) => entry.isSymbolicLink(),
    () => false,
  );
}

/** Where a tool may read or write: inside the copy and never a file that holds secrets. */
export async function toolPath(root: string, value: unknown): Promise<string> {
  const given = cleanPath(value);
  const real = await realWithin(root, given);
  if (isSecretPath(given) || isSecretPath(relative(await realpath(root), real)))
    throw new Refused('Files that hold secrets are not read or written.');
  return real;
}
