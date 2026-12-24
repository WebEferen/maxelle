import { spawnSync } from 'node:child_process';
import {
  access,
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageVoiceModels } from './voice-models.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

/** A virus scanner on Windows holds new files for a moment, and the folder cannot move until then. */
async function moveWhenFree(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : '';
      if (attempt === 30 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES'))
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
const desktop = join(root, 'apps', 'desktop');
const runtime = join(desktop, '.runtime');
const fullInstall = !process.argv.includes('--no-install');
if (process.argv.slice(2).some((arg) => arg !== '--no-install'))
  throw new Error('Usage: node scripts/prepare-runtime.ts [--no-install]');
const major = Number(process.versions.node.split('.')[0]);
if (major < 22 || (major === 22 && Number(process.versions.node.split('.')[1]) < 13)) {
  throw new Error('Use Node.js 22.13 or higher for the embedded SQLite runtime.');
}
const windows = process.platform === 'win32';
const nodeName = windows ? 'node.exe' : 'node';

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function run(
  binary: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const result = spawnSync(binary, args, { cwd, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(basename(binary) + ' exited with ' + (result.signal ?? result.status));
}

async function installVendors(target: string): Promise<void> {
  const prefix = dirname(process.execPath);
  const npm = [
    join(prefix, 'node_modules/npm/bin/npm-cli.js'),
    join(prefix, '../lib/node_modules/npm/bin/npm-cli.js'),
    join(prefix, '../share/nodejs/npm/bin/npm-cli.js'),
    process.env.npm_execpath,
  ];
  for (const candidate of npm) {
    if (candidate && basename(candidate) === 'npm-cli.js' && (await exists(candidate))) {
      run(
        process.execPath,
        [
          candidate,
          'ci',
          '--prefix',
          target,
          '--workspaces=false',
          '--omit=dev',
          '--include=optional',
          '--ignore-scripts',
          '--no-bin-links',
          '--no-fund',
          '--no-audit',
        ],
        target,
      );
      return;
    }
  }
  throw new Error(
    'Cannot locate npm-cli.js in the Node installation. Use an official Node distribution and npm.',
  );
}

async function stageNodeLicense(target: string): Promise<void> {
  const bin = dirname(process.execPath);
  for (const source of [
    join(bin, '../LICENSE'),
    join(bin, 'LICENSE'),
    join(bin, '../share/doc/node/LICENSE'),
  ]) {
    if (await exists(source)) {
      const body = await readFile(source, 'utf8');
      if (/Node\.js/i.test(body) && /Permission is hereby granted/i.test(body)) {
        await writeFile(join(target, 'LICENSE-node.txt'), body);
        return;
      }
    }
  }
  const url = 'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE';
  if (!fullInstall) return; // Local offline smoke only; not a distributable stage.
  const source = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!source.ok) throw new Error('Could not fetch the matching Node license at ' + url);
  const text = await source.text();
  if (!/Node\.js/i.test(text) || !/Permission is hereby granted/i.test(text))
    throw new Error('Invalid Node license.');
  await writeFile(join(target, 'LICENSE-node.txt'), text);
}

// Tauri resources may cross filesystems or bundle formats without symlink support.
async function materializeLinks(directory: string, modules: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const source = await realpath(path);
      if (!source.startsWith(modules + sep))
        throw new Error('Vendor symlink leaves the staged runtime: ' + relative(modules, path));
      if ((await lstat(source)).isDirectory())
        throw new Error(
          'Unexpected directory symlink in locked dependencies: ' + relative(modules, path),
        );
      await rm(path);
      await copyFile(source, path);
    } else if (entry.isDirectory()) {
      await materializeLinks(path, modules);
    }
  }
}

/** The package carries every system. The app needs the one it is built for, once. */
async function trimModelRuntime(modules: string): Promise<void> {
  const binaries = join(modules, 'onnxruntime-node', 'bin', 'napi-v6');
  const own = join(binaries, process.platform, process.arch);
  for (const system of await readdir(binaries))
    for (const arch of await readdir(join(binaries, system)))
      if (join(binaries, system, arch) !== own)
        await rm(join(binaries, system, arch), { recursive: true });
  for (const name of await readdir(own))
    if (/^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(name)) await rm(join(own, name));
}

async function checkVendors(target: string): Promise<void> {
  const node = join(target, nodeName);
  const scratch = await mkdtemp(join(tmpdir(), 'maxelle-sdk-check-'));
  const localHome = join(scratch, 'home');
  const temp = join(scratch, 'tmp');
  await Promise.all([mkdir(localHome), mkdir(temp)]);
  const env: NodeJS.ProcessEnv = {
    PATH: [target, dirname(process.execPath)].join(windows ? ';' : ':'),
    HOME: localHome,
    USERPROFILE: localHome,
    TMP: temp,
    TEMP: temp,
    TMPDIR: temp,
    APPDATA: localHome,
    LOCALAPPDATA: localHome,
    CODEX_HOME: localHome,
    CLAUDE_CONFIG_DIR: localHome,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  if (windows) {
    env.SystemRoot = process.env.SystemRoot;
    env.WINDIR = process.env.WINDIR;
  }
  try {
    run(
      node,
      [
        '--input-type=module',
        '--eval',
        "await Promise.all(['@anthropic-ai/claude-agent-sdk','@openai/codex-sdk','openai','@google/genai','ollama','onnxruntime-node','@modelcontextprotocol/sdk/client/index.js','node:sqlite'].map(s=>import(s)))",
      ],
      target,
      env,
    );
    // Launch through Codex's own platform selector and verify the actual native Claude binary.
    run(node, [join(target, 'node_modules/@openai/codex/bin/codex.js'), '--version'], target, env);
    const claude = join(
      target,
      'node_modules/@anthropic-ai/claude-agent-sdk-' + process.platform + '-' + process.arch,
      windows ? 'claude.exe' : 'claude',
    );
    run(claude, ['--version'], target, env);
    // What the voice says must come back as the same words.
    run(
      node,
      [
        '--input-type=module',
        '--eval',
        `const { createVoice } = await import('./packages/runtime/voice.js');
        const voice = createVoice();
        const said = await voice.say({ text: 'Good morning, the meeting starts at noon.', language: 'en', voice: 1 });
        const { text } = await voice.hear({ ...said, language: 'en' });
        voice.close();
        console.log('Voice check:', text);
        if (!/good morning.*meeting/i.test(text)) throw new Error('The bundled voice does not work.');`,
      ],
      target,
      env,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

// Installer resources contain only emitted runtime modules. Source tests, type
// declarations, maps, credentials and local files never enter the staging area.
async function stageCompiledPackage(source: string, destination: string): Promise<void> {
  if (!(await exists(source)))
    throw new Error('Missing compiled package. Run npm run compile before staging.');
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (
      entry.name.startsWith('.') ||
      ['node_modules', 'tests', '__tests__', 'fixtures'].includes(entry.name)
    )
      continue;
    const input = join(source, entry.name);
    const output = join(destination, entry.name);
    if (entry.isDirectory()) await stageCompiledPackage(input, output);
    else if (
      entry.isFile() &&
      entry.name.endsWith('.js') &&
      !/\.(?:test|spec)\.js$/.test(entry.name)
    ) {
      await copyFile(input, output);
    }
  }
}

const mutex = join(desktop, '.runtime-prepare.lock');
await mkdir(mutex).catch((error: unknown) => {
  if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
    throw new Error(
      'Runtime preparation is already in progress. If it was interrupted, remove ' + mutex,
    );
  throw error;
});
let temp: string | undefined;
try {
  temp = await mkdtemp(join(desktop, '.runtime-build-'));
  const stage = join(temp, 'files');
  await mkdir(stage);
  await copyFile(process.execPath, join(stage, nodeName));
  if (!windows) await chmod(join(stage, nodeName), 0o755);
  await stageNodeLicense(stage);
  const source = join(root, 'packages', 'runtime');
  await copyFile(join(source, 'dependencies.json'), join(stage, 'package.json'));
  await copyFile(join(source, 'package-lock.bundle.json'), join(stage, 'package-lock.json'));
  const compiledPackages = join(root, '.build', 'packages');
  for (const name of [
    'cloud-computer',
    'code',
    'control',
    'core',
    'integrations',
    'providers',
    'runtime',
    'sync',
  ]) {
    await stageCompiledPackage(join(compiledPackages, name), join(stage, 'packages', name));
  }
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = process.env;
  if (clientId && clientSecret)
    await writeFile(
      join(stage, 'packages', 'integrations', 'google-app.json'),
      JSON.stringify({ clientId, clientSecret }),
    );
  if (!(await exists(join(stage, 'packages', 'runtime', 'server.js')))) {
    throw new Error('Missing compiled runtime entry. Run npm run compile before staging.');
  }
  await writeFile(join(stage, 'server.js'), "import './packages/runtime/server.js';\n");
  if (fullInstall) {
    await installVendors(stage);
    const modules = await realpath(join(stage, 'node_modules'));
    await materializeLinks(modules, modules);
    await trimModelRuntime(modules);
    await stageVoiceModels(stage);
    await cp(join(source, 'voice-leads'), join(stage, 'voice', 'hear', 'leads'), {
      recursive: true,
    });
    await copyFile(join(source, 'voice-notices.txt'), join(stage, 'voice', 'NOTICES.txt'));
    await checkVendors(stage);
  }
  await writeFile(
    join(stage, 'prepared.json'),
    JSON.stringify(
      {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        dependenciesInstalled: fullInstall,
      },
      null,
      2,
    ) + '\n',
  );
  const backup = join(temp, 'previous');
  const hadPrevious = await exists(runtime);
  if (hadPrevious) await rename(runtime, backup);
  try {
    await moveWhenFree(stage, runtime);
  } catch (error) {
    if (hadPrevious) await rename(backup, runtime);
    throw error;
  }
  console.log('Prepared ' + (fullInstall ? 'desktop' : 'offline smoke') + ' runtime at ' + runtime);
} finally {
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  await rm(mutex, { recursive: true, force: true });
}
