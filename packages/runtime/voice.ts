import { spawn, type ChildProcess } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError } from '../integrations/errors.js';
import { readWav, writeWav } from './sound.js';
import type { JsonObject } from '../integrations/contracts.js';

export type VoiceTask = 'hear' | 'say';
/** What Supertonic 3 speaks. */
const spoken = new Set(
  'ar bg cs da de el en es et fi fr hi hr hu id it ja ko lt lv nl pl pt ro ru sk sl sv tr uk vi'.split(
    ' ',
  ),
);
const base = (language: string) => language.toLowerCase().split(/[-_]/)[0]!;
const failed = 'The voice on this computer stopped working. Try again.';
const voices = 10;
const longestText = 600;

interface Job {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** One model in a process of its own, so that ending the process gives its memory back. */
class Worker {
  private child: ChildProcess | undefined;
  private readonly jobs = new Map<number, Job>();
  private next = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly task: VoiceTask;
  private readonly folder: string;
  private readonly idleMs: number;

  constructor(task: VoiceTask, folder: string, idleMs: number) {
    this.task = task;
    this.folder = folder;
    this.idleMs = idleMs;
  }

  wake(): ChildProcess {
    this.rest();
    if (this.child) return this.child;
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('voice-worker.js', import.meta.url)), this.task, this.folder],
      {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced',
        windowsHide: true,
      },
    );
    this.child = child;
    const gone = () => this.drop(child);
    child.once('error', gone);
    child.once('exit', gone);
    child.on('message', (message: { id: number; value?: unknown; error?: string }) => {
      const job = this.jobs.get(message.id);
      if (!job) return;
      this.jobs.delete(message.id);
      clearTimeout(job.timer);
      if (message.error === undefined) job.resolve(message.value);
      else job.reject(new ApiError(502, failed));
      this.rest();
    });
    return child;
  }

  run(input: object): Promise<unknown> {
    const child = this.wake();
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.drop(child), 120_000);
      this.jobs.set(id, { resolve, reject, timer });
      child.send({ id, ...input }, (error) => {
        if (error) this.drop(child);
      });
    });
  }

  private rest(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.jobs.size) this.rest();
      else this.close();
    }, this.idleMs);
    this.idle.unref();
  }

  private drop(child: ChildProcess): void {
    if (this.child !== child) return;
    this.child = undefined;
    clearTimeout(this.idle);
    child.kill();
    for (const job of this.jobs.values()) {
      clearTimeout(job.timer);
      job.reject(new ApiError(502, failed));
    }
    this.jobs.clear();
  }

  close(): void {
    if (this.child) this.drop(this.child);
  }
}

/** Speech to text and text to speech with the bundled models. Nothing here uses the network. */
export function createVoice(
  folder = fileURLToPath(new URL('../../voice', import.meta.url)),
  idleMs = 180_000,
) {
  const workers = {
    hear: new Worker('hear', join(folder, 'hear'), idleMs),
    say: new Worker('say', join(folder, 'say'), idleMs),
  };
  const ready = (task: VoiceTask) =>
    access(join(folder, task, 'ready')).then(
      () => true,
      () => false,
    );
  const need = async (task: VoiceTask) => {
    if (!(await ready(task)))
      throw new ApiError(503, 'This installation has no voice. Reinstall Maxelle.');
  };
  return {
    /** Loads the model ahead of its first use. */
    async wake({ task, language }: JsonObject): Promise<{ ready: boolean }> {
      if (task !== 'hear' && task !== 'say') throw new ApiError(400, 'Unknown voice task.');
      const able =
        (task === 'hear' || spoken.has(base(String(language ?? '')))) && (await ready(task));
      if (able) workers[task].wake();
      return { ready: able };
    },
    async hear({ audio, language }: JsonObject): Promise<{ text: string }> {
      if (typeof audio !== 'string') throw new ApiError(400, 'Invalid recording.');
      const recording = readWav(Buffer.from(audio, 'base64'));
      const lang = base(String(language ?? ''));
      if (!/^[a-z]{0,3}$/.test(lang)) throw new ApiError(400, 'Unknown language.');
      await need('hear');
      return { text: String(await workers.hear.run({ ...recording, lang })).trim() };
    },
    async say({ text, language, voice }: JsonObject): Promise<{ audio: string }> {
      const lang = base(String(language ?? ''));
      if (typeof text !== 'string' || !text.trim() || text.length > longestText)
        throw new ApiError(400, 'Invalid text.');
      if (!spoken.has(lang)) throw new ApiError(400, 'There is no voice for this language.');
      if (typeof voice !== 'number' || !Number.isInteger(voice) || voice < 0 || voice >= voices)
        throw new ApiError(400, 'Unknown voice.');
      await need('say');
      const said = (await workers.say.run({ text, lang, voice })) as {
        samples: Int16Array;
        rate: number;
      };
      return { audio: writeWav(said.samples, said.rate).toString('base64') };
    },
    close(): void {
      workers.hear.close();
      workers.say.close();
    },
  };
}
export type Voice = ReturnType<typeof createVoice>;
