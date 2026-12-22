import assert from 'node:assert/strict';
import test from 'node:test';
import { ThreadFollow } from './thread-follow.js';

function thread(height: number) {
  let top = 0;
  return {
    clientHeight: 100,
    scrollHeight: height,
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
    },
  };
}

test('a reply is followed at the end, and one small scroll up lets go', () => {
  const follow = new ThreadFollow();
  const el = thread(500);
  follow.toEnd(el);
  el.scrollHeight = 560;
  follow.read(el);
  follow.settle(el);
  assert.equal(el.scrollTop, 460);

  el.scrollTop -= 12;
  el.scrollHeight = 600;
  follow.read(el);
  follow.settle(el);
  assert.equal(el.scrollTop, 448);
  assert.equal(follow.following, false);
});

test('a redraw keeps the place, and reaching the end follows again', () => {
  const follow = new ThreadFollow();
  const old = thread(900);
  follow.toEnd(old);
  old.scrollTop = 200;
  follow.read(old);
  const next = thread(950);
  follow.settle(next, old.scrollTop);
  assert.equal(next.scrollTop, 200);

  next.scrollTop = 850;
  follow.read(next);
  next.scrollHeight = 1000;
  follow.settle(next);
  assert.equal(next.scrollTop, 900);
});
