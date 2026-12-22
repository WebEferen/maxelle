import test from 'node:test';
import assert from 'node:assert/strict';
import { createMotion, enterItem, enterPage } from './motion.js';

function page(...keys: string[]) {
  const element = (key: string) => {
    const classes = new Set<string>();
    return {
      classes,
      classList: { add: (name: string) => classes.add(name) },
      getAttribute: () => key,
    };
  };
  const head = element('');
  const items = keys.map(element);
  const root = { firstElementChild: head, querySelectorAll: () => items };
  return { root: root as unknown as Element, head, items };
}

test('a page change animates the page and no items', () => {
  const motion = createMotion();
  const first = page('a', 'b');
  motion(first.root, 'tasks');
  assert.ok(first.head.classes.has(enterPage));
  assert.ok(first.items.every((item) => !item.classes.size));
});

test('a repeated render is still, and only new items enter', () => {
  const motion = createMotion();
  motion(page('a').root, 'tasks');
  const same = page('a');
  motion(same.root, 'tasks');
  assert.equal(same.head.classes.size + same.items[0].classes.size, 0);
  const more = page('a', 'b');
  motion(more.root, 'tasks');
  assert.equal(more.items[0].classes.size, 0);
  assert.ok(more.items[1].classes.has(enterItem));
  assert.equal(more.head.classes.size, 0);
});

test('an item that left and returned enters again, and a missing root is ignored', () => {
  const motion = createMotion();
  motion(page('a', 'b').root, 'tasks');
  motion(page('a').root, 'tasks');
  const back = page('a', 'b');
  motion(back.root, 'tasks');
  assert.ok(back.items[1].classes.has(enterItem));
  motion(null, 'other');
});
