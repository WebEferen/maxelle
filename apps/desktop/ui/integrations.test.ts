import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConnectorCatalogEntry, InstalledIntegration } from '@maxelle/integrations/contracts';
import {
  needsToken,
  partStatus,
  services,
  serviceStatus,
  tokenGuide,
} from './integration-catalog.js';
import { describeParameters, renderResult } from './integration-results.js';

const entry = (id: string, kind: ConnectorCatalogEntry['kind'], requiresToken = false) => ({
  id,
  name: id === 'github' ? 'GitHub MCP' : id === 'github-webhook' ? 'GitHub webhooks' : id,
  kind,
  url: '',
  description: 'About ' + id,
  requiresToken,
  access: requiresToken ? ('key' as const) : ('open' as const),
  category: 'work' as const,
});
const record = (
  provider: string,
  kind: InstalledIntegration['kind'],
  hasToken = false,
  id = provider,
): InstalledIntegration => ({
  id,
  name: id,
  kind,
  provider,
  url: '',
  hasToken,
  webhookPath: kind === 'mcp' ? null : '/hooks/' + id,
});
const catalog = [
  entry('github-webhook', 'github-webhook'),
  entry('github', 'mcp', true),
  entry('notes', 'mcp'),
];
const time = (iso: string) => iso;

test('a service with MCP and webhook is one entry with two parts, custom ones stand alone', () => {
  const list = services(catalog, [
    record('github-webhook', 'github-webhook'),
    record('custom', 'mcp', false, 'custom-1'),
  ]);
  assert.deepEqual(
    list.map((item) => [item.key, item.name, item.parts.map((part) => part.role)]),
    [
      ['github', 'GitHub', ['tools', 'events']],
      ['notes', 'notes', ['tools']],
      ['custom-1', 'custom-1', ['tools']],
    ],
  );
  assert.equal(list[0].parts[0].record, undefined);
  assert.equal(list[0].parts[1].record?.id, 'github-webhook');
});

test('status reports a lost token, failures and deliveries', () => {
  const [github] = services(catalog, [
    record('github', 'mcp'),
    record('github-webhook', 'github-webhook'),
  ]);
  const [tools, events] = github.parts;
  assert.ok(needsToken(tools));
  assert.equal(partStatus(tools, { state: 'ok', detail: 'x' }, [], time).tone, 'warn');
  const stored = { ...tools, record: record('github', 'mcp', true) };
  assert.equal(partStatus(stored, undefined, [], time).label, 'Not checked');
  assert.deepEqual(partStatus(stored, { state: 'failed', detail: 'Rejected.' }, [], time), {
    tone: 'failed',
    label: 'Failed',
    detail: 'Rejected.',
  });
  assert.equal(partStatus(events, undefined, [], time).tone, 'idle');
  const delivery = {
    id: 'github-webhook:1',
    sourceId: 'github-webhook',
    deliveryId: '1',
    receivedAt: '2026-12-22T09:00:00.000Z',
    type: 'ping',
    summary: '',
    action: '',
    repository: '',
  };
  assert.equal(partStatus(events, undefined, [delivery], time).label, 'Receiving events');
  assert.equal(partStatus({ role: 'tools' }, undefined, [], time).label, 'Not set up');
});

test('a tile puts a problem before what works and ignores parts not set up', () => {
  const [github] = services(catalog, [
    record('github', 'mcp', true),
    record('github-webhook', 'github-webhook'),
  ]);
  const [tools, events] = github.parts;
  const ok = { tone: 'ok', label: 'Receiving events', detail: '' } as const;
  const failed = { tone: 'failed', label: 'Failed', detail: '' } as const;
  const summary = [
    { part: events, state: ok },
    { part: tools, state: failed },
  ];
  assert.equal(serviceStatus(summary).label, 'Failed');
  const unset = { part: { role: 'tools' as const }, state: failed };
  assert.equal(serviceStatus([unset, summary[0]]).label, 'Receiving events');
  assert.equal(serviceStatus([unset]).label, 'Not connected');
});

test('token instructions fall back to the connector help text', () => {
  assert.deepEqual(tokenGuide({ tokenHelp: 'Use a read key.' }).steps, ['Use a read key.']);
  assert.equal(tokenGuide().steps.length, 1);
});

test('tool results render as fields and never as markup', () => {
  const html = renderResult({
    content: [
      { type: 'text', text: JSON.stringify([{ title: '<img src=x onerror=alert(1)>', open: 0 }]) },
      { type: 'text', text: '{not json <b>' },
      { type: 'image', data: 'AAAA' },
    ],
  });
  assert.doesNotMatch(html, /<img|<b>|AAAA/);
  assert.match(html, /<dt>title<\/dt><dd><span>&lt;img/);
  assert.match(html, /<dd><span>0<\/span>/);
  assert.match(html, /\{not json &lt;b&gt;/);
  assert.match(html, /image content is not shown/);
});

test('empty, deep and very long results stay bounded', () => {
  assert.match(renderResult({ content: [] }), /returned nothing/);
  assert.match(renderResult({ content: [], structuredContent: { a: 1 } }), /<dt>a<\/dt>/);
  assert.match(renderResult(Array.from({ length: 80 }, (_, i) => i)), /30 more/);
  let deep: unknown = 'end';
  for (let i = 0; i < 20; i++) deep = { deep };
  assert.ok(renderResult(deep).length < 800);
});

test('parameters list required fields and build a template', () => {
  const described = describeParameters({
    type: 'object',
    properties: { query: { type: 'string' }, limit: { type: 'integer' }, '<x>': {} },
    required: ['query', 'limit'],
  });
  assert.deepEqual(JSON.parse(described.template), { query: '', limit: 0 });
  assert.match(described.list, /string, required/);
  assert.match(described.list, /&lt;x&gt;/);
  assert.deepEqual(describeParameters(undefined), { list: '', template: '{}' });
});
