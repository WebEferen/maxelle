import assert from 'node:assert/strict';
import test from 'node:test';
import { extractEdits } from '@maxelle/core';
import { LineBuffer } from './line-buffer.js';

const edits = (reply: string) => extractEdits(reply).edits;
const run = (buffer: LineBuffer, shown: ReturnType<LineBuffer['lines']>, reply: string) => {
  const session = buffer.session(shown);
  const results = edits(reply).map((edit) => session.apply(edit));
  session.end();
  return results;
};

test('the changes of one reply mean the lines as shown and are one step to undo', () => {
  const buffer = new LineBuffer('# A\n\nOne.\n\nTwo.', true);
  const results = run(
    buffer,
    buffer.lines(),
    '~~~~maxelle-edit insert after 1\nNew.\n~~~~\n~~~~maxelle-edit replace 5\nThree.\n~~~~',
  );
  assert.deepEqual(results, ['done', 'done']);
  assert.equal(buffer.source, '# A\n\nNew.\n\nOne.\n\nThree.');
  assert.equal(buffer.undo(), true);
  assert.equal(buffer.source, '# A\n\nOne.\n\nTwo.');
  assert.equal(buffer.redo(), true);
  assert.equal(buffer.source, '# A\n\nNew.\n\nOne.\n\nThree.');
});

test('a Markdown block gets the empty lines it needs, a list item and HTML get none', () => {
  const markdown = new LineBuffer('- a\n- b', true);
  run(markdown, markdown.lines(), '~~~~maxelle-edit insert after 1\n- between\n~~~~');
  assert.equal(markdown.source, '- a\n- between\n- b');
  run(markdown, markdown.lines(), '~~~~maxelle-edit insert after 3\n## End\n~~~~');
  assert.equal(markdown.source, '- a\n- between\n- b\n\n## End');
  const web = new LineBuffer('<p>a</p>\n<p>b</p>', false);
  run(web, web.lines(), '~~~~maxelle-edit insert after 0\n<h1>t</h1>\n~~~~');
  assert.equal(web.source, '<h1>t</h1>\n<p>a</p>\n<p>b</p>');
});

test('words the person wrote since win over the agent', () => {
  const buffer = new LineBuffer('one\ntwo\nthree', false);
  const shown = buffer.lines();
  buffer.write('one\ntwo by hand\nthree');
  assert.deepEqual(
    run(
      buffer,
      shown,
      '~~~~maxelle-edit replace 2\nagent\n~~~~\n~~~~maxelle-edit replace 3\n3\n~~~~',
    ),
    ['changed-meanwhile', 'done'],
  );
  assert.equal(buffer.source, 'one\ntwo by hand\n3');
});

test('typing in one go is one step, a pause starts the next', () => {
  const buffer = new LineBuffer('', true);
  buffer.write('a', 10_000);
  buffer.write('ab', 10_500);
  buffer.pause();
  buffer.write('abc', 10_600);
  buffer.undo();
  assert.equal(buffer.source, 'ab');
  buffer.undo();
  assert.equal(buffer.source, '');
  assert.equal(buffer.canUndo, false);
});

test('an empty file takes what is inserted as it is', () => {
  const buffer = new LineBuffer('', true);
  run(buffer, buffer.lines(), '~~~~maxelle-edit insert after 0\n# T\n\nWords.\n~~~~');
  assert.equal(buffer.source, '# T\n\nWords.');
});
