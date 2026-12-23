import { agentTemplates, type Agent } from '@maxelle/core';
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
    '<div class="actions">' +
    button('edit-agent', 'Edit', agent.id) +
    button('start-with', 'Start conversation', agent.id, 'primary') +
    '</div>'
  );
}
export function agentForm(model: string, agent?: Agent, template?: Omit<Agent, 'model'>) {
  const start = agent ?? template;
  return (
    (agent
      ? ''
      : '<div class="actions">' +
        agentTemplates
          .map(({ id, name }) => button('agent-template', 'Start from ' + name, id))
          .join('') +
        '</div>') +
    '<form id="agent-form" class="stack" data-id="' +
    e(agent?.id ?? '') +
    '">' +
    field(
      'Name',
      input({
        name: 'name',
        value: start?.name ?? '',
        attrs: { required: true, maxlength: 60, autocomplete: 'off' },
      }),
    ) +
    field(
      'Role',
      input({
        name: 'role',
        value: start?.role ?? '',
        attrs: { required: true, maxlength: 100, placeholder: 'For example, project assistant' },
      }),
    ) +
    field(
      'What should this agent do?',
      '<textarea name="instructions" rows="5" required maxlength="4000">' +
        e(start?.instructions ?? '') +
        '</textarea>',
    ) +
    model +
    submit(agent ? 'Save' : 'Add to team', 'primary') +
    '</form>'
  );
}
