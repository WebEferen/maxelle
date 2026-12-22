import type { Agent } from '@maxelle/core';
import { escapeText as e, field, input } from '@maxelle/design-system';
import { agentArt } from '../view-helpers.js';
import { button, submit } from './shared.js';

export function agentDialog(agent: Agent) {
  return (
    '<div class="agent-intro"><img src="' +
    agentArt(agent.id) +
    '" alt=""><div><span class="eyebrow">' +
    e(agent.role) +
    '</span><p>' +
    e(agent.instructions) +
    '</p></div></div>' +
    button('start-with', 'Start conversation', agent.id, 'primary')
  );
}
export function newAgentDialog() {
  return (
    '<form id="agent-form" class="stack">' +
    field(
      'Name',
      input({ name: 'name', attrs: { required: true, maxlength: 60, autocomplete: 'off' } }),
    ) +
    field(
      'Role',
      input({
        name: 'role',
        attrs: { required: true, maxlength: 100, placeholder: 'For example, project assistant' },
      }),
    ) +
    field(
      'What should this agent do?',
      '<textarea name="instructions" rows="3" required maxlength="1600"></textarea>',
    ) +
    '' +
    submit('Add to team', 'primary') +
    '</form>'
  );
}
