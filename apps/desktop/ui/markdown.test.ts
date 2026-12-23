import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown, renderPlain } from './markdown.js';

const tags = (html: string) => new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]));

test('paragraphs, lists, bold and code render', () => {
  const html = renderMarkdown(
    'Zażółć **gęślą** jaźń with `a < b`\n\n\n\n- one\n  - deeper\n\n- two\n\n3. three\n4. four',
    'm',
  );
  assert.equal(
    html,
    '<p>Zażółć <strong>gęślą</strong> jaźń with <code>a &lt; b</code></p>' +
      '<ul><li>one</li><li class="md-sub">deeper</li><li>two</li></ul>' +
      '<ol start="3"><li>three</li><li>four</li></ol>',
  );
});

test('markup in model text stays text', () => {
  const html = renderMarkdown(
    '<img src=x onerror=alert(1)> **<script>x</script>**\n- <a href="javascript:x">a</a>\n```\n</code></pre><script>y</script>\n```',
    '"><script>',
  );
  assert.deepEqual(
    [...tags(html)].sort(),
    ['button', 'code', 'div', 'li', 'p', 'pre', 'strong', 'ul'].sort(),
  );
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
});

test('web links show where they lead, and nothing else becomes a link', () => {
  const html = renderMarkdown(
    '[click](javascript:alert) [user](https://a@b.test) **[docs](https://www.example.com/a_(b)?x=1&y=2)**',
    'm',
  );
  assert.ok(html.startsWith('<p>click (javascript:alert) user (https://a@b.test) <strong><a '));
  assert.ok(html.includes('href="https://www.example.com/a_(b)?x=1&amp;y=2"'));
  assert.ok(html.includes('>docs</a> <small class="md-host">example.com</small></strong>'));
});

test('a bare address ends before the punctuation around it', () => {
  const html = renderMarkdown('See "https://x.test/@Mira", or **T (https://y.test/p)**.', 'm', [
    'Mira',
  ]);
  assert.deepEqual(
    [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href),
    ['https://x.test/@Mira', 'https://y.test/p'],
  );
  assert.ok(html.endsWith('</a>)</strong>.</p>'));
  assert.ok(!html.includes('mention'));
  assert.ok(!renderMarkdown('https://x.test/"onclick="a', 'm').includes(' onclick'));
});

test('emphasis marks inside code are left alone and an open fence still closes', () => {
  const html = renderMarkdown('`**no** @Mira`\n```ts\nconst a = `**x**`;', 'm1', ['Mira']);
  assert.ok(html.startsWith('<p><code>**no** @Mira</code></p>'));
  assert.ok(html.includes('data-id="m1:0"'));
  assert.ok(html.endsWith('<pre tabindex="0"><code>const a = `**x**`;</code></pre></div>'));
});

test('plain messages collapse blank lines, stay literal and mark mentions', () => {
  assert.equal(
    renderPlain('One\n\n\n \n**two** <b>\n@Mira\n', ['Mira']),
    '<p>One</p><p>**two** &lt;b&gt;\n<span class="mention">@Mira</span></p>',
  );
});

test('tables become tables, and their cells stay text', () => {
  const html = renderMarkdown('| A | B |\n|---|:-:|\n| 1 | <b>x</b> |\n| 2 |\n\nAfter | that', 'x');
  assert.ok(html.includes('<th scope="col">A</th><th scope="col">B</th>'));
  assert.ok(html.includes('<td>1</td><td>&lt;b&gt;x&lt;/b&gt;</td>'));
  assert.ok(html.includes('<tr><td>2</td><td></td></tr></tbody></table></div><p>After | that</p>'));
  assert.ok(!renderMarkdown('one | two', 'x').includes('<table'));
});
