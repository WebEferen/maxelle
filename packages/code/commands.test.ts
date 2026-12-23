import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { deletesOutside, judge, matches, splitCommand } from './commands.js';

const copy = resolve('/work/copy');
const of = (line: string, network = false) => judge(line.split(' '), copy, network);

test('what sends something out or installs always asks', () => {
  for (const line of [
    'curl https://example.com',
    'wget example.com/a',
    'ssh host',
    'scp a host:b',
    'gh pr create',
    'npm install',
    'npm i left-pad',
    'npm publish',
    'npx cowsay',
    'pnpm add x',
    'yarn',
    'pip install x',
    'cargo install x',
    'go get x',
    'brew install x',
    'docker push x',
    'vercel',
    'npm run deploy',
    'make publish',
    'env curl https://example.com',
  ])
    assert.ok(of(line).always.length, line);
  assert.ok(judge(['sh', '-c', 'echo a | curl -d @- https://x.test'], copy, false).always.length);
  assert.ok(of('npm test', true).always.length);
  assert.equal(of('curl http://localhost:3000/health').always.length, 0);
  assert.ok(of('rm -rf ../other').always.includes(deletesOutside));
  assert.ok(of('rm -rf /tmp/x').always.includes(deletesOutside));
  assert.equal(of('rm -rf dist').always.length, 0);
});

test('git is for reading only, and some programs never run', () => {
  assert.equal(of('git status').refused, undefined);
  for (const line of [
    'git push',
    'git commit -m x',
    'git checkout main',
    'git branch -D x',
    'git stash',
    'git -c core.pager=sh log',
    'git config core.hooksPath x',
    'git diff --ext-diff',
    'sudo ls',
    'open https://x.test',
    'osascript -e beep',
    'launchctl list',
    'security dump-keychain',
  ])
    assert.ok(of(line).refused, line);
});

test('a yes for the project never covers running code given in words', () => {
  for (const argv of [
    ['node', '-e', 'x'],
    ['node', '-p', 'x'],
    ['node', '--eval=x'],
    ['node', '--import', 'data:text/javascript,x', 'a.js'],
    ['python3', '-c', 'x'],
    ['sh', '-c', 'x'],
    ['bash', 'script.sh'],
    ['env', 'node', 'a.js'],
    ['find', '.', '-exec', 'rm', '{}', ';'],
    ['npm', 'install'],
  ])
    assert.equal(judge(argv, copy, false).rule, undefined, argv.join(' '));
  const test_ = judge(['npm', 'run', 'test', '--', '--watch'], copy, false).rule!;
  assert.deepEqual(test_.argv, ['npm', 'run', 'test']);
  assert.ok(matches(test_, ['npm', 'run', 'test']));
  assert.ok(!matches(test_, ['npm', 'run', 'build']));
  const script = judge(['node', 'scripts/a.js'], copy, false).rule!;
  assert.ok(matches(script, ['node', 'scripts/a.js', '--fast']));
  assert.ok(!matches(script, ['node', 'scripts/a.js', '-e', 'x']));
  assert.ok(!matches(script, ['node', '-e', 'scripts/a.js']));
  const exact = judge(['ls', '-la'], copy, false).rule!;
  assert.ok(matches(exact, ['ls', '-la']) && !matches(exact, ['ls', '-la', '/']));
});

test('a typed command is split without a shell', () => {
  assert.deepEqual(splitCommand(`node --test "a b.js" 'c'`), ['node', '--test', 'a b.js', 'c']);
  for (const line of ['a && b', 'a | b', 'a > f', 'a; b', 'a "b'])
    assert.throws(() => splitCommand(line), line);
});
