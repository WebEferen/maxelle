import { projectRooms, unreadCount, type Project, type Workspace } from '@maxelle/core';
import { icon, input, field, menu, type IconName } from '@maxelle/design-system';
import type {
  CodeSetup,
  ProjectBoard,
  ProjectPlace,
  RepoChoice,
} from '../../../../packages/code/github-types.js';
import { relativeTime } from '../relative-time.js';
import { action as btn, escapeText as e } from '../view-helpers.js';
import { guide, line } from './empty.js';
import { studioHead } from './shared.js';

export type CodeTab = 'issues' | 'pulls' | 'runs';
export interface CodeShown {
  /** The plan includes Code. */
  allowed: boolean;
  /** Missing until this computer was looked at. */
  setup: CodeSetup | undefined;
  /** The page that connects GitHub. */
  connect: boolean;
  project: Project | undefined;
  places: ReadonlyMap<string, ProjectPlace>;
  boards: ReadonlyMap<string, ProjectBoard>;
  tab: CodeTab;
  /** What is going on now, such as copying a repository. */
  working: string;
  problem: string;
  /** How many of its conversations have an agent at work. */
  busy: number;
  /** A phone may start work in the open project. */
  phone: boolean;
  /** Workflows of the open project, and what they ask. */
  flows: { asks: string; list: string };
  /** The page of one issue or pull request, when it is open. */
  item: string;
}

const main = (action: string, label: string, id = '') =>
  btn(action, label, { id, variant: 'primary', className: '' });
const quiet = (action: string, label: string, id = '') =>
  btn(action, label, { id, variant: 'ghost', className: '' });
const page = (key: string, body: string) =>
  `<section class="page studio-page code-page" data-key="page:code:${key}">${body}</section>`;
const ago = (at: string, now: Date) => {
  const text = relativeTime(at, now);
  return text === 'now' ? 'just now' : text;
};

const art = `<g fill="none" stroke="#6b6b6b" stroke-width="1.5" stroke-dasharray="2 6" stroke-linecap="round"><path d="M140 100h56"/><path d="M364 150h56"/></g>
  <rect x="14" y="70" width="122" height="60" rx="14" fill="#2d2d2d"/><circle cx="36" cy="92" r="6" fill="none" stroke="#dcdcdc" stroke-width="1.6"/>${line(52, 89, 62, '#d8d8d8')}${line(52, 104, 44, '#6e6e6e')}
  <rect x="200" y="28" width="160" height="206" rx="16" fill="url(#code-paper)" stroke="#5a5a5a"/>
  ${line(220, 50, 70, '#ededed')}${line(220, 78, 104)}${line(232, 94, 82)}
  <rect x="212" y="110" width="136" height="20" rx="6" fill="#fff" fill-opacity=".06"/>${line(232, 117, 66, '#7c7c7c')}
  <rect x="212" y="134" width="136" height="20" rx="6" fill="#fff" fill-opacity=".16"/>${line(232, 141, 92, '#f2f2f2')}${line(232, 168, 74)}${line(220, 184, 96)}${line(220, 200, 48)}
  <image href="./assets/maxelle-head.png" x="334" y="118" width="40" height="40"/>
  <g fill="none" stroke="#d8d8d8" stroke-width="1.8" stroke-linecap="round"><path d="M448 106v88"/><path d="M448 128c0 22 42 14 42 38v6"/></g><g fill="#1b1b1b" stroke="#ededed" stroke-width="1.8"><circle cx="448" cy="98" r="8"/><circle cx="448" cy="202" r="8"/><circle cx="490" cy="180" r="8"/></g>`;

function pitch(): string {
  return page(
    'plan',
    studioHead('Code') +
      guide({
        id: 'code',
        art,
        title: 'A place for your projects',
        text: 'Code is part of Premium and Ultimate. Working in a folder stays in every conversation, on every plan.',
        steps: [
          ['Bring a project', 'From a folder, from GitHub, or a new one.'],
          ['See what waits', 'Issues, pull requests and runs in one place.'],
          ['Talk about it', 'Each piece of work has its own conversation.'],
        ],
        after: `<div class="code-actions">${main('premium', 'See plans')}</div>`,
      }),
  );
}

const mark = (done: boolean, busy = false) =>
  `<span class="code-mark"${done ? ' data-done' : busy ? ' data-busy' : ''} aria-hidden="true">${done ? icon('check') : ''}</span>`;
const step = (
  done: boolean,
  title: string,
  state: string,
  hint: string,
  actions = '',
  busy = false,
) =>
  `<li>${mark(done, busy)}<div class="code-step"><strong>${title}</strong><span class="code-state">${e(state)}</span>${hint ? `<p>${hint}</p>` : ''}${actions ? `<div class="code-actions">${actions}</div>` : ''}</div></li>`;

function connectPage(setup: CodeSetup | undefined, others: boolean): string {
  const head = studioHead('Code');
  if (!setup)
    return page('connect', head + '<p class="empty" role="status">Looking at this computer…</p>');
  const { git, gh, login } = setup;
  const gitStep = step(
    git.found,
    'Git',
    git.found ? git.version || 'Found' : 'Missing',
    git.found ? '' : 'Keeps the history of a project. Install it, then check again.',
    git.found ? '' : btn('code-git-page', 'Get Git') + quiet('code-check', 'Check again'),
  );
  const ghStep = step(
    gh.found,
    'GitHub CLI',
    gh.found ? gh.version || 'Found' : setup.installing ? 'Installing…' : 'Missing',
    gh.found
      ? ''
      : setup.installing
        ? 'Homebrew is installing it. This can take a few minutes.'
        : setup.brew
          ? 'GitHub’s own program. It is installed with Homebrew: <code>brew install gh</code>'
          : 'GitHub’s own program, from cli.github.com. Install it, then check again.',
    gh.found
      ? ''
      : setup.installing
        ? quiet('code-cancel', 'Cancel')
        : (setup.brew
            ? main('code-install', 'Install')
            : main('code-page', 'Open cli.github.com')) + quiet('code-check', 'Check again'),
    setup.installing,
  );
  const signedIn = gh.account || setup.token;
  const signIn = login
    ? step(
        false,
        'GitHub account',
        'Waiting for you',
        'Enter this code on GitHub, in your browser.',
        `<output class="code-once" aria-label="Your code">${e(login.code)}</output>` +
          main('code-page', 'Open GitHub') +
          quiet('code-cancel', 'Cancel'),
        true,
      )
    : step(
        !!signedIn,
        'GitHub account',
        signedIn ? `Signed in as ${signedIn}${gh.account ? '' : ' with a token'}` : 'Not connected',
        gh.account && gh.plain
          ? 'GitHub CLI keeps this sign-in in a file that is not encrypted, because it found no password store.'
          : signedIn
            ? ''
            : gh.found
              ? 'GitHub opens in your browser. Maxelle never sees your password.'
              : 'Comes after GitHub CLI.',
        signedIn
          ? setup.token
            ? quiet('code-token-remove', 'Remove the token')
            : ''
          : gh.found
            ? main('code-login', 'Sign in to GitHub')
            : '',
      );
  const foot = signedIn
    ? main('project-all', 'Choose a project')
    : btn('code-token', 'Use a token instead') +
      quiet('code-later', others ? 'Back to projects' : 'Go on without GitHub');
  return page(
    'connect',
    `${head}<div class="code-setup"><h2>Let’s get Code ready</h2><p class="page-lead">Two small programs let Maxelle see your projects. What you already have is used as it is.</p><ol class="code-steps" aria-label="What Code needs">${gitStep}${ghStep}${signIn}</ol>${setup.problem ? `<p class="code-problem" role="alert">${e(setup.problem)}</p>` : ''}<div class="code-actions">${foot}</div></div>`,
  );
}

const added = (label: string, pictogram: IconName) =>
  menu({
    label,
    icon: icon(pictogram),
    className: 'doc-create',
    items: [
      {
        label: 'New project',
        description: 'A folder with its own history, only on this computer',
        icon: icon('plus'),
        action: 'project-new',
      },
      {
        label: 'From GitHub',
        description: 'One of your repositories, copied here',
        icon: icon('code'),
        action: 'project-pick',
      },
      {
        label: 'From a folder',
        description: 'A project you already have on this computer',
        icon: icon('folder'),
        action: 'project-folder',
      },
    ],
  });

const status = ({ working, problem }: CodeShown) =>
  working
    ? `<p class="code-working" role="status"><i aria-hidden="true"></i>${e(working)}…</p>`
    : problem
      ? `<p class="code-problem" role="alert">${e(problem)}</p>`
      : '';

const count = (number: number, more: boolean | undefined, one: string, many: string) =>
  `${number}${more ? '+' : ''} ${number === 1 && !more ? one : many}`;

function projectRow(state: Workspace, project: Project, shown: CodeShown): string {
  const place = shown.places.get(project.id);
  const board = shown.boards.get(project.id);
  const rooms = projectRooms(state, project);
  const unread = rooms.some((room) => !room.muted && unreadCount(room));
  const facts = [
    project.repo ?? 'Only on your computer',
    rooms.length ? count(rooms.length, false, 'conversation', 'conversations') : '',
    board?.at ? count(board.issues.length, board.more.issues, 'issue', 'issues') : '',
    shown.setup && !place?.there ? 'No folder here' : '',
  ].filter(Boolean);
  return `<li data-key="project:${e(project.id)}"><button type="button" class="code-row" data-action="project-open" data-id="${e(project.id)}"><span class="code-glyph" aria-hidden="true">${icon('code')}</span><span class="code-copy"><strong>${e(project.name)}</strong><small>${e(facts.join(' · '))}</small></span>${unread ? '<span class="code-unread"><span class="sr-only">Unread replies</span></span>' : ''}</button></li>`;
}

function listPage(state: Workspace, shown: CodeShown): string {
  const projects = [...(state.projects ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const connect =
    shown.setup && !shown.setup.using
      ? `<p class="code-note">GitHub is not connected on this computer. ${quiet('code-connect', 'Connect')}</p>`
      : '';
  return page(
    'list',
    studioHead('Code', added('Add a project', 'plus')) +
      '<p class="page-lead">Your projects, what waits in them on GitHub and the conversations about them.</p>' +
      connect +
      status(shown) +
      (projects.length
        ? `<ul class="code-list" aria-label="Projects">${projects.map((project) => projectRow(state, project, shown)).join('')}</ul>`
        : guide({
            id: 'code',
            art,
            title: 'Bring your first project',
            text: 'Choose Add a project: a new one, one from GitHub or a folder you have.',
          })),
  );
}

const labels = (names: readonly string[]) =>
  names
    .slice(0, 3)
    .map((name) => `<span class="code-label">${e(name)}</span>`)
    .join('');
const talk = (kind: 'issue' | 'pull', project: Project, number: number) =>
  btn('project-chat', '', {
    id: `${kind}:${project.id}.${number}`,
    className: 'icon-button',
    aria: `Talk about #${number}`,
    pictogram: 'chats',
  });
const row = (
  key: string,
  id: string,
  title: string,
  about: string,
  extra = '',
  action = 'project-item',
) =>
  `<li data-key="${e(key)}"><button type="button" class="code-row" data-action="${action}" data-id="${e(id)}"><span class="code-copy"><strong>${title}</strong><small>${about}</small></span></button>${extra}</li>`;
const runWords = {
  waiting: 'Waiting',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  other: 'Ended',
} as const;

function boardList(project: Project, board: ProjectBoard, tab: CodeTab, now: Date): string {
  if (tab === 'issues')
    return board.issues.length
      ? board.issues
          .map(({ number, title, author, labels: names, comments, updatedAt }) =>
            row(
              'issue:' + number,
              `issue:${project.id}.${number}`,
              `${e(title)} ${labels(names)}`,
              e(
                [
                  '#' + number,
                  author,
                  comments ? count(comments, false, 'comment', 'comments') : '',
                  ago(updatedAt, now),
                ]
                  .filter(Boolean)
                  .join(' · '),
              ),
              talk('issue', project, number),
            ),
          )
          .join('')
      : '';
  if (tab === 'pulls')
    return board.pulls
      .map(({ number, title, author, draft, branch, fork, updatedAt }) =>
        row(
          'pull:' + number,
          `pull:${project.id}.${number}`,
          `${e(title)} ${labels([...(draft ? ['Draft'] : []), ...(fork ? ['From a fork'] : [])])}`,
          e(['#' + number, author, branch, ago(updatedAt, now)].filter(Boolean).join(' · ')),
          talk('pull', project, number),
        ),
      )
      .join('');
  return board.runs
    .map(({ id, name, branch, state, updatedAt }) =>
      row(
        'run:' + id,
        `run:${project.id}.${id}`,
        `<span class="code-run" data-state="${state}" aria-hidden="true"></span>${e(name)}`,
        e([runWords[state], branch, ago(updatedAt, now)].filter(Boolean).join(' · ')),
        '',
        'project-github',
      ),
    )
    .join('');
}

function github(project: Project, shown: CodeShown, now: Date): string {
  if (!project.repo)
    return '<p class="code-note">This project is only on your computer. Once its folder has a GitHub address, issues and pull requests show here.</p>';
  if (shown.setup && !shown.setup.using)
    return `<p class="code-note">Connect GitHub on this computer to see issues and pull requests. ${quiet('code-connect', 'Connect')}</p>`;
  const board = shown.boards.get(project.id);
  if (!board) return '<p class="empty" role="status">Asking GitHub…</p>';
  const { issues, pulls, more } = board;
  const tabs = (
    [
      ['issues', 'Issues', issues.length, more.issues],
      ['pulls', 'Pull requests', pulls.length, more.pulls],
      ['runs', 'Runs', 0, false],
    ] as const
  )
    .map(
      ([id, label, number, plus]) =>
        `<button type="button" class="code-tab" data-action="project-tab" data-id="${id}" aria-pressed="${shown.tab === id}">${label}${number ? ` <span>${number}${plus ? '+' : ''}</span>` : ''}</button>`,
    )
    .join('');
  const empty = {
    issues: 'No open issues.',
    pulls: 'No open pull requests.',
    runs: 'Nothing has run yet.',
  }[shown.tab];
  const list = boardList(project, board, shown.tab, now);
  return (
    `<div class="code-bar"><div class="code-tabs" role="group" aria-label="From GitHub">${tabs}</div>${btn('project-refresh', '', { id: project.id, className: 'icon-button', aria: 'Refresh', pictogram: 'refresh' })}</div>` +
    (board.problem
      ? `<p class="code-problem" role="status">${e(board.problem)}${board.at ? ` Shown as of ${e(ago(board.at, now))}.` : ''}</p>`
      : '') +
    (list ? `<ul class="code-list">${list}</ul>` : board.at ? `<p class="empty">${empty}</p>` : '')
  );
}

function projectPage(state: Workspace, project: Project, shown: CodeShown, now: Date): string {
  const { id, name, repo, branch } = project;
  const place = shown.places.get(id);
  const rooms = projectRooms(state, project);
  const options = menu({
    label: '',
    icon: icon('more'),
    className: 'doc-menu',
    attrs: { 'aria-label': 'Options for ' + name },
    items: [
      ...(repo ? [{ label: 'Open on GitHub', action: 'project-github', id: 'repo:' + id }] : []),
      ...(repo
        ? [
            { label: 'Journal', action: 'project-journal', id },
            { label: 'Reply templates', action: 'project-templates', id },
            project.unsigned
              ? { label: 'Say when an agent helped', action: 'project-sign', id }
              : { label: 'Do not say when an agent helped', action: 'project-unsign', id },
          ]
        : []),
      shown.phone
        ? { label: 'Stop work from your phone', action: 'project-phone-off', id }
        : { label: 'Work from your phone', action: 'project-phone', id },
      { label: 'Rename', action: 'project-rename', id },
      { label: 'Choose another folder', action: 'project-folder', id },
      { label: 'Remove from Maxelle', action: 'project-remove', id },
    ],
  });
  const missing =
    shown.setup && !place?.there
      ? `<div class="code-note"><p>${place ? 'The folder of this project was moved or deleted.' : 'This project has no folder on this computer yet.'}</p><div class="code-actions">${repo ? btn('project-copy', 'Copy it from GitHub', { id }) : ''}${btn('project-folder', 'Choose its folder', { id })}</div></div>`
      : '';
  const talks = rooms
    .map(
      (room) =>
        `<li data-key="room:${e(room.id)}"><button type="button" class="code-row" data-action="room" data-id="${e(room.id)}"><span class="code-copy"><strong>${e(room.title)}</strong><small>${e(room.messages.length ? ago(room.messages.at(-1)!.createdAt, now) : 'Nothing written yet')}</small></span>${!room.muted && unreadCount(room) ? '<span class="code-unread"><span class="sr-only">Unread replies</span></span>' : ''}</button></li>`,
    )
    .join('');
  return page(
    'project:' + e(id),
    `<header class="studio-head code-head">${btn('project-all', '', { className: 'icon-button', aria: 'Back to projects', pictogram: 'left' })}<h1>${e(name)}</h1>${main('project-chat', 'New conversation', id)}${options}</header><p class="page-lead code-about">${e([repo, branch, place?.there ? place.path : ''].filter(Boolean).join(' · '))}</p>` +
      status(shown) +
      (shown.busy
        ? `<p class="code-note" role="status">${shown.busy === 1 ? 'An agent is' : 'Agents are'} working in ${count(shown.busy, false, 'conversation', 'conversations')}. ${btn('project-stop', shown.busy === 1 ? 'Stop' : 'Stop all', { id })}</p>`
        : '') +
      missing +
      shown.flows.asks +
      `<section aria-labelledby="code-talks"><h2 id="code-talks">Conversations</h2>${talks ? `<ul class="code-list">${talks}</ul>` : '<p class="empty">Start one, and name this project anywhere else with &amp;.</p>'}</section>` +
      `<section aria-labelledby="code-github"><h2 id="code-github">GitHub</h2>${github(project, shown, now)}</section>` +
      (repo ? shown.flows.list : ''),
  );
}

export function codeView(state: Workspace, shown: CodeShown, now = new Date()): string {
  if (!shown.allowed) return pitch();
  if (shown.connect) return connectPage(shown.setup, !!state.projects?.length);
  if (shown.project && shown.item) return page('item:' + e(shown.project.id), shown.item);
  return shown.project ? projectPage(state, shown.project, shown, now) : listPage(state, shown);
}

const send = (label: string) =>
  `<div class="actions"><button type="submit" class="jx-button jx-button--primary">${label}</button></div>`;

export const tokenDialog = (): string =>
  '<ol class="code-guide"><li>Open GitHub. The form there is filled in for you.</li><li>Under Repository access choose the repositories Maxelle may use, then Generate token.</li><li>Copy the token and paste it here.</li></ol>' +
  `<div class="code-actions">${btn('code-token-page', 'Open GitHub')}</div>` +
  '<form id="project-token" class="stack">' +
  field(
    'Token',
    input({
      name: 'token',
      type: 'password',
      attrs: { required: true, autocomplete: 'off', spellcheck: 'false', maxlength: 255 },
    }),
  ) +
  '<p class="small muted">Kept in the vault of this computer. It is not synced and no agent can read it.</p>' +
  send('Connect') +
  '</form>';

export const nameForm = (project?: Project): string =>
  `<form id="project-name" class="stack" data-id="${e(project?.id ?? '')}">${field(
    'Name',
    input({
      name: 'name',
      value: project?.name ?? '',
      attrs: { required: true, maxlength: 80, autocomplete: 'off', spellcheck: 'false' },
    }),
  )}${project ? '' : '<p class="small muted">Makes a folder in Maxelle, in your home folder, with its own history. Nothing goes to GitHub.</p>'}${send(project ? 'Rename' : 'Create')}</form>`;

export const folderForm = (id: string): string =>
  `<form id="project-path" class="stack" data-id="${e(id)}"><label class="field">The whole path of the folder<input name="path" required autocomplete="off" spellcheck="false" maxlength="1024"></label>${send('Attach')}</form>`;

export const phoneDialog = (id: string, receivers: readonly string[]): string =>
  `<p>You can give agents work in this project and start its workflows from your phone. They do it on this computer while Maxelle is open, and you send the changes from here.</p><p>${receivers.length ? `Parts of the code go to ${e(receivers.join(', '))} without asking each time.` : 'The code stays on this computer.'} Your phone also gets the titles of open issues and pull requests, encrypted like the rest.</p><div class="actions">${btn('close', 'Cancel')}${btn('project-phone-yes', 'Turn on', { id, className: 'primary' })}</div>`;

export const removeDialog = ({ id, name }: Project): string =>
  `<p>“${e(name)}” leaves Maxelle on all your devices. Its folder and GitHub stay as they are, and its conversations move to Conversations. Changes they made and you have not sent are deleted.</p><div class="actions">${btn('close', 'Cancel')}${btn('project-remove-yes', 'Remove', { id, className: 'primary' })}</div>`;

export function repoList(
  repos: readonly RepoChoice[] | undefined,
  projects: readonly Project[],
): string {
  if (!repos) return '<p class="empty" role="status">Asking GitHub for your repositories…</p>';
  const taken = new Set(projects.map(({ repo }) => repo?.toLowerCase()));
  const free = repos.filter(({ repo }) => !taken.has(repo.toLowerCase()));
  if (!free.length) return '<p class="empty">GitHub shows no other repositories.</p>';
  return `<p class="small muted">It is copied to the Maxelle folder in your home folder.</p><input type="search" class="log-search" id="repo-search" aria-label="Search repositories" placeholder="Search repositories" autocomplete="off" spellcheck="false"><ul class="code-list code-repos" aria-label="Repositories">${free
    .map(
      ({ repo, about, private: closed }) =>
        `<li data-repo="${e((repo + ' ' + about).toLowerCase())}"><button type="button" class="code-row" data-action="project-clone" data-id="${e(repo)}"><span class="code-copy"><strong>${e(repo)} ${closed ? labels(['Private']) : ''}</strong>${about ? `<small>${e(about)}</small>` : ''}</span></button></li>`,
    )
    .join('')}</ul>`;
}
