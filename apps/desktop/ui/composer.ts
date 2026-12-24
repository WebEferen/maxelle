import { button, escapeText as e, icon, menu, type MenuConfig } from '@maxelle/design-system';

export interface ComposerConfig {
  id: string;
  inputId?: string;
  className?: string;
  value?: string;
  placeholder: string;
  maxLength: number;
  who: string;
  /** Agents already taking part; mentioning anyone else is shown as joining. */
  members: readonly string[];
  /** The model in use, shown under its menu entry. */
  model: string;
  busy?: boolean;
  /** While busy, this action takes the place of Send. */
  stop?: string;
  /** Files waiting to be sent. */
  tray?: string;
  /** The dictation control, where the app can record. */
  mic?: string;
  /** A folder can be picked for this conversation. */
  folders?: boolean;
  /** Instead of the usual entries of the add menu. */
  items?: MenuConfig['items'];
}

export function composer(config: ComposerConfig): string {
  const {
    id,
    inputId,
    className = '',
    value = '',
    placeholder,
    maxLength,
    who,
    busy,
    tray = '',
  } = config;
  const add = menu({
    label: '',
    icon: icon('plus'),
    className: 'composer-add',
    attrs: { id: id + '-add', 'aria-label': 'Add to message', title: 'Add' },
    items: config.items ?? [
      { label: 'Attach files', icon: icon('attach'), action: 'composer-attach', id },
      ...(config.folders
        ? [{ label: 'Work in a folder', icon: icon('folder'), action: 'folder-pick', id: '' }]
        : []),
      {
        label: 'Model and context',
        description: config.model,
        icon: icon('activity'),
        action: 'panel-open',
        id,
      },
      { label: 'Open the browser', icon: icon('browser'), action: 'web-open', id },
      {
        label: 'Let an agent use the browser',
        icon: icon('pointer'),
        action: 'composer-browser',
        id,
      },
      { label: 'Use this computer', icon: icon('computer'), action: 'composer-computer', id },
      { label: 'Use the cloud computer', icon: icon('cloud'), action: 'composer-cloud', id },
      {
        label: 'Use an integration',
        icon: icon('integrations'),
        action: 'composer-integration',
        id,
      },
      { label: 'Take notes of a meeting', icon: icon('mic'), action: 'meeting-new', id },
      { label: 'Save as note', icon: icon('note'), action: 'keep-note', id },
      { label: 'Create task from draft', icon: icon('tasks'), action: 'composer-task', id },
    ],
  });
  return (
    '<form id="' +
    e(id) +
    '" class="composer ' +
    e(className) +
    '" data-members="' +
    e(config.members.join(' ')) +
    '"' +
    (busy ? ' data-busy' : '') +
    '><div class="mention-list" role="listbox" aria-label="Suggestions" id="' +
    e(id) +
    '-mentions" hidden></div>' +
    tray +
    '<textarea' +
    (inputId ? ' id="' + e(inputId) + '"' : '') +
    ' name="text" rows="1" maxlength="' +
    maxLength +
    '" aria-label="Message" aria-autocomplete="list" aria-controls="' +
    e(id) +
    '-mentions" placeholder="' +
    e(placeholder) +
    '">' +
    e(value) +
    '</textarea><div class="composer-bar"><div class="composer-start">' +
    add +
    who +
    '</div><div class="composer-end">' +
    (config.mic ?? '') +
    (config.stop
      ? button({
          variant: 'primary',
          icon: icon('stop'),
          className: 'composer-stop',
          attrs: { 'data-action': config.stop, 'data-id': '', 'aria-label': 'Stop', title: 'Stop' },
        })
      : button({
          type: 'submit',
          variant: 'primary',
          icon: icon('send'),
          className: 'composer-send',
          disabled: busy || (!value.trim() && !tray),
          attrs: { 'aria-label': 'Send', title: 'Send' },
        })) +
    '</div></div></form>'
  );
}
