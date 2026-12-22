import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { Browser, browserTools } from './browser.js';
import { hostChannel, WebView } from './web-view.js';

/** Answers like the desktop app, with pages that are only names. */
function fakeApp(evaluate: (js: string) => unknown) {
  const toService = new PassThrough();
  const toApp = new PassThrough();
  const calls: JsonObject[] = [];
  const tabs: JsonObject[] = [];
  let agent: unknown = null;
  let left = '';
  toApp.on('data', (chunk: Buffer) => {
    const lines = (left + chunk.toString()).split('\n');
    left = lines.pop() ?? '';
    for (const line of lines) {
      const call: unknown = JSON.parse(line);
      if (!isObject(call)) continue;
      calls.push(call);
      const answer = (value: unknown) =>
        toService.write(JSON.stringify({ id: call.id, value }) + '\n');
      if (call.op === 'state') answer({ tabs, shown: tabs.at(-1)?.id ?? 0, agent });
      else if (call.op === 'open') {
        if (call.fresh || agent === null) {
          agent = tabs.length + 1;
          tabs.push({ id: agent, pages: 0 });
        }
        const tab = tabs.find((entry) => entry.id === agent);
        if (tab && String(call.url).includes('nowhere')) tab.loading = false;
        else if (tab)
          Object.assign(tab, { url: call.url, title: call.url, pages: Number(tab.pages) + 1 });
        answer({});
      } else if (call.op === 'choose') {
        agent = call.tab;
        answer({});
      } else if (call.op === 'eval') {
        const value = evaluate(String(call.js));
        if (value === 'leaves') tabs[0].pages = Number(tabs[0].pages) + 1;
        else answer(JSON.stringify({ value }));
      } else answer({});
    }
  });
  return { host: hostChannel(toService, toApp), calls, close: () => toService.end() };
}
const context = {
  signal: new AbortController().signal,
  ask: () => Promise.resolve(true),
  step: () => {},
  clear: () => {},
};

test('an agent works in tabs of the web view inside the app', async () => {
  const app = fakeApp((js) =>
    js.includes('await (__maxelle.look())')
      ? { title: 'T', url: 'u', lines: ['hello'], screen: 1, screens: 1 }
      : null,
  );
  const [tool] = browserTools(new Browser(new WebView(app.host, 'darwin')));
  const act = async (...actions: object[]) => (await tool.run({ actions }, context)).text;
  assert.match(await act({ do: 'open', url: 'one.example' }), /hello/);
  assert.match(
    await act({ do: 'open', url: 'two.example', tab: true }),
    /Tabs: 1 https:\/\/one.example\/, 2 \(current\)/,
  );
  assert.match(await act({ do: 'tab', index: 1 }), /1 \(current\)/);
  assert.match(await act({ do: 'tab', index: 9 }), /no such tab/);
  assert.match(await act({ do: 'open', url: 'nowhere.example' }), /did not open/);
  await act({ do: 'key', key: 'ctrl+a' });
  const { key, modifiers } = app.calls.findLast((call) => call.op === 'key') ?? {};
  assert.deepEqual([key, isObject(modifiers) && modifiers.ctrl], ['a', true]);
});

test('a page that goes away under a script does not hold up the agent', async () => {
  let gone = false;
  const app = fakeApp(() => (gone ? 'after' : ((gone = true), 'leaves')));
  const view = new WebView(app.host, 'darwin');
  await app.host('open', { url: 'https://a.example' });
  const start = Date.now();
  assert.equal(await view.evaluate('1'), 'after');
  assert.ok(Date.now() - start < 3000);
});

test('Windows speaks the DevTools protocol, and a closing app fails what still waits', async () => {
  const app = fakeApp(() => null);
  const view = new WebView(app.host, 'win32');
  await view.click(3, 4);
  assert.deepEqual(
    app.calls.map(({ op, method }) => [op, method]),
    Array(3).fill(['cdp', 'Input.dispatchMouseEvent']),
  );
  const silent = hostChannel(new PassThrough().end(), new PassThrough());
  await assert.rejects(silent('state'), /closing/);
});
