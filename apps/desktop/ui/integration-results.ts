import { escapeText as e } from '@maxelle/design-system';

const limit = 50;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const more = (count: number) =>
  count > limit ? `<p class="result-more">${count - limit} more are in the raw response.</p>` : '';

function parsed(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// Everything here is data from a remote server: it is only ever escaped and shown.
function value(data: unknown, depth: number): string {
  if (data === null || data === undefined || data === '') return '<span>Empty</span>';
  if (typeof data !== 'object') return `<span>${e(data)}</span>`;
  if (depth > 3) return `<code>${e(JSON.stringify(data).slice(0, 600))}</code>`;
  if (Array.isArray(data)) {
    if (!data.length) return '<span>Nothing found</span>';
    return `<ol class="result-list">${data
      .slice(0, limit)
      .map((item: unknown) => `<li>${value(item, depth + 1)}</li>`)
      .join('')}</ol>${more(data.length)}`;
  }
  const entries = Object.entries(data);
  return `<dl class="result-fields">${entries
    .slice(0, limit)
    .map(([key, item]) => `<div><dt>${e(key)}</dt><dd>${value(item, depth + 1)}</dd></div>`)
    .join('')}</dl>${more(entries.length)}`;
}

function block(item: unknown): string {
  if (!isRecord(item)) return value(item, 1);
  if (item.type === 'text' && typeof item.text === 'string') {
    const data = parsed(item.text);
    return typeof data === 'string' ? `<p class="result-text">${e(data)}</p>` : value(data, 0);
  }
  const resource = isRecord(item.resource) ? item.resource : item;
  if (typeof resource.text === 'string') return `<p class="result-text">${e(resource.text)}</p>`;
  const about = typeof resource.uri === 'string' ? ' ' + resource.uri : '';
  return `<p class="result-more">${e(String(item.type ?? 'Other') + ' content is not shown.' + about)}</p>`;
}

export function renderResult(result: unknown): string {
  if (isRecord(result) && Array.isArray(result.content)) {
    if (result.content.length) return result.content.slice(0, limit).map(block).join('');
    if (result.structuredContent !== undefined) return value(result.structuredContent, 0);
    return '<p class="result-more">The tool returned nothing.</p>';
  }
  return value(result, 0);
}

export function describeParameters(schema: unknown): { list: string; template: string } {
  const properties = isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
  const required = isRecord(schema) && Array.isArray(schema.required) ? schema.required : [];
  const template: Record<string, unknown> = {};
  const rows = Object.entries(properties).map(([name, spec]) => {
    const info = isRecord(spec) ? spec : {};
    const type = typeof info.type === 'string' ? info.type : 'value';
    const needed = required.includes(name);
    if (needed)
      template[name] =
        type === 'number' || type === 'integer' ? 0 : type === 'boolean' ? false : '';
    return `<li><code>${e(name)}</code><span>${e(type + (needed ? ', required' : ''))}</span>${typeof info.description === 'string' ? `<small>${e(info.description)}</small>` : ''}</li>`;
  });
  return {
    list: rows.length ? `<ul class="tool-parameters">${rows.join('')}</ul>` : '',
    template: JSON.stringify(template, null, 2),
  };
}
