import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { contextUsage, conversationContext, notesFor } from './conversation-context.js';

const agentOf = (state: core.Workspace) => state.agents.find((agent) => agent.id === 'mira')!;

test('the context display adds up to what is really sent', () => {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', title: 'T', agentIds: ['mira'] });
  state = core.saveMemory(state, { id: 'n', text: 'Likes tea', scope: { kind: 'user' } });
  for (let index = 0; index < 40; index++)
    state = core.addMessage(state, 'r', { role: 'user', text: 'x'.repeat(1000) });
  const usage = contextUsage(state, state.rooms[0], agentOf(state));
  const sent = conversationContext(state, state.rooms[0], agentOf(state));
  const size = sent.reduce((sum, message) => sum + message.content.length, 0);
  assert.equal(usage.base + usage.noteSize + usage.messages, size);
  assert.deepEqual([usage.notes, usage.sent, usage.total], [1, sent.length - 1, 40]);
  assert.ok(usage.messages <= usage.limit);
});

test('with many notes the ones about the question are kept', () => {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', title: 'T', agentIds: ['mira'] });
  const add = (id: string, text: string, day: number) => {
    state = core.saveMemory(
      state,
      { id, text, scope: { kind: 'user' } },
      new Date(Date.UTC(2026, 0, day)),
    );
  };
  add('old', 'Allergic to peanuts', 1);
  for (let index = 0; index < 25; index++) add('n' + index, 'Project number ' + index, index + 2);
  state = core.addMessage(state, 'r', { role: 'user', text: 'Can I eat peanuts?' });
  const notes = notesFor(state, 'r', agentOf(state));
  assert.equal(notes.length, 20);
  assert.ok(notes.some((note) => note.id === 'old'));
});

test('agents are told about memory only while learning is on', () => {
  const state = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'T',
    agentIds: ['mira'],
  });
  const text = (from: core.Workspace) =>
    conversationContext(from, from.rooms[0], agentOf(from))[0].content;
  assert.match(text(state), /maxelle-memory/);
  assert.doesNotMatch(text(core.setConsent(state, { agentMemory: false })), /maxelle-memory/);
});

test('an open document goes with the last question, and its older versions stay out', () => {
  const file = (n: number) => ({
    id: `00000000-0000-4000-8000-00000000000${n}`,
    name: 'Lease.docx',
    size: 1,
  });
  let state = core.createRoom(core.createWorkspace(), { id: 'r', title: 'T', agentIds: ['mira'] });
  state = core.addMessage(state, 'r', { role: 'user', text: 'Look', files: [file(1), file(2)] });
  state = core.addMessage(state, 'r', { role: 'assistant', agentId: 'mira', text: 'Done.' });
  const sent = conversationContext(state, state.rooms[0], agentOf(state), {
    document: { text: 'PAPER', files: [file(1).id], instruction: core.editInstruction('Lease') },
  });
  assert.ok(sent[0].content.includes('maxelle-edit replace'));
  assert.equal(sent[1].content, 'Look\n\nPAPER');
  assert.deepEqual(sent[1].files, [{ id: file(2).id, name: 'Lease.docx' }]);
});

test('shared documents go with the question, and never in a meeting or a browser task', () => {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', title: 'T', agentIds: ['mira'] });
  state = core.addMessage(state, 'r', { role: 'user', text: 'What is the price?' });
  const knowledge = { instruction: 'KNOW-HOW', data: 'KNOW-DATA' };
  const sent = (options: Parameters<typeof conversationContext>[3]) =>
    conversationContext(state, state.rooms[0]!, agentOf(state), options)
      .map((message) => message.content)
      .join('\n');
  assert.match(sent({ knowledge }), /KNOW-HOW[\s\S]*What is the price\?\n\nKNOW-DATA/);
  assert.match(sent({ knowledge, unattended: true }), /KNOW-DATA/);
  for (const options of [
    { knowledge, meeting: { title: 'M', lines: [], live: false } },
    { knowledge, task: 'open a page' },
  ])
    assert.doesNotMatch(sent(options), /KNOW/);
});

test('a long chat of a folder with a chat named in it still fits one request', () => {
  let state = core.createWorkspace();
  for (const id of ['r', 'other']) {
    state = core.createRoom(state, { id, title: 'T', agentIds: ['mira'] });
    for (let index = 0; index < 60; index++)
      state = core.addMessage(state, id, { role: 'user', text: '"ź\n'.repeat(400) });
  }
  const other = state.rooms.find((room) => room.id === 'other')!;
  const reading = core.chatContext(state, [other], { question: 'What did we decide?' });
  const messages = conversationContext(
    state,
    state.rooms.find((room) => room.id === 'r')!,
    agentOf(state),
    { folder: true, offers: true, chats: { data: reading?.data, targets: [] } },
  );
  const body = JSON.stringify({ room: 'r', provider: 'openai', model: 'm'.repeat(160), messages });
  assert.ok(Buffer.byteLength(body) < 196_608 - 8000, String(Buffer.byteLength(body)));
  const content = messages.reduce((sum, message) => sum + Buffer.byteLength(message.content), 0);
  assert.ok(content < 160_000 - 2000, String(content));
});

test('an agent in the cloud is told what is not there', () => {
  const state = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'T',
    agentIds: ['mira'],
  });
  const system = (away: boolean) =>
    conversationContext(state, state.rooms[0]!, agentOf(state), { away })[0]!.content;
  assert.match(system(true), /You work in the cloud now/);
  assert.doesNotMatch(system(false), /You work in the cloud now/);
});
