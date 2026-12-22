import { icon, type IconName } from './icons.js';
export { icon, type IconName } from './icons.js';

type DataValue = string | number | boolean | null | undefined;
export type ControlAttributes = Readonly<Record<string, DataValue>>;
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'icon';

export interface ButtonConfig {
  label?: string;
  variant?: ButtonVariant;
  icon?: string;
  className?: string;
  attrs?: ControlAttributes;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
}

export interface SelectOption {
  value?: string | number;
  label?: string;
  id?: string | number;
  name?: string;
  disabled?: boolean;
}

export interface SelectConfig {
  name?: string;
  options?: readonly SelectOption[];
  value?: DataValue;
  attrs?: ControlAttributes;
  label?: string;
}

export interface InputConfig {
  name?: string;
  type?: string;
  value?: DataValue;
  attrs?: ControlAttributes;
}

export interface ToggleConfig {
  name?: string;
  label: string;
  checked?: boolean;
  attrs?: ControlAttributes;
}

export interface MenuItem {
  label: string;
  action: string;
  id?: string;
  checked?: boolean;
  disabled?: boolean;
  description?: string;
  icon?: string;
}

export interface MenuConfig {
  label: string;
  items: readonly MenuItem[];
  icon?: string;
  attrs?: ControlAttributes;
  className?: string;
}

export interface ActionOptions {
  id?: string;
  variant?: ButtonVariant;
  className?: string;
  aria?: string;
  pictogram?: IconName | '';
  disabled?: boolean;
}

const htmlEntities: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeText(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => htmlEntities[char] ?? char);
}

const knownAttribute =
  /^(?:id|name|value|type|title|placeholder|autocomplete|inputmode|pattern|min|max|step|minlength|maxlength|rows|role|tabindex|for|size|accept|class|list|autocapitalize|spellcheck|disabled|checked|required|readonly|multiple|autofocus|selected|hidden|aria-[a-z][a-z-]*|data-[a-z][a-z0-9-]*)$/;
const booleanAttributes = new Set([
  'disabled',
  'checked',
  'required',
  'readonly',
  'multiple',
  'autofocus',
  'selected',
  'hidden',
]);

function attributes(values: ControlAttributes): string {
  return Object.entries(values)
    .map(([name, value]) => {
      if (!knownAttribute.test(name) || value == null) return '';
      if (booleanAttributes.has(name)) return value ? ' ' + name : '';
      return ' ' + name + '="' + escapeText(value) + '"';
    })
    .join('');
}

const classes = (...names: readonly DataValue[]): string => names.filter(Boolean).join(' ');
const buttonVariants = new Set(['primary', 'secondary', 'ghost', 'icon']);

export function button({
  label = '',
  variant = 'secondary',
  icon = '',
  className = '',
  attrs = {},
  type = 'button',
  disabled = false,
}: ButtonConfig = {}): string {
  const resolved = buttonVariants.has(variant) ? variant : 'secondary';
  const classList = classes('jx-button', 'jx-button--' + resolved, className, attrs.class);
  // icon is trusted SVG from the application's icon family. Labels and attributes are escaped.
  return (
    '<button' +
    attributes({ ...attrs, type, disabled: disabled || attrs.disabled, class: classList }) +
    '>' +
    icon +
    escapeText(label) +
    '</button>'
  );
}

export function optionList(items: readonly SelectOption[], selected?: DataValue): string {
  return items
    .map((item) => {
      const value = item.value ?? item.id ?? '';
      return (
        '<option' +
        attributes({
          value,
          selected: selected != null && String(selected) === String(value),
          disabled: item.disabled,
        }) +
        '>' +
        escapeText(item.label ?? item.name ?? value) +
        '</option>'
      );
    })
    .join('');
}

export function select({
  name,
  options = [],
  value,
  attrs = {},
  label,
}: SelectConfig = {}): string {
  const accessibleName = attrs['aria-labelledby'] ? undefined : (attrs['aria-label'] ?? label);
  const control = attributes({
    ...attrs,
    name: name ?? attrs.name,
    'aria-label': accessibleName,
    class: classes('jx-select__control', attrs.class),
  });
  return (
    '<span class="jx-select"><select' +
    control +
    '>' +
    optionList(options, value) +
    '</select></span>'
  );
}

export function field(label: string, inner: string): string {
  return (
    '<label class="field jx-field"><span class="jx-field__label">' +
    escapeText(label) +
    '</span>' +
    inner +
    '</label>'
  );
}

export function selectField(label: string, config: SelectConfig): string {
  return field(label, select(config));
}

export function input({ name, type = 'text', value, attrs = {} }: InputConfig = {}): string {
  return (
    '<input' +
    attributes({
      ...attrs,
      type,
      name: name ?? attrs.name,
      value: value ?? attrs.value,
      class: classes('jx-input', attrs.class),
    }) +
    '>'
  );
}

export function toggle({ name, label, checked = false, attrs = {} }: ToggleConfig): string {
  return (
    '<label class="jx-toggle"><input' +
    attributes({
      ...attrs,
      type: 'checkbox',
      role: 'switch',
      name: name ?? attrs.name,
      checked,
      class: classes('jx-toggle__control', attrs.class),
    }) +
    '><span class="jx-toggle__track" aria-hidden="true"></span><span class="jx-toggle__label">' +
    escapeText(label) +
    '</span></label>'
  );
}

let nextMenu = 0;

export function menu({ label, items, icon = '', attrs = {}, className = '' }: MenuConfig): string {
  const id = 'jx-menu-' + ++nextMenu;
  const triggerId = attrs.id || id + '-trigger';
  const trigger = button({
    label,
    icon,
    variant: 'ghost',
    className: 'jx-menu__trigger',
    attrs: {
      ...attrs,
      id: triggerId,
      'data-jx-trigger': '',
      'aria-controls': id,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
    },
  });
  const rows = items
    .map((item) => {
      const radio = typeof item.checked === 'boolean';
      const row = attributes({
        type: 'button',
        class: 'jx-menu__item',
        role: radio ? 'menuitemradio' : 'menuitem',
        tabindex: '-1',
        'aria-checked': radio ? item.checked : undefined,
        'data-action': item.action,
        'data-id': item.id,
        disabled: item.disabled,
      });
      const detail = item.description ? '<small>' + escapeText(item.description) + '</small>' : '';
      return (
        '<button' +
        row +
        '>' +
        (item.icon || '') +
        '<span class="jx-menu__copy"><span>' +
        escapeText(item.label) +
        '</span>' +
        detail +
        '</span>' +
        (radio ? '<span class="jx-menu__indicator" aria-hidden="true"></span>' : '') +
        '</button>'
      );
    })
    .join('');
  return (
    '<div class="' +
    escapeText(classes('jx-menu', className)) +
    '" data-jx-menu>' +
    trigger +
    '<div' +
    attributes({
      class: 'jx-menu__surface',
      id,
      role: 'menu',
      'aria-labelledby': triggerId,
      hidden: true,
      'data-jx-surface': '',
    }) +
    '>' +
    rows +
    '</div></div>'
  );
}

const listeners = new WeakMap<Document | HTMLElement, () => void>();

export function installControls(root: Document | HTMLElement = document): () => void {
  const existing = listeners.get(root);
  if (existing) return existing;
  let openGroup: HTMLElement | null = null;

  function parts(group: HTMLElement) {
    return {
      trigger: group.querySelector<HTMLButtonElement>('[data-jx-trigger]'),
      surface: group.querySelector<HTMLElement>('[data-jx-surface]'),
    };
  }

  function items(surface: HTMLElement | null): HTMLButtonElement[] {
    if (!surface) return [];
    return Array.from(
      surface.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)'),
    );
  }

  function close(restoreFocus = false) {
    if (!openGroup) return;
    const { trigger, surface } = parts(openGroup);
    openGroup = null;
    if (!trigger || !surface) return;
    surface.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && trigger.isConnected) trigger.focus();
  }

  function open(group: HTMLElement, target: 'selected' | 'first' | 'last' = 'selected'): void {
    close();
    const { trigger, surface } = parts(group);
    if (!trigger || !surface) return;
    openGroup = group;
    trigger.setAttribute('aria-expanded', 'true');
    surface.hidden = false;
    const viewport = group.ownerDocument.documentElement;
    const rect = trigger.getBoundingClientRect();
    const below = viewport.clientHeight - rect.bottom;
    group.dataset.side = below < surface.offsetHeight + 8 && rect.top > below ? 'top' : 'bottom';
    group.dataset.align =
      rect.left + surface.offsetWidth > viewport.clientWidth - 8 ? 'end' : 'start';
    const list = items(surface);
    const selected = list.find((item) => item.getAttribute('aria-checked') === 'true');
    const focus =
      target === 'last' ? list.at(-1) : target === 'first' ? list[0] : (selected ?? list[0]);
    focus?.focus({ preventScroll: true });
  }

  function groupOf(target: EventTarget | null): HTMLElement | null {
    return target instanceof Element ? target.closest<HTMLElement>('[data-jx-menu]') : null;
  }

  function click(event: Event): void {
    if (!(event.target instanceof Element)) return;
    const group = groupOf(event.target);
    if (!group || !root.contains(group)) {
      close();
      return;
    }
    if (event.target.closest('[data-jx-trigger]')) {
      if (group === openGroup) close(true);
      else open(group);
    } else if (group === openGroup && event.target.closest('button[role^="menuitem"]')) {
      close(true);
    }
  }

  function keydown(event: Event): void {
    if (!(event instanceof KeyboardEvent) || !(event.target instanceof Element)) return;
    const group = groupOf(event.target);
    if (event.key === 'Escape' && openGroup) {
      event.preventDefault();
      close(true);
      return;
    }
    if (!group || !root.contains(group)) return;
    const isTrigger = Boolean(event.target.closest('[data-jx-trigger]'));
    if (isTrigger && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      open(group, event.key === 'ArrowUp' || event.key === 'End' ? 'last' : 'first');
      return;
    }
    if (group !== openGroup) return;
    if (event.key === 'Tab') {
      // Return to the trigger before the browser continues its usual tab order.
      close(true);
      return;
    }
    const list = items(parts(group).surface);
    const focused = event.target.closest('button');
    const index = focused ? list.indexOf(focused) : -1;
    if (index < 0 || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? list.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[next]?.focus();
  }

  // WebKit does not focus a clicked button. Focus would leave the menu, close it, and the click
  // would then open it again.
  function mousedown(event: Event): void {
    if (!(event.target instanceof Element) || !event.target.closest('[data-jx-trigger]')) return;
    if (openGroup && groupOf(event.target) === openGroup) event.preventDefault();
  }
  function focusin(event: Event): void {
    if (openGroup && event.target instanceof Node && !openGroup.contains(event.target)) close();
  }
  root.addEventListener('mousedown', mousedown);
  root.addEventListener('click', click);
  root.addEventListener('keydown', keydown);
  root.addEventListener('focusin', focusin);
  const dispose = () => {
    close();
    root.removeEventListener('mousedown', mousedown);
    root.removeEventListener('click', click);
    root.removeEventListener('keydown', keydown);
    root.removeEventListener('focusin', focusin);
    listeners.delete(root);
  };
  listeners.set(root, dispose);
  return dispose;
}

export { optionList as options };

const legacyButtonVariants: Readonly<Record<string, ButtonVariant>> = {
  primary: 'primary',
  'studio-cta': 'primary',
  'team-chat': 'primary',
  'icon-button': 'icon',
  'plan-step': 'icon',
  'text-button': 'ghost',
  'plain-action': 'ghost',
  'studio-text': 'ghost',
  'plan-empty-link': 'ghost',
  'turn-task': 'ghost',
  ghost: 'ghost',
};

export function action(
  actionName: string,
  label: string,
  {
    id = '',
    className = 'soft',
    variant,
    aria = '',
    pictogram = '',
    disabled = false,
  }: ActionOptions = {},
): string {
  const appearance =
    variant ??
    className
      .split(/\s+/)
      .map((key) => legacyButtonVariants[key])
      .find(Boolean) ??
    'secondary';
  return button({
    label,
    variant: appearance,
    icon: pictogram ? icon(pictogram) : '',
    className,
    disabled,
    attrs: { 'data-action': actionName, 'data-id': id, 'aria-label': aria || label },
  });
}

export function titleBlock(title: string, eyebrow = '', extra = ''): string {
  const heading = eyebrow ? '<span class="eyebrow">' + escapeText(eyebrow) + '</span>' : '';
  return (
    '<header class="page-head"><div>' +
    heading +
    '<h1>' +
    escapeText(title) +
    '</h1></div>' +
    extra +
    '</header>'
  );
}
