import { agentTemplates, type Agent } from '@maxelle/core';
import { escapeText as e, input } from '@maxelle/design-system';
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
/** `id` is the one a new agent will get, so the picture shown is already its own. */
export function agentForm(model: string, id: string, agent?: Agent): string {
  const templates = agentTemplates
    .map(({ id: from, name }) => button('agent-template', name, from, 'link'))
    .join(' ');
  return (
    `<form id="agent-form" data-id="${e(agent?.id ?? '')}" data-new="${e(id)}">` +
    `<div class="agent-look"><img src="${agentArt(agent?.id ?? id)}" alt="">` +
    (agent ? '' : button('agent-look', 'Another look', '', 'ghost')) +
    '</div><div class="agent-words">' +
    input({
      name: 'name',
      value: agent?.name ?? '',
      attrs: {
        required: true,
        maxlength: 60,
        autocomplete: 'off',
        placeholder: 'Name',
        'aria-label': 'Name',
      },
    }) +
    input({
      name: 'role',
      value: agent?.role ?? '',
      attrs: {
        required: true,
        maxlength: 100,
        autocomplete: 'off',
        placeholder: 'Role, for example project assistant',
        'aria-label': 'Role',
      },
    }) +
    '<textarea name="instructions" rows="4" required maxlength="4000" aria-label="What should this agent do?" placeholder="What should this agent do?">' +
    e(agent?.instructions ?? '') +
    '</textarea>' +
    (agent ? '' : `<p class="agent-start">Or start from ${templates}</p>`) +
    '</div>' +
    model +
    `<div class="agent-done">${submit(agent ? 'Save' : 'Add to team', 'primary')}</div></form>`
  );
}
