import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { findIdea, toolIdeas } from './automation-ideas.js';
import { automationsView } from './views/automations.js';

test('ideas and events that need a connection appear only once it is there', () => {
  const state = core.createWorkspace();
  const none = automationsView(state, { native: true });
  assert.doesNotMatch(none, /When something happens|Ideas from your tools/);
  assert.match(none, /Ideas to start from/);

  const jira = automationsView(state, { native: true, connected: new Set(['jira']) });
  assert.match(jira, /My Jira day/);
  assert.doesNotMatch(jira, /When something happens|Pull requests/);

  const events = automationsView(state, { native: true, connected: new Set(['github-webhook']) });
  assert.match(events, /New GitHub issues/);
  assert.doesNotMatch(events, /Ideas from your tools/);
});

test('every idea can be found by the title its button carries', () => {
  for (const idea of toolIdeas(new Set(['github', 'jira', 'linear'])))
    assert.equal(findIdea(idea.title), idea);
});
