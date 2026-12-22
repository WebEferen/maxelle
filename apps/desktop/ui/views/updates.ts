import { escapeText as e, icon } from '@maxelle/design-system';
import { renderMarkdown } from '../markdown.js';
import type { UpdateState } from '../updates.js';
import { act } from './activity.js';

/** In the sidebar, only while there is something to get. */
export function updateButton({ phase, version }: UpdateState): string {
  if (phase !== 'available' && phase !== 'ready') return '';
  const label = phase === 'ready' ? `Restart to use ${version}` : `Version ${version} is available`;
  return `<button type="button" class="dock-link dock-update" data-action="update-show" aria-label="${e(label)}">
        <span class="dock-glyph">${icon('download')}</span><span class="dock-label" aria-hidden="true">Update</span>
        <span class="dock-tip" aria-hidden="true">${e(label)}</span></button>`;
}

const buttonText = ({ phase, installs }: UpdateState) =>
  phase === 'ready' ? 'Restart now' : installs ? 'Download' : 'Open the download page';

export function updateRow(state: UpdateState): string {
  const { phase, current, version, message } = state;
  const fresh = phase === 'available' || phase === 'ready';
  const about: Record<UpdateState['phase'], string> = {
    idle: 'Maxelle looks for a new version every few hours.',
    checking: 'Checking…',
    current: 'This is the newest version.',
    available: message || `Version ${version} is available.`,
    downloading: `Downloading version ${version}…`,
    ready: `Version ${version} is ready. Your work is saved before the restart.`,
    failed: message,
  };
  return (
    `<div class="set-row"><span class="set-copy"><span class="set-title">${e('Maxelle ' + current)}</span><span class="set-hint" role="status">${e(about[phase])}</span></span>` +
    (fresh
      ? act('update-show', 'What’s new', { variant: 'ghost' }) +
        act('update-go', buttonText(state), { variant: 'primary' })
      : act('update-check', 'Check now', {
          attrs: { disabled: phase === 'checking' || phase === 'downloading' },
        })) +
    '</div>'
  );
}

export const updateDialog = (state: UpdateState): string =>
  `<div class="update-notes">${renderMarkdown(state.notes || 'Small fixes and improvements.', 'update')}</div>` +
  `<p class="set-hint">You have ${e(state.current)}.${state.phase === 'ready' ? ' Replies and tasks in progress stop when Maxelle restarts.' : ''}</p>` +
  `<div class="form-actions">${act('update-go', buttonText(state), { variant: 'primary' })}</div>`;
