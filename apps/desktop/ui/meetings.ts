import * as core from '@maxelle/core';
import type { Meeting, MeetingLine, Workspace } from '@maxelle/core';
import type { MeetingStatus } from '@maxelle/desktop-platform';

/**
 * Where the lines of a meeting come from. Today it is the sound of this computer. A participant in
 * the call could fill the same transcript through it.
 */
export interface MeetingSource {
  start(id: string, language: string): Promise<MeetingStatus>;
  pause(id: string): Promise<MeetingStatus>;
  resume(id: string): Promise<MeetingStatus>;
  stop(id: string): Promise<MeetingStatus>;
  state(id?: string): Promise<MeetingStatus | null>;
  lines(id: string, after: number): Promise<MeetingLine[]>;
  forget(id: string): Promise<void>;
}

interface MeetingsHost {
  source: MeetingSource;
  current(): Workspace;
  commit(change: (workspace: Workspace) => Workspace): Promise<void>;
  language(): string;
  /** One reply without connected tools, from the model of this agent. */
  reply(agentId: string, messages: { role: 'system' | 'user'; content: string }[]): Promise<string>;
  /** Sends a question in the conversation of the meeting. */
  ask(roomId: string, text: string): Promise<void>;
  busy(roomId: string): boolean;
  changed(): void;
  /** The bot in a meeting, while it is there. */
  bot?(id: string): BotLive | undefined;
  /** The person deleted the transcript of a meeting a bot wrote. */
  dropBot?(id: string): Promise<void>;
  /** Something new stands in a conversation. */
  wrote(roomId: string): void;
  inform(title: string, body: string): void;
  failed(error: unknown): void;
}

const hintSpacing = 60_000;
export const silenceAfter = 5 * 60;
const autoPreference = 'maxelle.meetings.hints';
export function readAutoHints(): boolean {
  try {
    return localStorage.getItem(autoPreference) === 'true';
  } catch {
    return false;
  }
}

export interface MeetingView {
  meeting: Meeting;
  /** Missing once nothing is recorded or written any more. */
  status: MeetingStatus | undefined;
  lines: readonly MeetingLine[];
  writing: boolean;
  auto: boolean;
  quiet: boolean;
  bot?: BotLive | undefined;
}

export interface BotLive {
  state: 'joining' | 'waiting' | 'notes' | 'ended';
  minutes: number;
  most: number;
  why?: string;
}

export class Meetings {
  readonly #host: MeetingsHost;
  #live: { id: string; status: MeetingStatus; summarize: boolean } | undefined;
  /** The transcripts read so far, for the panel and for the turns of a conversation. */
  readonly #lines = new Map<string, MeetingLine[]>();
  readonly #writing = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #hinted = 0;
  #keepQuiet = false;
  #auto = readAutoHints();

  constructor(host: MeetingsHost) {
    this.#host = host;
  }

  /** The meeting that is being recorded or paused. */
  get recording(): { meeting: Meeting; status: MeetingStatus } | undefined {
    const live = this.#live;
    if (!live || (live.status.phase !== 'recording' && live.status.phase !== 'paused')) return;
    const meeting = this.#find(live.id);
    return meeting && { meeting, status: live.status };
  }

  view(roomId: string): MeetingView | undefined {
    const meeting = core.meetingOfRoom(this.#host.current(), roomId);
    if (!meeting) return;
    const status = this.#live?.id === meeting.id ? this.#live.status : undefined;
    if (!this.#lines.has(meeting.id))
      void this.lines(meeting.id)
        .then(() => this.#host.changed())
        .catch(this.#host.failed);
    return {
      meeting,
      status,
      lines: this.#lines.get(meeting.id) ?? [],
      writing: this.#writing.has(meeting.id),
      auto: this.#auto,
      quiet: !!status && !this.#keepQuiet && status.quiet >= silenceAfter,
      bot: meeting.bot && this.#host.bot?.(meeting.id),
    };
  }

  #find(id: string): Meeting | undefined {
    return this.#host.current().meetings?.find((meeting) => meeting.id === id);
  }

  /** The whole transcript as far as it is written. */
  async lines(id: string): Promise<readonly MeetingLine[]> {
    const known = this.#lines.get(id) ?? [];
    this.#lines.set(id, known);
    for (;;) {
      const after = known.at(-1)?.seq ?? 0;
      const page = await this.#host.source.lines(id, after);
      // Another read may have added them meanwhile.
      const newest = known.at(-1)?.seq ?? 0;
      known.push(...page.filter((line) => line.seq > newest));
      if (page.length < 500) return known;
    }
  }

  async start(input: {
    title: string;
    eventId?: string;
    link?: string;
    summarize: boolean;
  }): Promise<string> {
    if (this.recording) throw new Error('Another meeting is being recorded. Stop it first.');
    const id = core.newId();
    const roomId = core.newId();
    const title = input.title.trim() || 'Meeting';
    await this.#host.commit((s) =>
      core.addMeeting(
        core.createRoom(s, {
          id: roomId,
          title: title.slice(0, 80),
          agentIds: ['maxelle'],
        }),
        { id, title, roomId, eventId: input.eventId, link: input.link },
      ),
    );
    try {
      const status = await this.#host.source.start(id, this.#host.language());
      this.#live = { id, status, summarize: input.summarize };
    } catch (error) {
      await this.#host.commit((s) => core.deleteRoom(core.removeMeeting(s, id), roomId));
      throw error;
    }
    this.#lines.set(id, []);
    this.#keepQuiet = false;
    this.#schedule();
    return roomId;
  }

  async pause(): Promise<void> {
    await this.#tell('pause');
  }
  async resume(): Promise<void> {
    this.#keepQuiet = false;
    await this.#tell('resume');
  }
  async stop(): Promise<void> {
    await this.#tell('stop');
  }
  async #tell(what: 'pause' | 'resume' | 'stop'): Promise<void> {
    const live = this.#live;
    if (!live) return;
    live.status = await this.#host.source[what](live.id);
    this.#host.changed();
    this.#schedule(100);
  }
  /** The person wants to go on although nobody is heard. */
  goOn(): void {
    this.#keepQuiet = true;
    this.#host.changed();
  }

  setAuto(on: boolean): void {
    this.#auto = on;
    try {
      localStorage.setItem(autoPreference, String(on));
    } catch {
      /* Holds until the app closes. */
    }
    this.#host.changed();
  }

  /** The window was opened again, or the app was. */
  async resumeAfterLoad(): Promise<void> {
    const status = await this.#host.source.state();
    if (status && this.#find(status.id)) {
      this.#live = { id: status.id, status, summarize: false };
      this.#schedule();
    } else if (status) await this.#host.source.forget(status.id);
    // A meeting the app quit in ends where it was left.
    // A bot goes on without this app.
    const open = (this.#host.current().meetings ?? []).filter(
      (meeting) => !meeting.bot && !meeting.endedAt && meeting.id !== status?.id,
    );
    for (const meeting of open) {
      const last = (await this.lines(meeting.id)).at(-1)?.end ?? 0;
      await this.#host.commit((s) =>
        core.endMeeting(s, meeting.id, new Date(Date.parse(meeting.startedAt) + last)),
      );
    }
    this.#host.changed();
  }

  /** A deleted conversation takes its transcript with it. */
  async forgetOrphans(): Promise<void> {
    const state = this.#host.current();
    const rooms = new Set(state.rooms.map((room) => room.id));
    for (const { id, roomId } of state.meetings ?? [])
      if (!rooms.has(roomId)) await this.forget(id);
  }

  async forget(id: string): Promise<void> {
    if (this.#live?.id === id) {
      this.#live = undefined;
      clearTimeout(this.#timer);
    }
    if (this.#find(id)?.bot) await this.#host.dropBot?.(id);
    await this.#host.source.forget(id);
    this.#lines.delete(id);
    await this.#host.commit((s) => core.removeMeeting(s, id));
    this.#host.changed();
  }

  #schedule(after = 1000): void {
    clearTimeout(this.#timer);
    if (this.#live)
      this.#timer = setTimeout(() => void this.poll().catch(this.#host.failed), after);
  }

  async poll(): Promise<void> {
    const live = this.#live;
    if (!live) return;
    try {
      const status = await this.#host.source.state(live.id);
      if (this.#live !== live) return;
      if (!status) {
        this.#live = undefined;
        return this.#host.changed();
      }
      const wasQuiet = live.status.quiet >= silenceAfter;
      live.status = status;
      const before = this.#lines.get(live.id)?.at(-1)?.seq ?? 0;
      const lines = status.last > before ? await this.lines(live.id) : [];
      const meeting = this.#find(live.id);
      if (!meeting) return;
      if (status.phase !== 'recording') this.#keepQuiet = false;
      else if (!wasQuiet && status.quiet >= silenceAfter && !this.#keepQuiet)
        this.#host.inform(
          'Is the meeting over?',
          'Nobody has spoken for five minutes and Maxelle is still recording.',
        );
      if (!meeting.endedAt && (status.phase === 'finishing' || status.phase === 'done'))
        await this.#host.commit((s) =>
          core.endMeeting(
            s,
            meeting.id,
            new Date(Date.parse(meeting.startedAt) + status.seconds * 1000),
          ),
        );
      if (status.phase === 'done') {
        this.#live = undefined;
        this.#host.changed();
        if (live.summarize) await this.summarize(live.id);
        return;
      }
      this.#hint(
        meeting,
        lines.filter((line) => line.seq > before),
      );
      this.#host.changed();
    } finally {
      this.#schedule();
    }
  }

  /** Only when the person turned it on, for a question of the others, and not too often. */
  #hint(meeting: Meeting, fresh: readonly MeetingLine[]): void {
    if (!this.#auto || this.#host.busy(meeting.roomId) || Date.now() - this.#hinted < hintSpacing)
      return;
    if (!core.withoutEcho(fresh).some(core.asksSomething)) return;
    this.#hinted = Date.now();
    void this.#host.ask(meeting.roomId, 'What should I answer?').catch(this.#host.failed);
  }

  /** Writes the notes, keeps them and says them in the conversation of the meeting. */
  async summarize(id: string): Promise<void> {
    const meeting = this.#find(id);
    if (!meeting || this.#writing.has(id)) return;
    this.#writing.add(id);
    this.#host.changed();
    try {
      const lines = await this.lines(id);
      const room = this.#host.current().rooms.find((entry) => entry.id === meeting.roomId);
      if (!lines.length || !room) throw new Error('Nothing was written down in this meeting.');
      const agentId = room.agentIds[0] ?? 'maxelle';
      const day = new Date(meeting.startedAt);
      const today = [day.getFullYear(), day.getMonth() + 1, day.getDate()]
        .map((part) => String(part).padStart(2, '0'))
        .join('-');
      const found: core.MeetingNotes[] = [];
      for (const part of core.transcriptParts(lines)) {
        const reply = await this.#host.reply(agentId, core.summaryTurn(meeting, part, today));
        const notes = core.extractNotes(reply, part.at(-1)!.end);
        if (!notes) throw new Error('The summary could not be read. Try once more.');
        found.push(notes);
      }
      const notes = core.mergeNotes(found);
      const items = core.notesPlan(notes);
      const messageId = core.newId();
      await this.#host.commit((s) => {
        let next = core.addMessage(core.setMeetingNotes(s, id, notes), meeting.roomId, {
          id: messageId,
          role: 'assistant',
          agentId,
          text: core.notesText(meeting.title, notes).slice(0, 12_000),
        });
        // Offered only: what was said in a meeting never adds anything by itself.
        if (items.length) next = core.proposePlan(next, meeting.roomId, messageId, items);
        return next;
      });
      this.#host.wrote(meeting.roomId);
    } finally {
      this.#writing.delete(id);
      this.#host.changed();
    }
  }
}
