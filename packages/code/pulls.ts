import type { JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import type {
  CheckState,
  MergeWay,
  ProjectPullView,
  PullFile,
  PullReading,
  PullRemark,
  PullVerdict,
} from './github-types.js';
import { count, list, login, object, runState, text, type createGitHub } from './github.js';
import { decodeReply, decodeReview, maxDiff, replyRules, reviewRules } from './review.js';
import { keyShapes } from './sessions.js';

const maxPatches = 2 * 1024 * 1024;
const ways: MergeWay[] = ['squash', 'merge', 'rebase'];
const kinds: Record<string, PullFile['kind']> = {
  added: 'added',
  copied: 'added',
  removed: 'deleted',
  renamed: 'renamed',
};
const verdicts: Record<string, PullVerdict> = {
  APPROVED: 'approve',
  CHANGES_REQUESTED: 'changes',
  COMMENTED: 'comment',
};
const events = { comment: 'COMMENT', approve: 'APPROVE', changes: 'REQUEST_CHANGES' } as const;
const statusState: Record<string, CheckState> = {
  success: 'passed',
  failure: 'failed',
  error: 'failed',
  pending: 'running',
};

const moved = () =>
  new ApiError(409, 'This pull request changed while you were looking at it. Nothing was done.');
const closed = () => new ApiError(409, 'It was already merged or closed.');

/** Everything that changes something on GitHub for a project. Each step follows a click. */
export function createPulls({
  github,
  ask,
  made,
}: {
  github: ReturnType<typeof createGitHub>;
  ask(input: JsonObject): Promise<{ text: string }>;
  /** The conversation that made a pull request. */
  made(repo: string, number: number): string;
}) {
  const pullAt = async (repo: string, number: number) => {
    const found = object(await github.read(`/repos/${repo}/pulls/${number}`));
    const head = object(found.head);
    const base = object(found.base);
    const commits = { head: text(head.sha, 64), base: text(base.sha, 64) };
    if (!Object.values(commits).every((commit) => /^[0-9a-f]{40,64}$/.test(commit)))
      throw new ApiError(502, 'GitHub did not answer. Try again in a moment.');
    return { found, head, base, commits };
  };

  /** A write whose answer was lost may have worked, so it is never made again by itself. */
  async function write(path: string, body: Record<string, unknown>, method?: string) {
    const answer = await github.write(path, body, method).catch((error: unknown) => {
      if (error instanceof ApiError && error.status !== 502) throw error;
      throw new ApiError(
        502,
        'GitHub did not answer, so this may have been done. Look on GitHub before you try again.',
      );
    });
    if (answer.status === 401)
      throw new ApiError(424, 'GitHub no longer accepts the sign-in. Connect it again.');
    if (answer.limited)
      throw new ApiError(429, 'GitHub asks to wait a while before the next request.');
    if (answer.status === 403 || answer.status === 404)
      throw new ApiError(403, 'This account may not do that in this repository.');
    return answer;
  }

  function clean(words: string): void {
    if (keyShapes.some((shape) => shape.test(words)))
      throw new ApiError(400, 'This text holds something that looks like a key. Nothing was sent.');
  }

  /** The files between two commits, which cannot change while they are read. */
  async function filesOf(repo: string, commits: { head: string; base: string }) {
    const found = object(
      await github.read(`/repos/${repo}/compare/${commits.base}...${commits.head}?per_page=1`),
    );
    const all = list(found.files);
    let size = 0;
    const files = all.map((file): PullFile => {
      const patch = text(file.patch, maxPatches);
      size += patch.length;
      return {
        path: text(file.filename, 1024),
        from: text(file.previous_filename, 1024),
        kind: kinds[text(file.status, 20)] ?? 'modified',
        added: count(file.additions),
        removed: count(file.deletions),
        patch: size > maxPatches ? '' : patch,
      };
    });
    return { files, more: all.length >= 300 };
  }

  async function view(repo: string, number: number): Promise<ProjectPullView> {
    const { found, head, base, commits } = await pullAt(repo, number);
    const at = `/repos/${repo}`;
    const [{ files, more }, settings, runs, status, reviews, remarks, { gh, token }] =
      await Promise.all([
        filesOf(repo, commits),
        github.read(at).then(object),
        github.glance(`${at}/actions/runs?head_sha=${commits.head}&per_page=30`).then(object),
        github.glance(`${at}/commits/${commits.head}/status`).then(object),
        github.glance(`${at}/pulls/${number}/reviews?per_page=100`).then(list),
        github.glance(`${at}/pulls/${number}/comments?per_page=100`).then(list),
        github.setup(),
      ]);
    // Only the newest run of each workflow counts, and GitHub gives the newest first.
    const checks = new Map<string, CheckState>();
    for (const run of list(runs.workflow_runs))
      if (!checks.has(text(run.name)))
        checks.set(text(run.name), runState(run.status, run.conclusion));
    for (const entry of list(status.statuses))
      checks.set(text(entry.context), statusState[text(entry.state, 20)] ?? 'other');
    const allowed = ways.filter((way) =>
      way === 'merge'
        ? settings.allow_merge_commit !== false
        : settings[`allow_${way}_merge`] !== false,
    );
    const state = text(found.mergeable_state, 20);
    return {
      head: commits.head,
      branch: text(head.ref),
      base: text(base.ref),
      draft: found.draft === true,
      fork: object(head.repo).full_name !== object(base.repo).full_name,
      own: login(found.user).toLowerCase() === (gh.account || token).toLowerCase(),
      merge:
        found.mergeable === false
          ? 'conflict'
          : state === 'blocked'
            ? 'blocked'
            : found.mergeable === true
              ? 'ready'
              : 'unknown',
      ways: allowed,
      mayWrite: object(settings.permissions).push !== false,
      checks: [...checks].map(([name, state]) => ({ name, state })),
      files,
      more,
      reviews: reviews
        .filter((entry) => entry.body || entry.state !== 'COMMENTED')
        .slice(-30)
        .map((entry) => ({
          author: login(entry.user),
          at: text(entry.submitted_at, 40),
          verdict: verdicts[text(entry.state, 30)] ?? 'other',
          body: text(entry.body, 4000),
        })),
      remarks: remarks.slice(-100).map((entry) => ({
        author: login(entry.user),
        at: text(entry.created_at, 40),
        path: text(entry.path, 1024),
        line: count(entry.line),
        body: text(entry.body, 4000),
      })),
      room: made(repo, number),
    };
  }

  /** Stops when somebody added to it, or it goes elsewhere than the person saw. */
  async function unchanged(repo: string, number: number, seen: { head: string; base?: string }) {
    const now = await pullAt(repo, number);
    if (now.found.merged_at || now.found.state === 'closed') throw closed();
    if (now.commits.head !== seen.head || (seen.base && text(now.base.ref) !== seen.base))
      throw moved();
    return now;
  }

  async function comment(repo: string, number: number, words: string): Promise<{ ok: true }> {
    clean(words);
    const { status } = await write(`/repos/${repo}/issues/${number}/comments`, { body: words });
    if (status !== 201) throw new ApiError(502, 'GitHub did not take the comment.');
    await github.forgetBoard(repo);
    return { ok: true };
  }

  async function close(
    repo: string,
    number: number,
    reason: 'completed' | 'not_planned',
  ): Promise<{ ok: true }> {
    const at = `/repos/${repo}/issues/${number}`;
    const now = object(await github.read(at));
    if (now.state !== 'open') throw closed();
    const { status } = await write(
      at,
      { state: 'closed', ...(now.pull_request ? {} : { state_reason: reason }) },
      'PATCH',
    );
    if (status !== 200) throw new ApiError(502, 'GitHub did not close it.');
    await github.forgetBoard(repo);
    return { ok: true };
  }

  async function review(
    repo: string,
    number: number,
    send: { head: string; verdict: PullVerdict; body: string; remarks: PullRemark[] },
  ): Promise<{ ok: true }> {
    clean([send.body, ...send.remarks.map((remark) => remark.text)].join('\n'));
    if (!send.body && !send.remarks.length && send.verdict !== 'approve')
      throw new ApiError(400, 'Write something first.');
    await unchanged(repo, number, send);
    const { status } = await write(`/repos/${repo}/pulls/${number}/reviews`, {
      commit_id: send.head,
      event: events[send.verdict],
      body: send.body,
      comments: send.remarks.map(({ path, line, side, text: body }) => ({
        path,
        line,
        side: side === 'old' ? 'LEFT' : 'RIGHT',
        body,
      })),
    });
    if (status !== 200 && status !== 201)
      throw new ApiError(
        502,
        'GitHub did not take the review. It may be your own pull request, or a comment is on a line that is not part of it.',
      );
    await github.forgetBoard(repo);
    return { ok: true };
  }

  async function merge(
    repo: string,
    number: number,
    send: { head: string; base: string; way: MergeWay },
  ): Promise<{ ok: true }> {
    await unchanged(repo, number, send);
    const { status } = await write(
      `/repos/${repo}/pulls/${number}/merge`,
      { sha: send.head, merge_method: send.way },
      'PUT',
    );
    if (status === 409) throw moved();
    if (status !== 200)
      throw new ApiError(
        502,
        'GitHub does not let it be merged now. It may need a review, passing checks or a solved conflict.',
      );
    await github.forgetBoard(repo);
    return { ok: true };
  }

  async function read(
    repo: string,
    number: number,
    { by, head, input }: { by: string; head: string; input: JsonObject },
  ): Promise<PullReading> {
    const { found, commits } = await unchanged(repo, number, { head });
    const { files, more } = await filesOf(repo, commits);
    let size = 0;
    let unread = more ? 1 : 0;
    const shown = files.flatMap(({ path, from, patch }) => {
      size += Buffer.byteLength(patch);
      if (!patch || size > maxDiff) {
        unread++;
        return [];
      }
      return [`--- ${from || path}\n+++ ${path}\n${patch}\n`];
    });
    if (!shown.length) throw new ApiError(400, 'There is nothing here that an agent could read.');
    const { text: answer } = await ask({
      ...input,
      messages: [
        { role: 'system', content: reviewRules },
        {
          role: 'user',
          content:
            JSON.stringify({
              title: text(found.title),
              description: text(found.body, 8000),
              filesNotShown: unread,
            }) + `\n\n${shown.join('')}`,
        },
      ],
    });
    const said = decodeReview(answer, files);
    if (!said) throw new ApiError(502, 'The answer could not be read. Try again.');
    return { by, head, unread, ...said };
  }

  async function draft(
    repo: string,
    number: number,
    { template, wish, input }: { template: string; wish: string; input: JsonObject },
  ): Promise<{ text: string }> {
    const { text: answer } = await ask({
      ...input,
      messages: [
        { role: 'system', content: replyRules },
        {
          role: 'user',
          content: JSON.stringify({
            ...(wish ? { whatThePersonWantsToSay: wish } : {}),
            ...(template ? { template } : {}),
            conversation: await github.item(repo, number),
          }),
        },
      ],
    });
    const reply = decodeReply(answer);
    if (!reply) throw new ApiError(502, 'The answer could not be read. Try again.');
    return { text: reply };
  }

  return { view, comment, close, review, merge, read, draft };
}
