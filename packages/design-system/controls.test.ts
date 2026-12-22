import test from 'node:test';
import assert from 'node:assert/strict';
import { action, button, field, icon, input, menu, selectField, toggle } from './controls.js';

test('button variants preserve action routing, escape data and keep SVG decorative', () => {
  const text = action('edit', 'Edit "<note>"', {
    id: 'a"b',
    className: 'studio-cta',
    pictogram: 'edit',
  });
  assert.match(text, /class="jx-button jx-button--primary studio-cta"/);
  assert.match(text, /data-action="edit"/);
  assert.match(text, /data-id="a&quot;b"/);
  assert.match(text, /aria-hidden="true"/);
  assert.match(text, /Edit &quot;&lt;note&gt;&quot;/);
  assert.equal(
    button({ label: 'X', attrs: { onclick: 'untrusted', disabled: true } }).includes('onclick'),
    false,
  );
  assert.match(button({ label: 'X', attrs: { disabled: true } }), / disabled/);
});

test('labelled native inputs preserve selection, data binding and a false switch state', () => {
  const markup = selectField('Model', {
    name: 'model',
    value: '0',
    options: [
      { value: 0, label: 'Zero' },
      { id: 'cloud', name: 'Cloud' },
    ],
    attrs: { id: 'select-model' },
  });
  assert.match(markup, /<label[^>]*>.*Model.*<select[^>]*name="model"[^>]*>/);
  assert.match(markup, /<option value="0" selected>Zero<\/option>/);
  assert.match(markup, /<option value="cloud">Cloud<\/option>/);
  assert.match(
    field('Name', input({ name: 'title', value: '<b>', attrs: { required: true } })),
    /value="&lt;b&gt;"/,
  );
  assert.match(
    toggle({ label: 'Notify', name: 'enabled', checked: false }),
    /type="checkbox" role="switch"/,
  );
  assert.doesNotMatch(
    toggle({ label: 'Notify', name: 'enabled', checked: false }),
    /\schecked(?:\s|>)/,
  );
});

test('menus have distinct accessible identities and selectable and disabled items', () => {
  const first = menu({
    label: 'Pick agent',
    items: [
      { label: 'Mira', action: 'choose', id: 'mira', checked: true },
      { label: 'Disabled', action: 'choose', id: 'niko', checked: false, disabled: true },
    ],
  });
  const second = menu({ label: 'Actions', items: [] });
  const controls = (markup: string) => /aria-controls="([^"]+)"/.exec(markup)?.[1];
  assert.notEqual(controls(first), controls(second));
  assert.ok(first.includes('id="' + controls(first) + '"'));
  assert.match(first, /aria-expanded="false"/);
  assert.match(
    first,
    /role="menuitemradio" tabindex="-1" aria-checked="true" data-action="choose" data-id="mira"/,
  );
  assert.match(first, /aria-checked="false" data-action="choose" data-id="niko" disabled/);
  assert.match(first, / hidden/);
});

test('the six dock symbols and sidebar use distinct scalable outlines', () => {
  const names = [
    'team',
    'chats',
    'calendar',
    'tasks',
    'integrations',
    'settings',
    'sidebar',
  ] as const;
  const glyphs = names.map(icon);
  assert.equal(new Set(glyphs).size, names.length);
  for (const glyph of glyphs) {
    assert.match(glyph, /viewBox="0 0 24 24"/);
    assert.match(glyph, /aria-hidden="true"/);
    assert.match(glyph, /stroke-linecap="round"/);
    assert.match(glyph, /<(?:path|circle|rect)/);
  }
});
