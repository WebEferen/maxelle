import { escapeText as e } from '@maxelle/design-system';
import { act } from './activity.js';

export interface LocalState {
  models: {
    id: string;
    name: string;
    purpose: string;
    licence: string;
    source: string;
    bytes: number;
    received: number;
    state: 'absent' | 'downloading' | 'paused' | 'ready' | 'failed';
    error?: string;
  }[];
  ollama: {
    running: boolean;
    models: { name: string; bytes: number }[];
    pull?: { model: string; received: number; total: number; error?: string };
  };
}

/** Sizes and licences as ollama.com/library lists them. Both can use tools. */
export const suggestedModels = [
  { name: 'qwen3.5:2b', size: '2.7 GB', licence: 'Apache-2.0', note: 'For 8 GB of memory' },
  { name: 'qwen3.5:4b', size: '3.3 GB', licence: 'Apache-2.0', note: 'For 16 GB of memory' },
];

export const sizeText = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

const row = (title: string, hint: string, controls: string, extra = '') =>
  `<div class="set-row lm-row" data-key="lm:${e(title)}"><span class="set-copy"><span class="set-title">${e(title)}</span><span class="set-hint">${e(hint)}</span>${extra}</span><span class="lm-controls">${controls}</span></div>`;

const bar = (label: string, received: number, total: number) =>
  `<progress class="lm-progress" aria-label="${e(label)}" max="${total || 1}"${total ? ` value="${received}"` : ''}></progress>` +
  `<span class="set-hint">${total ? `${sizeText(received)} of ${sizeText(total)}` : 'Starting…'}</span>`;

const failure = (message = '') =>
  message ? `<span class="set-hint lm-error" role="alert">${e(message)}</span>` : '';

const button = (action: string, id: string, label: string, name: string, ghost = false) =>
  act(action, label, {
    id,
    aria: `${label} ${name}`,
    ...(ghost ? { variant: 'ghost' } : {}),
  });

function downloadRow(model: LocalState['models'][number]): string {
  const { id, name, state, bytes, received } = model;
  const size = sizeText(bytes);
  const hint = `${model.purpose} ${state === 'ready' ? `Downloaded, ${size} on disk.` : `${size}.`} Licence ${model.licence}.`;
  const controls =
    state === 'absent'
      ? button('local-download', id, 'Download now', name)
      : state === 'downloading'
        ? button('local-pause', id, 'Pause', name) +
          button('local-delete', id, 'Cancel', name, true)
        : state === 'ready'
          ? button('local-delete', id, 'Remove', name, true)
          : button('local-download', id, state === 'paused' ? 'Resume' : 'Try again', name) +
            button('local-delete', id, 'Cancel', name, true);
  return row(
    name,
    hint,
    controls,
    (state === 'downloading' || state === 'paused' ? bar(name, received, bytes) : '') +
      failure(model.error),
  );
}

function ollamaRows(ollama: LocalState['ollama'], inUse: string, setup: boolean): string {
  if (!ollama.running)
    return row(
      'Ollama is not running',
      'Maxelle runs a language model on this computer through Ollama. Install it from ollama.com, open it, then come back here.',
      act('local-site', 'Get Ollama'),
    );
  const { pull } = ollama;
  const use = (name: string) =>
    name === inUse
      ? '<span class="set-hint">In use</span>'
      : button('local-use', name, 'Use', name);
  const installed = ollama.models
    .map((model) =>
      row(
        model.name,
        `Downloaded, ${sizeText(model.bytes)} on disk.`,
        use(model.name) +
          (setup ? '' : button('local-remove', model.name, 'Remove', model.name, true)),
      ),
    )
    .join('');
  const names = new Set(ollama.models.map(({ name }) => name));
  const offered = [
    ...suggestedModels,
    ...(pull && !suggestedModels.some(({ name }) => name === pull.model)
      ? [{ name: pull.model, size: '', licence: '', note: '' }]
      : []),
  ]
    .filter(({ name }) => !names.has(name) || pull?.model === name)
    .map(({ name, size, licence, note }) => {
      const current = pull?.model === name ? pull : undefined;
      const hint = [note, size && `${size} download`, licence && `licence ${licence}`]
        .filter(Boolean)
        .join(', ');
      return row(
        name,
        hint,
        current && !current.error
          ? button('local-stop', name, 'Stop', name, true)
          : button('local-pull', name, current ? 'Try again' : 'Download now', name),
        current
          ? (current.error ? '' : bar(name, current.received, current.total)) +
              failure(current.error)
          : '',
      );
    })
    .join('');
  return installed + offered;
}

/** The same list in Settings and in setup. Setup offers, Settings also removes. */
export function localModelsView(
  state: LocalState | undefined,
  inUse: string,
  setup = false,
): string {
  if (!state) return '<p class="set-hint">Looking at this computer…</p>';
  return (
    '<div class="set-panel">' +
    state.models.map(downloadRow).join('') +
    `</div><${setup ? 'h2' : 'h3'} class="lm-title">Small language model</${setup ? 'h2' : 'h3'}><div class="set-panel">` +
    ollamaRows(state.ollama, inUse, setup) +
    '</div>'
  );
}
