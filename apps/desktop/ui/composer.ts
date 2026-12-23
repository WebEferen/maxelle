import { button, escapeText as e, icon, menu } from '@maxelle/design-system';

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
  /** Files waiting to be sent. */
  tray?: string;
  /** The dictation control, where the app can record. */
  mic?: string;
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
    items: [
      { label: 'Attach files', action: 'composer-attach', id },
      { label: 'Model and context', description: config.model, action: 'panel-open', id },
      { label: 'Open the browser', action: 'web-open', id },
      { label: 'Let an agent use the browser', action: 'composer-browser', id },
      { label: 'Use this computer', action: 'composer-computer', id },
      { label: 'Use the cloud computer', action: 'composer-cloud', id },
      { label: 'Use an integration', action: 'composer-integration', id },
      { label: 'Save as note', action: 'keep-note', id },
      { label: 'Create task from draft', action: 'composer-task', id },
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
    button({
      type: 'submit',
      variant: 'primary',
      icon: icon('send'),
      className: 'composer-send',
      disabled: busy || (!value.trim() && !tray),
      attrs: { 'aria-label': 'Send', title: 'Send' },
    }) +
    '</div></div></form>'
  );
}
