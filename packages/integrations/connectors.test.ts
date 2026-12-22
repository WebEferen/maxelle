import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createConnectorRegistry } from './catalog.js';
import { connectors } from './connectors/index.js';
import { isLogo } from './contracts.js';

const root = process.cwd();

test('every file in connectors is listed, under its own id', () => {
  const files = readdirSync(join(root, 'packages/integrations/connectors'))
    .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
    .map((name) => name.slice(0, -3));
  assert.deepEqual(connectors.map((item) => item.id).sort(), files.sort());
});

test('a server without a list of tools offers only those marked as read-only', () => {
  for (const item of connectors)
    if (item.kind === 'mcp')
      assert.notEqual([...item.readOnlyTools].length > 0, !!item.readOnlyHinted, item.id);
});

test('a logo is path commands and nothing else', () => {
  assert.ok(isLogo('M4.459 4.208c.746.606 1.026-.56z'));
  assert.ok(!isLogo('M0 0"/><script>alert(1)</script>'));
  assert.ok(!isLogo('url(#x)'));
  const wiki = {
    id: 'wiki',
    name: 'Wiki',
    kind: 'mcp',
    url: 'https://example.org/mcp',
    readOnlyTools: [],
  } as const;
  assert.throws(() => createConnectorRegistry([{ ...wiki, logo: 'M0 0"/><b>' }], ''), /logo/);
  const { catalog } = createConnectorRegistry([{ ...wiki, logo: 'M0 0h24z' }], '');
  assert.equal(catalog.find((item) => item.id === 'wiki')?.logo, 'M0 0h24z');
});
