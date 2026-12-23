import assert from 'node:assert/strict';
import test from 'node:test';
import { blankScene, stringifyScene, type SceneOp } from '@maxelle/core';
import { fileNameOf, SceneSession } from './desk.js';

test('a title becomes a file name every system accepts', () => {
  assert.equal(fileNameOf('Offer: A/B?'), 'Offer- A-B-.docx');
  assert.equal(fileNameOf('../../secret'), 'secret.docx');
  assert.equal(fileNameOf('...'), 'Document.docx');
});

test('a growing reply changes slides once, and a cut block is told only at the end', () => {
  const made: SceneOp[] = [];
  const writer = {
    text: () => stringifyScene(blankScene('slides')),
    apply(ops: SceneOp[]) {
      made.push(...ops);
      return { changed: ops.length, skipped: [] };
    },
  };
  const desk = { file: () => ({ id: 'f', name: 'a.maxslides', size: 1 }) };
  const session = new SceneSession(desk as never, { id: 'd' } as never, writer as never, 'a');
  const reply = 'Done.\n~~~~maxelle-scene\n[{"op":"add-page","layout":"blank"}]\n~~~~';
  for (let size = 1; size <= reply.length; size++) session.follow(reply.slice(0, size));
  session.follow(reply + '\nThat is all.');
  assert.equal(made.length, 1);
  assert.equal(session.note(), '');
  session.follow('~~~~maxelle-scene\n[{"op":');
  assert.equal(session.note(), 'Not done: part of a block could not be read.');
});
