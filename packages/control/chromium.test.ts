import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Browser, browserTools } from './browser.js';
import { Chromium, findBrowser } from './chromium.js';
import type { ControlAsk } from './contracts.js';

const page = `<!doctype html><title>Shop</title><h1>Tea shop</h1>
<label>Search <input id=q></label><button onclick="out.textContent='Found '+q.value">Find</button><p id=out></p>
<select aria-label=Size onchange="picked.textContent='Size '+value"><option>Small<option>Large</select><p id=picked></p>
<button onclick="out.textContent='bought'">Buy now</button>
<input type=password aria-label=Secret>
<button onclick="setTimeout(()=>{out.textContent='late news'},80)">Later</button>
<button onclick="alert('hello')">Alert</button>
<a href=/two target=_blank>Second page</a>
<div id=host></div><script>host.attachShadow({mode:'open'}).innerHTML='<button>In shadow</button>';host.shadowRoot.querySelector('button').onclick=()=>out.textContent='shadow pressed'</script>
<iframe srcdoc="<button onclick=&quot;parent.out.textContent='frame pressed'&quot;>In frame</button>"></iframe>
<div style="height:4000px"></div><button>Far away</button>`;

test(
  'drives a real browser',
  { skip: !findBrowser() && 'No supported browser is installed.' },
  async (t) => {
    const server = createServer((request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(request.url === '/two' ? '<title>Two</title><h1>Second</h1>' : page);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const profile = await mkdtemp(join(tmpdir(), 'maxelle-browser-'));
    const browser = new Browser(new Chromium({ profile, headless: true }));
    t.after(async () => {
      await browser.close();
      server.close();
      server.closeAllConnections();
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    const asks: ControlAsk[] = [];
    let answer = false;
    const context = {
      signal: new AbortController().signal,
      ask: async (ask: ControlAsk) => (asks.push(ask), answer),
      step: () => {},
      clear: () => {},
    };
    const [tool] = browserTools(browser);
    const act = async (...actions: object[]) => (await tool.run({ actions }, context)).text;
    let seen = await act({ do: 'open', url });
    // A busy machine can need longer for the first start. The next action tries again.
    if (/took too long to start/.test(seen)) seen = await act({ do: 'open', url });
    const ref = (name: string) => {
      const found = new RegExp(`\\[(\\d+)\\] [a-z]+ "${name}"`).exec(seen);
      assert.ok(found, `${name} in:\n${seen}`);
      return Number(found[1]);
    };
    assert.match(seen, /# Tea shop/);
    assert.doesNotMatch(seen, /Far away/, 'content far below waits for a scroll');

    seen = await act(
      { do: 'type', ref: ref('Search'), text: 'green tea' },
      { do: 'click', ref: ref('Find') },
      { do: 'select', ref: ref('Size'), option: 'large' },
    );
    assert.match(seen, /Found green tea/);
    assert.match(seen, /Size Large/);
    assert.equal(asks.length, 0);

    seen = await act({ do: 'click', ref: ref('Buy now') });
    assert.match(seen, /said no/);
    assert.doesNotMatch(seen, /bought/);
    assert.match(asks[0].text, /Buy now.*127\.0\.0\.1/);
    answer = true;
    assert.match(await act({ do: 'click', ref: ref('Buy now') }), /bought/);

    assert.match(await act({ do: 'type', ref: ref('Secret'), text: 'x' }), /Only the person/);
    assert.match(await act({ do: 'click', ref: ref('Later') }), /late news/);
    assert.match(await act({ do: 'click', ref: ref('Alert') }), /alert: "hello"/);
    assert.match(await act({ do: 'click', ref: ref('In shadow') }), /shadow pressed/);
    assert.match(await act({ do: 'click', ref: ref('In frame') }), /frame pressed/);
    assert.match(await act({ do: 'scroll', screens: 9 }), /Far away/);
    assert.match(await act({ do: 'click', ref: 9999 }), /no longer on the page/);

    const second = await act({ do: 'click', ref: ref('Second page') });
    assert.match(second, /Tabs: .*2 \(current\)/);
    assert.match(second, /# Second/);
    assert.match(await act({ do: 'tab', index: 1 }), /# Tea shop|Shop/);
    assert.ok((await browser.screenshot()).length > 1000);
  },
);

test(
  'a browser that refuses the first connection is tried again',
  { skip: process.platform === 'win32' && 'The stand-in browser is a script.' },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'maxelle-slow-browser-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const executable = join(folder, 'browser.cjs');
    // Refuses twice, then leaves, so only a second attempt can end with "closed before".
    await writeFile(
      executable,
      `#!${process.execPath}
const profile = process.argv.find((a) => a.startsWith('--user-data-dir=')).split('=')[1];
let attempts = 0;
const server = require('node:http').createServer();
server.on('upgrade', (_, socket) => {
  socket.destroy();
  if (++attempts === 2) process.exit();
});
server.listen(0, '127.0.0.1', () =>
  require('node:fs').writeFileSync(profile + '/DevToolsActivePort', server.address().port + '\\n/x'),
);
`,
      { mode: 0o700 },
    );
    const browser = new Browser(new Chromium({ profile: join(folder, 'profile'), executable }));
    t.after(() => browser.close());
    const [tool] = browserTools(browser);
    await assert.rejects(
      tool.run(
        { actions: [{ do: 'open', url: 'http://127.0.0.1:9/' }] },
        {
          signal: new AbortController().signal,
          ask: () => Promise.resolve(false),
          step: () => {},
          clear: () => {},
        },
      ),
      /closed before it was ready/,
    );
  },
);
