import { button, escapeText as e, icon, menu } from '@maxelle/design-system';

/**
 * MICROPHONE SLOT: the dictation control goes here, left of Send. `formId` is the id of the
 * composer form ('chat-compose' or 'home-compose'); its textarea has name="text". Dispatch an
 * `input` event after writing into it so the height, draft and Send button follow.
 */
export function composerMicSlot(_formId: string): string {
  return '';
}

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
  busy?: boolean;
}

export function composer(config: ComposerConfig): string {
  const { id, inputId, className = '', value = '', placeholder, maxLength, who, busy } = config;
  const add = menu({
    label: '',
    icon: icon('plus'),
    className: 'composer-add',
    attrs: { id: id + '-add', 'aria-label': 'Add to message', title: 'Add' },
    items: [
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
    '><div class="mention-list" role="listbox" aria-label="Agents to mention" id="' +
    e(id) +
    '-mentions" hidden></div><textarea' +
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
    composerMicSlot(id) +
    button({
      type: 'submit',
      variant: 'primary',
      icon: icon('send'),
      className: 'composer-send',
      disabled: busy || !value.trim(),
      attrs: { 'aria-label': 'Send', title: 'Send' },
    }) +
    '</div></div></form>'
  );
}
