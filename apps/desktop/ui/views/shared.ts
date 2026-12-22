import type { Agent, Workspace } from '@maxelle/core';
import { escapeText as e, action as btn, button as controlButton } from '@maxelle/design-system';
import { agentArt } from '../view-helpers.js';

export const button = (cmd: string, text: string, id = '', css = 'soft') =>
  btn(cmd, text, { id, className: css });
export const submit = (label: string, variant: 'primary' | 'secondary' = 'primary') =>
  controlButton({
    type: 'submit',
    label,
    variant,
    className: variant === 'primary' ? 'primary' : 'soft',
  });

export const findAgent = (s: Workspace, id: string) => s.agents.find((a) => a.id === id);

export function face(agent: Agent | undefined, small = false) {
  const classes = 'studio-face' + (small ? ' studio-face-small' : '');
  if (agent && ['maxelle', 'mira', 'niko'].includes(agent.id))
    return '<span class="' + classes + '"><img alt="" src="' + agentArt(agent.id) + '"></span>';
  return (
    '<span class="' +
    classes +
    ' studio-monogram" aria-hidden="true">' +
    e(Array.from(agent?.name || 'J')[0]) +
    '</span>'
  );
}

export function studioHead(title: string, extra = '') {
  return '<header class="studio-head"><h1>' + e(title) + '</h1>' + extra + '</header>';
}
