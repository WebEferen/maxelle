import { agentFace, escapeText as e } from '../view-helpers.js';

export const line = (x: number, y: number, width: number, shade = '#5c5c5c') =>
  `<rect x="${x}" y="${y}" width="${width}" height="6" rx="3" fill="${shade}"/>`;
const head = (agent: string, x: number, y: number, size: number) =>
  `<image href="${e(agentFace(agent))}" x="${x}" y="${y}" width="${size}" height="${size}"/>`;
const dots = (path: string) =>
  `<path d="${path}" fill="none" stroke="#6b6b6b" stroke-width="1.5" stroke-dasharray="2 6" stroke-linecap="round"/>`;
const tick = (x: number, y: number, ink: string) =>
  `<path d="M${x} ${y}l4 4 7-8" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
const you = (x: number, y: number) =>
  `<rect x="${x}" y="${y}" width="38" height="20" rx="10" fill="#f0f0f0"/><text x="${x + 19}" y="${y + 14}" fill="#151515" font-size="11" font-weight="700" text-anchor="middle">You</text>`;
const bubble = (x: number, y: number) =>
  `<rect x="${x}" y="${y}" width="126" height="48" rx="18" fill="#2d2d2d"/>${line(x + 18, y + 16, 88, '#a6a6a6')}${line(x + 18, y + 28, 58, '#6e6e6e')}`;

/** An empty page: a drawing of what will be here, and how it gets there. */
export function guide({
  id,
  art,
  title,
  text = '',
  steps = [],
  after = '',
  small = false,
  heading = small ? 'h3' : 'h2',
}: {
  /** Drawings can share a page, so each has its own gradient, `url(#id-paper)`. */
  id: string;
  art: string;
  title: string;
  text?: string;
  steps?: readonly (readonly [string, string])[];
  after?: string;
  small?: boolean;
  heading?: 'h2' | 'h3';
}): string {
  return `<div class="guide${small ? ' is-small' : ''}" data-key="guide:${id}"><svg viewBox="0 0 560 ${small ? 190 : 270}" aria-hidden="true"><defs><linearGradient id="${id}-paper" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#343434"/><stop offset="1" stop-color="#222"/></linearGradient></defs>${art}</svg><${heading}>${e(title)}</${heading}>${text ? `<p>${e(text)}</p>` : ''}${
    steps.length
      ? `<ol>${steps.map(([name, about]) => `<li><strong>${e(name)}</strong><span>${e(about)}</span></li>`).join('')}</ol>`
      : ''
  }${after}</div>`;
}

const taskRow = (y: number, width: number, done: boolean) =>
  done
    ? `<circle cx="218" cy="${y}" r="9" fill="#e9e9e9"/>${tick(212.5, y, '#1b1b1b')}${line(238, y - 3, width, '#4a4a4a')}`
    : `<circle cx="218" cy="${y}" r="8.5" fill="none" stroke="#8a8a8a" stroke-width="1.5"/>${line(238, y - 3, width, '#d8d8d8')}`;

export const emptyTasks = guide({
  id: 'tasks',
  title: 'Your list is clear',
  steps: [
    ['Write it down', 'Type a task above and press Enter.'],
    ['Take it from a chat', 'Turn a message into your next step.'],
    ['Give it a day', 'It shows up in your calendar too.'],
  ],
  art: `${dots('M136 100h50')}${dots('M376 150h50')}${bubble(8, 76)}
  <rect x="190" y="26" width="184" height="214" rx="16" fill="url(#tasks-paper)" stroke="#5a5a5a"/>
  ${line(210, 48, 70, '#ededed')}${taskRow(84, 96, true)}
  <rect x="200" y="104" width="164" height="40" rx="10" fill="#fff" fill-opacity=".13"/>${taskRow(124, 108, false)}${taskRow(166, 84, false)}${taskRow(204, 100, false)}
  ${head('maxelle', 348, 102, 44)}
  <rect x="430" y="104" width="98" height="92" rx="14" fill="#262626" stroke="#4a4a4a"/><path d="M430 128h98" stroke="#4a4a4a"/><path d="M454 98v12M504 98v12" stroke="#8a8a8a" stroke-width="3" stroke-linecap="round"/>
  <g fill="#4a4a4a">${[0, 1, 2, 3].map((x) => [0, 1, 2].map((y) => `<circle cx="${448 + x * 20.5}" cy="${144 + y * 17}" r="3.5"/>`).join('')).join('')}</g><circle cx="489" cy="161" r="9" fill="#f0f0f0"/>`,
});

export const emptyConversations = (after: string): string =>
  guide({
    id: 'talk',
    title: 'Nothing here yet',
    steps: [
      ['Say what you need', 'Write it on Home, or dictate it.'],
      ['Pick who helps', 'One agent, or a few in one conversation.'],
      ['Come back any time', 'Search, pin and group what you talked about.'],
    ],
    after,
    art: `${dots('M136 134h36')}${dots('M390 134h48')}${bubble(6, 110)}${you(50, 168)}
  <rect x="176" y="24" width="210" height="220" rx="18" fill="url(#talk-paper)" stroke="#5a5a5a"/>
  <rect x="262" y="46" width="106" height="36" rx="14" fill="#f0f0f0"/>${line(276, 57, 78, '#6a6a6a')}${line(276, 67, 46, '#a0a0a0')}
  <rect x="194" y="96" width="128" height="50" rx="14" fill="#fff" fill-opacity=".12"/>${line(208, 109, 96, '#dcdcdc')}${line(208, 121, 72, '#8d8d8d')}${line(208, 131, 40, '#8d8d8d')}
  <rect x="194" y="158" width="92" height="30" rx="14" fill="#fff" fill-opacity=".08"/>${line(208, 170, 58, '#a6a6a6')}
  <rect x="194" y="206" width="174" height="24" rx="12" fill="#191919" stroke="#454545"/>${line(208, 215, 52, '#5c5c5c')}<circle cx="356" cy="218" r="7" fill="#f0f0f0"/>
  ${head('mira', 442, 58, 62)}${head('maxelle', 474, 118, 70)}`,
  });

export const emptyDay = (after: string): string =>
  guide({
    id: 'day',
    title: 'No plans for this day',
    after,
    small: true,
    art: `<rect x="120" y="14" width="320" height="162" rx="16" fill="url(#day-paper)" stroke="#5a5a5a"/>
  <g stroke="#fff" stroke-opacity=".09"><path d="M176 48h248M176 95h248M176 142h248"/></g>
  <g fill="#8d8d8d" font-size="11" font-weight="600" text-anchor="middle"><text x="148" y="52">9:00</text><text x="148" y="99">12:00</text><text x="148" y="146">15:00</text></g>
  <rect x="186" y="54" width="150" height="34" rx="9" fill="#fff" fill-opacity=".13"/><rect x="186" y="54" width="3" height="34" rx="1.5" fill="#f0f0f0"/>${line(200, 62, 92, '#e4e4e4')}${line(200, 74, 54, '#8d8d8d')}
  <rect x="186.5" y="101.5" width="226" height="34" rx="9" fill="none" stroke="#7a7a7a" stroke-dasharray="4 5"/><path d="M299.500 112v13M293 118.500h13" stroke="#d0d0d0" stroke-width="1.8" stroke-linecap="round"/>
  ${head('maxelle', 412, 28, 54)}`,
  });

export const emptyActivity = (text: string, after: string): string =>
  guide({
    id: 'calm',
    title: 'Nothing needs you right now',
    text,
    after,
    small: true,
    art: `${dots('M110 95h72')}${dots('M378 95h70')}
  <g fill="#2a2a2a" stroke="#4a4a4a"><rect x="62" y="24" width="44" height="44" rx="13"/><rect x="40" y="76" width="44" height="44" rx="13"/><rect x="62" y="128" width="44" height="44" rx="13"/></g>
  <g fill="none" stroke="#c4c4c4" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="75" y="38" width="18" height="17" rx="4"/><path d="M75 44h18"/><path d="M55 98l5 5 9-11"/><path d="M75 143h18v12H83l-5 4v-4h-3z"/></g>
  <rect x="198" y="30" width="172" height="122" rx="15" fill="#1c1c1c" stroke="#3a3a3a"/><rect x="188" y="42" width="184" height="126" rx="15" fill="url(#calm-paper)" stroke="#5a5a5a"/>
  ${head('maxelle', 200, 54, 38)}${line(248, 64, 84, '#ededed')}${line(248, 77, 56, '#7a7a7a')}${line(206, 104, 146)}${line(206, 117, 118)}
  <rect x="206" y="136" width="58" height="20" rx="10" fill="#f0f0f0"/><rect x="272" y="136" width="50" height="20" rx="10" fill="#fff" fill-opacity=".12"/>
  <circle cx="478" cy="95" r="25" fill="#262626" stroke="#4a4a4a"/>${tick(472.5, 95, '#f0f0f0')}${you(459, 128)}`,
  });

export const emptyMemory = guide({
  id: 'memory',
  title: 'Nothing remembered yet',
  steps: [
    ['It comes from talking', 'Agents write down what a conversation taught them.'],
    ['You choose who knows', 'Every agent, one agent, a group or a conversation.'],
    ['You have the last word', 'Add, change or delete any note.'],
  ],
  art: `${dots('M136 100h54')}${dots('M372 104C410 104 408 72 440 72')}${dots('M372 150C410 150 408 188 440 188')}${bubble(8, 76)}
  <g transform="rotate(-6 280 135)"><rect x="206" y="46" width="150" height="170" rx="14" fill="#1c1c1c" stroke="#3a3a3a"/></g><g transform="rotate(4 280 135)"><rect x="204" y="44" width="152" height="172" rx="14" fill="#202020" stroke="#444"/></g>
  <rect x="198" y="48" width="166" height="172" rx="14" fill="url(#memory-paper)" stroke="#5a5a5a"/>
  ${line(218, 70, 64, '#ededed')}<rect x="210" y="92" width="142" height="40" rx="8" fill="#fff" fill-opacity=".13"/>${line(220, 102, 118, '#f2f2f2')}${line(220, 116, 76, '#f2f2f2')}${line(218, 150, 116)}${line(218, 164, 92)}${line(218, 186, 104)}${line(218, 200, 58)}
  ${head('maxelle', 444, 34, 74)}${head('mira', 448, 152, 70)}`,
});

export const emptyWebhooks = guide({
  id: 'hooks',
  title: 'No webhooks yet',
  text: 'Add one to let other services tell your agents what changed.',
  small: true,
  art: `${dots('M146 95h76')}${dots('M338 95h72')}
  <rect x="38" y="40" width="104" height="110" rx="15" fill="#1c1c1c" stroke="#3a3a3a"/><rect x="28" y="48" width="104" height="110" rx="15" fill="#262626" stroke="#4a4a4a"/>${line(46, 68, 42, '#d8d8d8')}${line(46, 88, 66)}${line(46, 101, 52)}<rect x="46" y="124" width="40" height="16" rx="8" fill="#fff" fill-opacity=".14"/>
  <circle cx="280" cy="95" r="56" fill="#fff" fill-opacity=".04"/><circle cx="280" cy="95" r="38" fill="url(#hooks-paper)" stroke="#5a5a5a"/><path d="M286 73l-17 25h12l-7 20 18-26h-12z" fill="#f0f0f0"/>
  ${head('maxelle', 416, 48, 94)}`,
});

export const emptyLog = guide({
  id: 'log',
  title: 'Nothing here yet',
  text: 'When an agent makes a file, uses a tool or changes something, it shows up here.',
  small: true,
  heading: 'h2',
  art: `${dots('M132 95h50')}${head('maxelle', 36, 48, 92)}
  <rect x="196" y="16" width="206" height="158" rx="16" fill="url(#log-paper)" stroke="#5a5a5a"/><path d="M226 46v98" stroke="#5a5a5a" stroke-width="1.5"/>
  ${[46, 95, 144].map((y, at) => `<circle cx="226" cy="${y}" r="11" fill="${at ? '#3a3a3a' : '#f0f0f0'}"/>${tick(220.5, y, at ? '#c4c4c4' : '#1b1b1b')}${line(250, y - 9, [112, 86, 100][at]!, at ? '#8d8d8d' : '#ededed')}${line(250, y + 4, [70, 104, 58][at]!)}`).join('')}
  ${dots('M414 95h40')}${you(464, 85)}`,
});
