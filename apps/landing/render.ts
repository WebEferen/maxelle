import { operator, pages, type Page } from './pages.ts';
import { questions } from './questions.ts';
import { site, type Release } from './releases.ts';
import { sourceButton, sourceFooter, sourceSection } from './source.ts';
import { threadBox, threadEnds, threadPath } from './thread.ts';

export const mediaFiles = [
  'background.mp4',
  'background-poster.jpg',
  'trailer.mp4',
  'trailer-poster.jpg',
  'trailer.vtt',
] as const;

// Node runs this file unbuilt, so it cannot import escapeText from the design system.
const e = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const poster = (media: ReadonlySet<string>, name: string) =>
  media.has(name) ? ` poster="./media/${name}"` : '';

// Without a video file the poster still shows as a still image; with neither, CSS draws the scene.
function background(media: ReadonlySet<string>): string {
  if (media.has('background.mp4'))
    return (
      `<video class="film-video" id="film-video" muted loop playsinline preload="metadata" aria-hidden="true" tabindex="-1"${poster(media, 'background-poster.jpg')}>` +
      '<source src="./media/background.mp4" type="video/mp4"></video>'
    );
  if (media.has('background-poster.jpg'))
    return '<img class="film-video" src="./media/background-poster.jpg" alt="">';
  return '<div class="film-still" aria-hidden="true"><img src="./assets/mira.svg" alt=""></div>';
}

function controls(media: ReadonlySet<string>): string {
  const trailer = media.has('trailer.mp4')
    ? '<button class="jx-button jx-button--primary pill" type="button" id="trailer-open" aria-haspopup="dialog" hidden>Watch the film</button>'
    : '';
  const pause = media.has('background.mp4')
    ? '<button class="jx-button jx-button--secondary pill" type="button" id="film-toggle" hidden>Play background</button>'
    : '';
  return trailer + pause;
}

function dialog(media: ReadonlySet<string>): string {
  if (!media.has('trailer.mp4')) return '';
  return (
    '<dialog class="trailer" id="trailer" aria-label="Maxelle trailer">' +
    '<form method="dialog"><button class="jx-button jx-button--secondary pill" type="submit">Close</button></form>' +
    `<video id="trailer-video" controls playsinline preload="none"${poster(media, 'trailer-poster.jpg')}>` +
    '<source src="./media/trailer.mp4" type="video/mp4">' +
    (media.has('trailer.vtt')
      ? '<track kind="captions" src="./media/trailer.vtt" srclang="en" label="English">'
      : '') +
    '</video><p class="trailer-note">Staged scenes. App screens show sample data.</p></dialog>'
  );
}

export interface Service {
  id: string;
  name: string;
  category: string;
  logo?: string;
}
/** Shown by name. The rest is only counted. */
const known = [
  'gmail',
  'notion',
  'linear',
  'google-calendar',
  'github',
  'higgsfield',
  'jira',
  'google-drive',
  'suno',
  'todoist',
  'dropbox',
  'canva',
  'airtable',
  'vercel',
  'clickup',
  'calendly',
  'zapier',
  'miro',
  'gitlab',
  'paypal',
  'sentry',
  'webflow',
  'intercom',
];
function integrations(services: readonly Service[]): string {
  // The apps of a Mac are in the catalogue only there, and the page is built anywhere.
  const everywhere = services.filter(({ category }) => category !== 'mac').length;
  const items = known.map((id) => {
    const service = services.find((entry) => entry.id === id);
    if (!service) throw new Error('Unknown service on the page: ' + id);
    const logo = service.logo
      ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${e(service.logo)}"/></svg>`
      : '';
    return `<li>${logo}${e(service.name.replace(/ MCP$/, ''))}</li>`;
  });
  return `<p>${everywhere} are ready to add, and on a Mac also Calendar, Mail, Notes, Reminders and Contacts. Need another one? Name it in a conversation and Maxelle looks for it in the public MCP directory, where there are hundreds more.</p><ul class="services">${items.join('')}</ul>`;
}

const systems = [
  {
    id: 'mac',
    name: 'macOS',
    about: 'Apple silicon, macOS 13.5 or newer',
    file: 'macOS-arm64.dmg',
  },
  { id: 'windows', name: 'Windows', about: '64-bit, Windows 10 or newer', file: 'Windows-x64.exe' },
  { id: 'linux', name: 'Linux', about: '64-bit, Debian and Ubuntu', file: 'Linux-x64.deb' },
] as const;

const day = (date: string) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });

/** Links appear only for files that visitors can really download. */
export function renderDownload(release: Release | undefined): string {
  const cards = systems
    .map(({ id, name, about, file }) => {
      const size = release?.files['Maxelle-' + file];
      const action = size
        ? `<a class="jx-button jx-button--primary pill" href="/download/${id}">Download</a><small>${Math.round(size / 1e6)} MB</small>`
        : '<span class="soon">Coming soon</span>';
      return `<li data-system="${id}"><h3>${name}</h3><p>${about}</p>${action}</li>`;
    })
    .join('');
  const lead = release
    ? `Version ${release.version}, ${day(release.date)}. New versions arrive on Mondays and install themselves when you say so.`
    : 'The first public version is being prepared for Mac, Windows and Linux.';
  return `<p>${lead}</p><ul class="systems">${cards}</ul>`;
}

const answers = () =>
  questions
    .map(
      ({ ask, answer }, index) =>
        `<details name="question"${index ? '' : ' open'}><summary>${e(ask)}</summary><p>${e(answer)}</p></details>`,
    )
    .join('');

function structuredData(release: Release | undefined, media: ReadonlySet<string>): string {
  const id = (name: string) => site + '#' + name;
  const graph: object[] = [
    {
      '@type': 'Organization',
      '@id': id('maker'),
      name: 'Maxelle',
      url: site,
      logo: site + 'icon-512.png',
    },
    {
      '@type': 'WebSite',
      '@id': id('site'),
      name: 'Maxelle',
      url: site,
      inLanguage: 'en',
      publisher: { '@id': id('maker') },
    },
    {
      '@type': 'SoftwareApplication',
      '@id': id('app'),
      name: 'Maxelle',
      url: site,
      image: site + 'og.png',
      description:
        'A private AI assistant for the desktop that learns your routines and prepares what you need before you ask.',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'macOS 13.5 or newer, Windows 10 or newer, Linux',
      publisher: { '@id': id('maker') },
      ...(release
        ? {
            softwareVersion: release.version,
            dateModified: release.date,
            downloadUrl: site + '#download',
            releaseNotes: site + 'changelog',
          }
        : {}),
    },
    {
      '@type': 'FAQPage',
      '@id': id('questions'),
      mainEntity: questions.map(({ ask, answer }) => ({
        '@type': 'Question',
        name: ask,
        acceptedAnswer: { '@type': 'Answer', text: answer },
      })),
    },
  ];
  if (media.has('trailer.mp4'))
    graph.push({
      '@type': 'VideoObject',
      name: 'Maxelle: ready before you ask',
      description: 'A short film about an assistant that has things ready in time. Staged scenes.',
      thumbnailUrl: site + 'media/trailer-poster.jpg',
      contentUrl: site + 'media/trailer.mp4',
      uploadDate: '2026-12-23T06:00:00Z',
      duration: 'PT51S',
    });
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
  return `<script type="application/ld+json">${json.replaceAll('<', '\\u003c')}</script>`;
}

const footer = (released: boolean) => {
  const links = (title: string, items: readonly (readonly [string, string])[], more = '') =>
    `<nav aria-label="${title}"><strong>${title}</strong>${items.map(([href, name]) => `<a href="${href}">${name}</a>`).join('')}${more}</nav>`;
  return (
    '<footer class="foot wrap"><p class="foot-brand">Maxelle<small>Ready before you ask.</small></p>' +
    links('Maxelle', [
      ['/#decides', 'How it decides'],
      ['/#learns', 'How it learns'],
      ['/#download', 'Get Maxelle'],
      ...(released ? [['/changelog', 'Changelog'] as const] : []),
    ]) +
    links(
      'Help',
      [
        ['/#questions', 'Questions'],
        ...pages(operator)
          .filter(({ path }) => path === 'contact')
          .map(({ path, name }) => ['/' + path, name] as const),
        ['https://x.com/maxelle_ai', 'X'],
      ],
      sourceFooter,
    ) +
    links('Your data', [
      ['/#privacy', 'What stays on your device'],
      ...pages(operator)
        .filter(({ path }) => path !== 'contact')
        .map(({ path, name }) => ['/' + path, name] as const),
    ]) +
    `<p class="foot-note">© 2026 ${e(operator.name)} No cookies, no forms.</p></footer>`
  );
};

/** Release notes are headings, bullets and links. Anything else stays plain text. */
function notesHtml(notes: string): string {
  return notes
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.trim().split('\n');
      const link = (text: string) =>
        e(text).replace(/\[([^\]]+)\]\((https:\/\/github\.com\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
      if (/^### /.test(block.trim())) return `<h3>${e(block.trim().slice(4))}</h3>`;
      if (lines.every((line) => /^[-*] /.test(line)))
        return `<ul>${lines.map((line) => `<li>${link(line.slice(2))}</li>`).join('')}</ul>`;
      return block.trim() ? `<p>${link(block.trim())}</p>` : '';
    })
    .join('');
}

const plainPage = (
  title: string,
  description: string,
  path: string,
  body: string,
  released = false,
) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    ${path ? `<meta name="description" content="${description}" /><link rel="canonical" href="${site}${path}" /><meta property="og:title" content="${title}" /><meta property="og:description" content="${description}" /><meta property="og:url" content="${site}${path}" /><meta property="og:image" content="${site}og.png" /><meta name="twitter:card" content="summary_large_image" />` : '<meta name="robots" content="noindex" />'}
    <meta name="color-scheme" content="dark" />
    <meta name="theme-color" content="#111111" />
    <link rel="icon" href="/favicon.ico" sizes="any" />
    <link rel="stylesheet" href="/assets/fonts/fonts.css" />
    <link rel="stylesheet" href="/controls.css" />
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <header class="bar">
      <a class="bar-brand" href="/"><img src="/assets/maxelle-icon.png" alt="" width="30" height="30" />Maxelle</a>
      <div class="bar-end">${sourceButton}<a class="jx-button jx-button--primary pill" href="/#download">Get Maxelle</a></div>
    </header>
    <main class="plain wrap">${body}</main>
    ${footer(released)}
  </body>
</html>
`;

/** Vercel serves these two, so they exist only on the site itself. */
export const visits = ['insights', 'speed-insights']
  .map((name) => `<script defer src="/_vercel/${name}/script.js"></script>`)
  .join('');

export const renderChangelog = (releases: readonly Release[]): string =>
  plainPage(
    'Changelog: what is new in Maxelle',
    'Every version of Maxelle and what changed in it.',
    'changelog',
    '<h1>What is new</h1>' +
      releases
        .map(
          ({ version, date, notes }) =>
            `<article id="v${version}"><header><h2>${version}</h2><time datetime="${date}">${day(date)}</time></header>${notesHtml(notes)}</article>`,
        )
        .join(''),
    true,
  );

const linked = (text: string) =>
  e(text).replace(/\[([^\]]+)\]\(((?:https|mailto):[^\s)]+)\)/g, '<a href="$2">$1</a>');

export const renderPage = (page: Page, released: boolean): string =>
  plainPage(
    page.title,
    page.description,
    page.path,
    `<h1>${e(page.heading)}</h1><p class="plain-lead">${e(page.lead)}</p>` +
      page.sections
        .map(
          ([heading, ...paragraphs]) =>
            `<section><h2>${e(heading)}</h2><div>${paragraphs.map((text) => `<p>${linked(text)}</p>`).join('')}</div></section>`,
        )
        .join(''),
    released,
  );

export const renderMissing = (): string =>
  plainPage(
    'Page not found: Maxelle',
    '',
    '',
    '<h1>Nothing here.</h1><p>This page does not exist, or has moved.</p><p><a class="jx-button jx-button--primary pill" href="/">Back to Maxelle</a></p>',
  );

/** Where Stripe sends people back to. The same page whether they paid or not. */
export const renderBilling = (): string =>
  plainPage(
    'Back to Maxelle',
    '',
    '',
    '<h1>Go back to Maxelle.</h1><p>You can close this page. If you paid or changed your plan, the app shows it in a moment.</p>',
  );

/** The small files search engines and assistants look for. */
export function siteFiles(released: boolean, today: string): Record<string, string> {
  const paths = [
    '',
    ...(released ? ['changelog'] : []),
    ...pages(operator).map(({ path }) => path),
  ];
  return {
    'robots.txt': `User-agent: *\nAllow: /\n\nSitemap: ${site}sitemap.xml\n`,
    'sitemap.xml':
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      paths
        .map((page) => `  <url><loc>${site}${page}</loc><lastmod>${today}</lastmod></url>\n`)
        .join('') +
      '</urlset>\n',
    'llms.txt':
      '# Maxelle\n\n> A private AI assistant for Mac, Windows and Linux that learns your routines on your computer and prepares what you need before you ask.\n\n' +
      questions.map(({ ask, answer }) => `## ${ask}\n\n${answer}\n`).join('\n') +
      '\n## Links\n\n' +
      [
        ['Agents working as a team', `${site}#team`],
        ['Your computer and the cloud computer', `${site}#computers`],
        ['Download', `${site}#download`],
        ...(released ? [['What is new', `${site}changelog`]] : []),
        ...pages(operator).map(({ path, title }) => [
          title.replace(': Maxelle', ''),
          `${site}${path}`,
        ]),
        ['Source code', 'https://github.com/WebEferen/maxelle'],
      ]
        .map(([name, url]) => `- [${name}](${url})\n`)
        .join(''),
    'site.webmanifest': JSON.stringify({
      name: 'Maxelle',
      short_name: 'Maxelle',
      start_url: '/',
      display: 'browser',
      background_color: '#111111',
      theme_color: '#111111',
      icons: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    }),
  };
}

export function renderLanding(
  template: string,
  media: ReadonlySet<string>,
  services: readonly Service[],
  release?: Release,
): string {
  const slots: Record<string, string | (() => string)> = {
    'film-background': background(media),
    'film-controls': controls(media),
    'trailer-dialog': dialog(media),
    integrations: () => integrations(services),
    questions: answers(),
    download: renderDownload(release),
    footer: footer(!!release),
    'structured-data': structuredData(release, media),
    'source-button': sourceButton,
    source: sourceSection,
    thread: `<svg class="thread-line" viewBox="0 0 ${threadBox.width} ${threadBox.height}" aria-hidden="true"><path d="${threadPath()}"/><circle r="13" cx="${threadEnds.end}" cy="${threadEnds.y}"/></svg>`,
  };
  return template.replace(/<!-- slot:([a-z-]+) -->/g, (_, name: string) => {
    const html = slots[name];
    if (html === undefined) throw new Error('Unknown slot: ' + name);
    return typeof html === 'string' ? html : html();
  });
}
