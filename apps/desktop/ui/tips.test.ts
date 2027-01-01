import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { installTips, tipsRedrawn } from './tips.js';

function setup(html: string) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
  const { document, window } = dom.window;
  // The module checks `instanceof Element`, which Node itself does not define.
  Object.assign(globalThis, {
    Element: window.Element,
    PointerEvent: window.PointerEvent ?? window.MouseEvent,
    FocusEvent: window.FocusEvent,
  });
  installTips(document);
  const fire = (type: string, target: EventTarget, init: Record<string, unknown> = {}) => {
    const event = new window.Event(type, { bubbles: true });
    Object.assign(event, { button: 0, buttons: 0, isPrimary: true, clientX: 5, clientY: 5 }, init);
    target.dispatchEvent(event);
  };
  const under = (selector: string | null) => {
    document.elementFromPoint = () => (selector ? document.querySelector(selector) : null);
  };
  return { document, fire, under };
}

test('Send keeps its tooltip hidden when sending redraws it under the pointer', () => {
  const { document, fire, under } = setup(
    '<form class="composer"><button class="composer-send" title="Send">Send</button></form>',
  );
  const send = document.querySelector('button')!;
  fire('pointerdown', send);
  assert.equal(send.hasAttribute('title'), false);
  // Sending replaces the form; the new button has its title again.
  document.body.innerHTML =
    '<form class="composer"><button class="composer-send" title="Stop">Stop</button></form>';
  under('.composer-send');
  tipsRedrawn(document);
  const next = document.querySelector('button')!;
  assert.equal(next.hasAttribute('title'), false);
  assert.equal(next.dataset.tip, 'Stop');
});

test('a redraw after the pointer moved leaves titles alone', () => {
  const { document, fire, under } = setup('<button id="a" title="Send">Send</button>');
  fire('pointerdown', document.querySelector('#a')!);
  fire('pointermove', document, { clientX: 40, clientY: 5 });
  document.body.innerHTML = '<button id="b" title="Settings">Settings</button>';
  under('#b');
  tipsRedrawn(document);
  assert.equal(document.querySelector('#b')!.getAttribute('title'), 'Settings');
});

test('a redraw with nothing under the press position is harmless', () => {
  const { document, fire, under } = setup('<button id="a" title="Send">Send</button>');
  fire('pointerdown', document.querySelector('#a')!);
  under(null);
  tipsRedrawn(document);
  under('#a');
  tipsRedrawn(document);
  assert.equal(document.querySelector('#a')!.hasAttribute('title'), false);
});
