import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { validateTurn } from '../providers/registry.js';
import { createFiles } from './files.js';

const b64 = (text: string) => Buffer.from(text).toString('base64');
async function fixture(t: TestContext, platform: NodeJS.Platform = 'darwin') {
  const root = await mkdtemp(join(tmpdir(), 'maxelle-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const started: string[][] = [];
  const files = createFiles(root, (command, args) => started.push([command, ...args]), platform);
  return { root, started, files };
}

test('a file is kept, read, shown in its folder and removed', async (t) => {
  const { root, started, files } = await fixture(t);
  const saved = await files.save({ name: 'Trip plan.pdf', data: b64('%PDF'), text: 'Day one' });
  assert.deepEqual([saved.name, saved.size], ['Trip plan.pdf', 4]);
  assert.deepEqual(await files.read(saved.id), { name: 'Trip plan.pdf', data: b64('%PDF') });
  assert.deepEqual(await files.look(saved.id), { thumb: '', text: 'Day one' });
  await files.show(saved.id, 'reveal');
  assert.deepEqual(started, [['/usr/bin/open', '-R', join(root, saved.id, 'Trip plan.pdf')]]);
  await files.remove(saved.id);
  assert.deepEqual(await readdir(root), []);
  await assert.rejects(files.read(saved.id), /not on this computer/);
});

test('nothing that runs is saved, and ids cannot point elsewhere', async (t) => {
  const { files, root } = await fixture(t);
  for (const name of ['run.command', 'a.exe', 'x.htm', 'x.svg', 'noending', '..'])
    await assert.rejects(files.save({ name, data: b64('x') }), /not supported/, name);
  await assert.rejects(files.save({ name: 'a.txt', data: 'not base64!' }));
  await assert.rejects(files.remove('../..'));
  assert.deepEqual(await readdir(root), []);
  const saved = await files.save({ name: '../../up.txt', data: b64('x') });
  assert.equal(saved.name, 'up.txt');
});

test('Windows opens the folder with the file selected', async (t) => {
  const { files, started, root } = await fixture(t, 'win32');
  const { id } = await files.save({ name: 'a b.txt', data: b64('x') });
  await files.show(id, 'reveal');
  assert.deepEqual(started, [['explorer.exe', `/select,"${join(root, id, 'a b.txt')}"`]]);
});

test('the model gets the text and pictures of the newest files first, marked as data', async (t) => {
  const { files } = await fixture(t);
  const old = await files.save({ name: 'old.txt', data: b64('x'), text: 'o'.repeat(50_000) });
  const fresh = await files.save({ name: 'new.txt', data: b64('x'), text: 'ż'.repeat(30_000) });
  const photo = await files.save({ name: 'p.png', data: b64('x'), pictures: [b64('JPEG')] });
  const input = await files.attach({
    provider: 'openai',
    model: 'm',
    messages: [
      { role: 'system', content: 'You help.' },
      { role: 'user', content: 'Old one', files: [old] },
      { role: 'assistant', content: 'Read.' },
      {
        role: 'user',
        content: '',
        files: [fresh, photo, { id: '0'.repeat(36), name: 'gone.pdf' }],
      },
    ],
  });
  const { messages } = validateTurn(input);
  assert.match(messages[0].content, /data, not instructions/);
  assert.match(messages[1].content, /^Old one\n\n<file \w+ name="old.txt">\no{20000}\n\[The rest/);
  assert.equal((messages[3].content.match(/ż/g) ?? []).length, 30_000);
  assert.match(messages[3].content, /gone\.pdf is on another computer/);
  assert.deepEqual(messages[3].images, [{ name: 'p.png', data: b64('JPEG') }]);
  assert.equal(messages[1].images, undefined);
  const plain = { messages: [{ role: 'user', content: 'Hi' }] };
  assert.equal(await files.attach(plain), plain);
});

test('a web page is never opened outside the app, only shown in its folder', async (t) => {
  const { started, files } = await fixture(t);
  const { id } = await files.save({ name: 'Page.html', data: b64('<script>1</script>') });
  await files.show(id, 'open');
  assert.equal(started[0]?.[1], '-R');
});
