import { spawnSync } from 'node:child_process';
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(root, 'apps', 'desktop');
const runtime = join(desktop, '.runtime');
const fullInstall = !process.argv.includes('--no-install');
if (process.argv.slice(2).some(arg => arg !== '--no-install')) throw new Error('Usage: node scripts/prepare-runtime.mjs [--no-install]');
const major = Number(process.versions.node.split('.')[0]);
if (major < 22 || (major === 22 && Number(process.versions.node.split('.')[1]) < 13)) {
  throw new Error('Use Node.js 22.13 or higher for the embedded SQLite runtime.');
}
const windows = process.platform === 'win32';
const nodeName = windows ? 'node.exe' : 'node';

async function exists(path) {
  try { await access(path); return true; } catch { return false; }
}

function run(binary, args, cwd, env = process.env) {
  const result = spawnSync(binary, args, {cwd, env, stdio: 'inherit', windowsHide: true});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(basename(binary) + ' exited with ' + (result.signal ?? result.status));
}

async function installVendors(target) {
  const prefix = dirname(process.execPath);
  const npm = [
    join(prefix, 'node_modules/npm/bin/npm-cli.js'),
    join(prefix, '../lib/node_modules/npm/bin/npm-cli.js'),
    join(prefix, '../share/nodejs/npm/bin/npm-cli.js'),
    process.env.npm_execpath,
  ];
  for (const candidate of npm) {
    if (candidate && basename(candidate) === 'npm-cli.js' && await exists(candidate)) {
      run(process.execPath, [candidate, 'ci', '--prefix', target, '--workspaces=false', '--omit=dev',
        '--include=optional', '--ignore-scripts', '--no-bin-links', '--no-fund', '--no-audit'], target);
      return;
    }
  }
  throw new Error('Cannot locate npm-cli.js in the Node installation. Use an official Node distribution and npm.');
}

async function stageNodeLicense(target) {
  const bin = dirname(process.execPath);
  for (const source of [join(bin, '../LICENSE'), join(bin, 'LICENSE'), join(bin, '../share/doc/node/LICENSE')]) {
    if (await exists(source)) {
      const body = await readFile(source, 'utf8');
      if (/Node\.js/i.test(body) && /Permission is hereby granted/i.test(body)) {
        await writeFile(join(target, 'LICENSE-node.txt'), body); return;
      }
    }
  }
  const url = 'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE';
  if (!fullInstall) return; // Local offline smoke only; not a distributable stage.
  const source = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!source.ok) throw new Error('Could not fetch the matching Node license at ' + url);
  const text = await source.text();
  if (!/Node\.js/i.test(text) || !/Permission is hereby granted/i.test(text)) throw new Error('Invalid Node license.');
  await writeFile(join(target, 'LICENSE-node.txt'), text);
}

// Tauri resources may cross filesystems or bundle formats without symlink support.
async function materializeLinks(directory, modules) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const source = await realpath(path);
      if (!source.startsWith(modules + sep)) throw new Error('Vendor symlink leaves the staged runtime: ' + relative(modules, path));
      if ((await lstat(source)).isDirectory()) throw new Error('Unexpected directory symlink in locked dependencies: ' + relative(modules, path));
      await rm(path); await copyFile(source, path);
    } else if (entry.isDirectory()) {
      await materializeLinks(path, modules);
    }
  }
}

async function checkVendors(target) {
  const node = join(target, nodeName);
  const scratch = await mkdtemp(join(tmpdir(), 'jinx-sdk-check-'));
  const localHome = join(scratch, 'home');
  const temp = join(scratch, 'tmp');
  await Promise.all([mkdir(localHome), mkdir(temp)]);
  const env = {
    PATH: [target, dirname(process.execPath)].join(windows ? ';' : ':'),
    HOME: localHome, USERPROFILE: localHome, TMP: temp, TEMP: temp, TMPDIR: temp,
    APPDATA: localHome, LOCALAPPDATA: localHome, CODEX_HOME: localHome, CLAUDE_CONFIG_DIR: localHome,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  };
  if (windows) {
    env.SystemRoot = process.env.SystemRoot;
    env.WINDIR = process.env.WINDIR;
  }
  try {
    run(node, ['--input-type=module','--eval',
      "await Promise.all(['@anthropic-ai/claude-agent-sdk','@openai/codex-sdk','openai','ollama','@modelcontextprotocol/sdk/client/index.js','node:sqlite'].map(s=>import(s)))"], target, env);
    // Launch through Codex's own platform selector and verify the actual native Claude binary.
    run(node, [join(target,'node_modules/@openai/codex/bin/codex.js'), '--version'], target, env);
    const claude = join(target,'node_modules/@anthropic-ai/claude-agent-sdk-' + process.platform + '-' + process.arch, windows ? 'claude.exe' : 'claude');
    run(claude, ['--version'], target, env);
  } finally { await rm(scratch, {recursive:true, force:true}); }
}

const mutex = join(desktop, '.runtime-prepare.lock');
await mkdir(mutex).catch(error => {
  if (error.code === 'EEXIST') throw new Error('Runtime preparation is already in progress. If it was interrupted, remove ' + mutex);
  throw error;
});
let temp;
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
  const packageFiles = {
    integrations: ['catalog.js', 'mcp.js', 'server.js', 'store.js', 'github-webhook.js', 'errors.js'],
    providers: ['agents.js', 'api.js', 'catalog.js', 'registry.js'],
    runtime: ['server.js'],
  };
  for (const [name, files] of Object.entries(packageFiles)) {
    const dir = join(stage, 'packages', name);
    await mkdir(dir, {recursive:true});
    for (const file of files) await copyFile(join(root,'packages',name,file), join(dir,file));
  }
  await writeFile(join(stage, 'server.js'), "import './packages/runtime/server.js';\n");
  if (fullInstall) {
    await installVendors(stage);
    const modules = await realpath(join(stage, 'node_modules'));
    await materializeLinks(modules, modules);
    await checkVendors(stage);
  }
  await writeFile(join(stage, 'prepared.json'), JSON.stringify({
    platform:process.platform, arch:process.arch, nodeVersion:process.version, dependenciesInstalled:fullInstall
  }, null, 2) + '\n');
  const backup = join(temp, 'previous');
  const hadPrevious = await exists(runtime);
  if (hadPrevious) await rename(runtime, backup);
  try { await rename(stage, runtime); }
  catch (error) {
    if (hadPrevious) await rename(backup, runtime);
    throw error;
  }
  console.log('Prepared ' + (fullInstall ? 'desktop' : 'offline smoke') + ' runtime at ' + runtime);
} finally {
  if (temp) await rm(temp, {recursive:true, force:true, maxRetries:3, retryDelay:200});
  await rm(mutex, {recursive:true,force:true});
}
