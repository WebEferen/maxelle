/**
 * The bot that sits in a meeting for the person. This computer asks the service how it is doing,
 * takes the lines into its own transcript and only then lets the service delete them.
 */
import * as core from '@maxelle/core';
import type { Meeting, MeetingLine, Workspace } from '@maxelle/core';
import type { BotReport } from '@maxelle/desktop-platform';
import type { BotLive } from './meetings.js';

export interface BotHost {
  call(request: Record<string, unknown>): Promise<BotReport[]>;
  keep(id: string, lines: MeetingLine[]): Promise<void>;
  /** The whole transcript as this computer has it. */
  lines(id: string): Promise<readonly MeetingLine[]>;
  current(): Workspace;
  commit(change: (workspace: Workspace) => Workspace): Promise<void>;
  language(): string;
  /** A bot can be sent: signed in, on a paid plan, and the service says so. */
  available(): boolean;
  summarize(id: string): Promise<void>;
  keepDocument(meeting: Meeting, text: string): Promise<void>;
  changed(): void;
  failed(error: unknown): void;
}

const liveMs = 5000;
/** How often to look for a meeting the phone started. */
const idleMs = 60_000;

interface Got {
  id: string;
  seq: number;
  done: boolean;
}

export class BotMeetings {
  readonly #host: BotHost;
  readonly #live = new Map<string, BotLive>();
  readonly #got = new Map<string, Got>();
  /** Deleted here: whatever still comes of them is not wanted. */
  readonly #dropped = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #polling: Promise<void> | undefined;

  constructor(host: BotHost) {
    this.#host = host;
  }

  view(id: string): BotLive | undefined {
    return this.#live.get(id);
  }

  get #busy(): boolean {
    return [...this.#live.values()].some(({ state }) => state !== 'ended');
  }

  /** Looks now, and again on its own clock. */
  watch(after = 0): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      if (!this.#host.available() && !this.#busy) return this.watch(idleMs);
      void this.poll()
        .catch((error: unknown) => {
          if (this.#busy) this.#host.failed(error);
        })
        .finally(() => this.watch(this.#busy ? liveMs : idleMs));
    }, after);
  }

  poll(): Promise<void> {
    this.#polling ??= this.#poll().finally(() => (this.#polling = undefined));
    return this.#polling;
  }

  async #poll(): Promise<void> {
    const got = [...this.#got.values()];
    const reports = await this.#host.call({ do: 'state', ...(got.length ? { got } : {}) });
    this.#got.clear();
    for (const report of reports) await this.#apply(report);
    this.#host.changed();
  }

  /** The person pressed the button. Returns the conversation of the meeting. */
  async send(input: { title: string; link: string; eventId?: string }): Promise<string> {
    const me = this.#host.current().profile.name.trim().slice(0, 40);
    const title = input.title.trim() || 'Meeting';
    const reports = await this.#host.call({
      do: 'start',
      link: input.link,
      name: me,
      language: this.#host.language(),
      title,
    });
    const known = new Set((this.#host.current().meetings ?? []).map((meeting) => meeting.id));
    const made = reports.find((report) => report.state !== 'ended' && !known.has(report.id));
    if (!made) throw new Error('The meeting could not be started.');
    await this.#add(made, { ...input, title });
    this.#live.set(made.id, made);
    this.#host.changed();
    this.watch(liveMs);
    return this.#meeting(made.id)!.roomId;
  }

  async leave(id: string): Promise<void> {
    const reports = await this.#host.call({ do: 'leave', id });
    for (const report of reports) await this.#apply(report);
    this.#host.changed();
    this.watch(liveMs);
  }

  /** The transcript was deleted: the bot leaves, and the service drops what waits. */
  async drop(id: string): Promise<void> {
    this.#dropped.add(id);
    this.#got.set(id, { id, seq: Number.MAX_SAFE_INTEGER, done: true });
    const state = this.#live.get(id)?.state;
    this.#live.delete(id);
    if (state && state !== 'ended') await this.#host.call({ do: 'leave', id });
    this.watch();
  }

  #meeting(id: string): Meeting | undefined {
    return this.#host.current().meetings?.find((meeting) => meeting.id === id);
  }

  async #add(
    report: BotReport,
    input: { title: string; link?: string; eventId?: string },
  ): Promise<void> {
    const roomId = core.newId();
    const me = this.#host.current().profile.name.trim().slice(0, 40);
    await this.#host.commit((s) =>
      core.addMeeting(
        core.createRoom(s, { id: roomId, title: input.title.slice(0, 80), agentIds: ['maxelle'] }),
        { id: report.id, roomId, ...input, bot: { me } },
        new Date(report.startedAt),
      ),
    );
  }

  async #apply(report: BotReport): Promise<void> {
    const { id, state, lines } = report;
    // Another computer takes these notes.
    if (!lines && !this.#meeting(id)) return;
    if (this.#dropped.has(id)) {
      this.#got.set(id, { id, seq: Number.MAX_SAFE_INTEGER, done: true });
      return;
    }
    if (!this.#meeting(id)) {
      // Started on the phone. One that ended without a word leaves nothing behind.
      if (state === 'ended' && !lines!.length) {
        this.#got.set(id, { id, seq: 0, done: true });
        return;
      }
      await this.#add(report, { title: report.title ?? 'Meeting' });
    }
    this.#live.set(id, report);
    if (lines?.length) {
      // One that did not open is still told to the service as taken.
      await this.#host.keep(
        id,
        lines.filter((line) => line.text),
      );
      this.#got.set(id, { id, seq: lines.at(-1)!.seq, done: false });
      await this.#host.lines(id);
      return;
    }
    if (state !== 'ended' || !lines) return;
    this.#got.set(id, { id, seq: 0, done: true });
    const meeting = this.#meeting(id)!;
    if (meeting.endedAt) return;
    await this.#host.commit((s) =>
      core.endMeeting(s, id, new Date(Date.parse(meeting.startedAt) + report.minutes * 60_000)),
    );
    const said = await this.#host.lines(id);
    if (!said.length) return;
    // As a document it travels with the encrypted sync to the person's other devices.
    await this.#host.keepDocument(meeting, core.transcriptText(meeting.title, said));
    void this.#host.summarize(id).catch(this.#host.failed);
  }
}
