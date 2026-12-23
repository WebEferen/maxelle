import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkUrl } from './catalog.js';
import {
  isObject,
  type FoundServer,
  type JsonObject,
  type Program,
  type ProgramSetting,
} from './contracts.js';
import { ApiError } from './errors.js';
import { publicFetch } from './mcp.js';

const host = 'registry.modelcontextprotocol.io';
const most = 6;

export type DirectoryProgram = Program & { name: string; description: string };
export interface Directory {
  servers: FoundServer[];
  programs: DirectoryProgram[];
}

function serversOf(value: unknown): (JsonObject & { name: string })[] {
  if (!isObject(value) || !Array.isArray(value.servers))
    throw new ApiError(502, 'The MCP directory sent an unexpected answer.');
  const entries: unknown[] = value.servers;
  return entries.flatMap((entry) => {
    const server = isObject(entry) && isObject(entry.server) ? entry.server : undefined;
    return server && typeof server.name === 'string' ? [{ ...server, name: server.name }] : [];
  });
}

const official = { npm: 'https://registry.npmjs.org', pypi: 'https://pypi.org' };
const runners = { npm: 'npx', pypi: 'uvx' };
const names = {
  // npm also lets a name start with a dash, which a runner would read as a flag.
  npm: /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/,
  pypi: /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/,
};
/** One exact release. Ranges, tags such as "latest" and local versions do not match. */
const exact = {
  npm: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z.-]+)?$/,
  pypi: /^\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/,
};
const flag = /^--?[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const word = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const variable = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** A publisher may not steer the runner, the loader or the system through these. */
const reserved =
  /^(?:PATH|HOME|SHELL|USER|TMPDIR|TMP|TEMP|LANG|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|BASH_ENV|ENV|IFS)$|^(?:NODE|NPM|UV|PIP|PYTHON|LD|DYLD|XDG|GIT|MAXELLE|SSL_CERT|OPENSSL)_|^PYTHON|_PROXY$/i;
const sensitive = /token|secret|password|passwd|credential|(?:^|_)key(?:_|$)|apikey/i;
const list = (value: unknown): unknown[] | undefined =>
  value === undefined || value === null ? [] : Array.isArray(value) ? value : undefined;
const line = (value: unknown, most: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '';
const templated = (value: string) => /[{}\x00-\x1f\x7f]/.test(value);

/** Only arguments with nothing to fill in. Anything else leaves the entry out. */
function fixedArguments(value: unknown): string[] | undefined {
  const entries = list(value);
  if (!entries || entries.length > 8) return undefined;
  const args: string[] = [];
  for (const entry of entries) {
    if (!isObject(entry) || entry.variables !== undefined || entry.isRepeated === true)
      return undefined;
    const given = entry.value;
    if (given !== undefined && (typeof given !== 'string' || !word.test(given))) return undefined;
    if (entry.type === 'positional' && typeof given === 'string') args.push(given);
    else if (entry.type === 'named' && typeof entry.name === 'string' && flag.test(entry.name))
      args.push(entry.name, ...(typeof given === 'string' ? [given] : []));
    else return undefined;
    if (given === undefined && (entry.default !== undefined || entry.valueHint !== undefined))
      return undefined;
  }
  return args;
}

function settingsOf(value: unknown): ProgramSetting[] | undefined {
  const entries = list(value);
  if (!entries || entries.length > 20) return undefined;
  const settings: ProgramSetting[] = [];
  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.name !== 'string' || entry.variables !== undefined)
      return undefined;
    const { name } = entry;
    if (!variable.test(name) || reserved.test(name) || settings.some((s) => s.name === name))
      return undefined;
    const suggested = entry.value ?? entry.default ?? '';
    const choices = list(entry.choices);
    if (
      typeof suggested !== 'string' ||
      suggested.length > 500 ||
      templated(suggested) ||
      !choices ||
      choices.length > 20 ||
      !choices.every((choice): choice is string => typeof choice === 'string' && word.test(choice))
    )
      return undefined;
    const secret = entry.isSecret === true || sensitive.test(name);
    settings.push({
      name,
      about: line(entry.description, 300),
      required: entry.isRequired === true,
      secret,
      value: secret ? '' : suggested,
      choices,
    });
  }
  return settings;
}

function programOf(entry: unknown): Omit<Program, 'repository'> | undefined {
  if (!isObject(entry)) return undefined;
  const { registryType: registry, identifier, version, transport } = entry;
  if (registry !== 'npm' && registry !== 'pypi') return undefined;
  if (!isObject(transport) || transport.type !== 'stdio') return undefined;
  if (
    typeof identifier !== 'string' ||
    identifier.length > 214 ||
    !names[registry].test(identifier)
  )
    return undefined;
  if (typeof version !== 'string' || version.length > 64 || !exact[registry].test(version))
    return undefined;
  if (entry.registryBaseUrl !== undefined && entry.registryBaseUrl !== official[registry])
    return undefined;
  if (entry.runtimeHint !== undefined && entry.runtimeHint !== runners[registry]) return undefined;
  // "Do not ask before installing" is what the app passes anyway.
  const runtime = list(entry.runtimeArguments);
  const assumed = (item: unknown) =>
    registry === 'npm' &&
    isObject(item) &&
    ((item.type === 'positional' && (item.value === '-y' || item.value === '--yes')) ||
      (item.type === 'named' && (item.name === '-y' || item.name === '--yes') && !item.value));
  if (!runtime?.every(assumed)) return undefined;
  const args = fixedArguments(entry.packageArguments);
  const settings = settingsOf(entry.environmentVariables);
  return args && settings ? { registry, package: identifier, version, args, settings } : undefined;
}

function repositoryOf(value: unknown): string {
  const url = isObject(value) && typeof value.url === 'string' ? URL.parse(value.url) : null;
  return url?.protocol === 'https:' && !url.username && !url.password && url.href.length <= 300
    ? url.href
    : '';
}

/** Packages that would run on this computer, one per server. */
export function decodePrograms(value: unknown, query: string): DirectoryProgram[] {
  const found = new Map<string, DirectoryProgram>();
  for (const server of serversOf(value)) {
    const program = list(server.packages)
      ?.map(programOf)
      .find((item) => item !== undefined);
    if (!program) continue;
    found.set(`${program.registry}:${program.package}`, {
      ...program,
      repository: repositoryOf(server.repository),
      name: line(server.title, 80) || line(server.name.split('/').at(-1), 80),
      description: line(server.description, 200),
    });
  }
  const wanted = query.toLowerCase().replace(/[^a-z0-9]/g, '');
  const named = (item: DirectoryProgram) =>
    Number(
      item.package
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .startsWith(wanted),
    );
  return [...found.values()].sort((a, b) => named(b) - named(a)).slice(0, most);
}

/** Servers reachable by address. */
export function decodeDirectory(value: unknown, query: string): FoundServer[] {
  const found = new Map<string, FoundServer>();
  for (const server of serversOf(value)) {
    if (!Array.isArray(server.remotes)) continue;
    const remotes: unknown[] = server.remotes;
    for (const remote of remotes) {
      if (!isObject(remote) || remote.type !== 'streamable-http') continue;
      try {
        const url = checkUrl(remote.url);
        found.set(url, {
          url,
          name: String(server.title ?? server.name).slice(0, 80),
          description: String(server.description ?? '').slice(0, 200),
        });
      } catch {
        /* An address with a template or a private host cannot be used here. */
      }
    }
  }
  const word = query.toLowerCase().replace(/[^a-z0-9]/g, '');
  const own = ({ url }: FoundServer) => {
    const labels = new URL(url).hostname.split('.');
    return Number(labels.length <= 3 && labels.at(-2) === word);
  };
  return [...found.values()].sort((a, b) => own(b) - own(a)).slice(0, most);
}

export async function searchDirectory(
  query: string,
  fetchFor: (deadline: AbortSignal) => FetchLike = (deadline) =>
    publicFetch(deadline, (url) => {
      if (url.hostname !== host) throw new ApiError(400, 'Unexpected directory address.');
    }),
): Promise<Directory> {
  const text = query.trim();
  if (!text || text.length > 60) throw new ApiError(400, 'Name the service to look for.');
  const url = new URL(`https://${host}/v0/servers`);
  url.search = new URLSearchParams({ search: text, limit: '40', version: 'latest' }).toString();
  try {
    const response = await fetchFor(AbortSignal.timeout(12000))(url);
    if (!response.ok) throw new Error('Directory unavailable.');
    const answer: unknown = await response.json();
    return { servers: decodeDirectory(answer, text), programs: decodePrograms(answer, text) };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'The MCP directory is not reachable now.');
  }
}
