/** Models the person chooses to download. They run on this computer and are removed as a whole. */
import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ApiError } from '../integrations/errors.js';

export interface ModelFile {
  path: string;
  bytes: number;
  sha256: string;
}
export interface LocalModel {
  id: string;
  name: string;
  purpose: string;
  licence: string;
  source: string;
  revision: string;
  files: readonly ModelFile[];
}

export const localModels: readonly LocalModel[] = [
  {
    id: 'privacy',
    name: 'Personal data finder',
    purpose: 'Finds names, companies and addresses when you hide personal data.',
    licence: 'Apache-2.0',
    source: 'https://huggingface.co/bardsai/eu-pii-anonimization-multilang-v3',
    revision: '091984b5fbce4c161abc4776ed0f4e3206e1b374',
    files: [
      {
        path: 'onnx/model_quantized.onnx',
        bytes: 308_593_401,
        sha256: '762c851fd948915cc40c5b226f0c8d19dd3a48064a171368fbc56ba97a8d1ce5',
      },
      {
        path: 'tokenizer.json',
        bytes: 34_363_188,
        sha256: '609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f',
      },
      {
        path: 'config.json',
        bytes: 6415,
        sha256: '9f34718817db63125b1dcd85b0b6923381ea7c443802675e81dd163d1f12b06c',
      },
    ],
  },
];

export type ModelState = 'absent' | 'downloading' | 'paused' | 'ready' | 'failed';
export interface ModelInfo {
  id: string;
  name: string;
  purpose: string;
  licence: string;
  source: string;
  bytes: number;
  /** What is on the disk now. */
  received: number;
  state: ModelState;
  error?: string;
}

/** Room that stays free after a download. */
const spare = 500_000_000;
const offline = 'The download stopped. Check your connection and resume it.';
const changed = 'A downloaded file was not what was expected, so it was removed. Try again.';

interface Job {
  stop: AbortController;
  done: Promise<void>;
}

export interface LocalModelOptions {
  catalog?: readonly LocalModel[];
  fetch?: typeof fetch;
  free?: (folder: string) => Promise<number>;
}

const freeSpace = async (folder: string): Promise<number> => {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
};

/** The pages of the listed address and of its file storage, over an encrypted connection only. */
function allowed(to: URL, source: URL): boolean {
  if (to.origin === source.origin) return true;
  return (
    to.protocol === 'https:' &&
    source.hostname === 'huggingface.co' &&
    /(?:^|\.)(?:huggingface\.co|hf\.co)$/.test(to.hostname)
  );
}

export function createLocalModels(folder: string, options: LocalModelOptions = {}) {
  const catalog = options.catalog ?? localModels;
  const get = options.fetch ?? fetch;
  const free = options.free ?? freeSpace;
  const jobs = new Map<string, Job>();
  const errors = new Map<string, string>();

  const known = (id: unknown): LocalModel => {
    const found = catalog.find((model) => model.id === id);
    if (!found) throw new ApiError(404, 'Unknown model.');
    return found;
  };
  const home = (model: LocalModel) => join(folder, model.id);
  const target = (model: LocalModel, file: ModelFile) => join(home(model), ...file.path.split('/'));
  const sizeOf = (path: string) =>
    stat(path).then(
      (entry) => entry.size,
      () => 0,
    );

  async function ready(model: LocalModel): Promise<boolean> {
    const marked = await readFile(join(home(model), 'ready'), 'utf8').catch(() => '');
    if (marked.trim() !== model.revision) return false;
    for (const file of model.files)
      if ((await sizeOf(target(model, file))) !== file.bytes) return false;
    return true;
  }
  async function received(model: LocalModel): Promise<number> {
    let sum = 0;
    for (const file of model.files) {
      const whole = target(model, file);
      sum += (await sizeOf(whole)) || (await sizeOf(whole + '.part'));
    }
    return sum;
  }

  async function info(model: LocalModel): Promise<ModelInfo> {
    const { id, name, purpose, licence, source, files } = model;
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    const here = await received(model);
    const error = errors.get(id);
    const state: ModelState = jobs.has(id)
      ? 'downloading'
      : (await ready(model))
        ? 'ready'
        : error
          ? 'failed'
          : here
            ? 'paused'
            : 'absent';
    return {
      id,
      name,
      purpose,
      licence,
      source,
      bytes,
      received: here,
      state,
      ...(state === 'failed' ? { error } : {}),
    };
  }

  async function request(url: URL, source: URL, from: number, signal: AbortSignal) {
    let at = url;
    for (let hop = 0; hop < 5; hop++) {
      const response = await get(at, {
        signal,
        redirect: 'manual',
        headers: from ? { range: `bytes=${from}-` } : {},
      });
      const next = response.status >= 300 && response.status < 400;
      if (!next) return response;
      at = new URL(response.headers.get('location') ?? '', at);
      if (!allowed(at, source)) break;
    }
    throw new ApiError(502, offline);
  }

  async function digest(path: string, hash: Hash): Promise<Hash> {
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash;
  }

  async function fetchFile(model: LocalModel, file: ModelFile, signal: AbortSignal) {
    const whole = target(model, file);
    if ((await sizeOf(whole)) === file.bytes) {
      if ((await digest(whole, createHash('sha256'))).digest('hex') === file.sha256) return;
      await rm(whole, { force: true });
    }
    const part = whole + '.part';
    await mkdir(dirname(part), { recursive: true });
    let from = await sizeOf(part);
    if (from > file.bytes) {
      await rm(part);
      from = 0;
    }
    let hash = createHash('sha256');
    if (from) await digest(part, hash);
    if (from < file.bytes) {
      const source = new URL(model.source);
      const url = new URL(`${model.source}/resolve/${model.revision}/${file.path}`);
      const response = await request(url, source, from, signal);
      if (!response.ok || !response.body) throw new ApiError(502, offline);
      // A server that ignores the range sends the file from the start.
      if (from && response.status !== 206) {
        from = 0;
        hash = createHash('sha256');
      }
      const out = await open(part, from ? 'a' : 'w');
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          signal.throwIfAborted();
          from += chunk.length;
          if (from > file.bytes) break;
          hash.update(chunk);
          await out.write(chunk);
        }
      } finally {
        await out.close();
      }
      if (from < file.bytes) throw new ApiError(502, offline);
    }
    if (from !== file.bytes || hash.digest('hex') !== file.sha256) {
      await rm(part, { force: true });
      throw new ApiError(502, changed);
    }
    await rename(part, whole);
  }

  async function run(model: LocalModel, signal: AbortSignal) {
    for (const file of model.files) await fetchFile(model, file, signal);
    await writeFile(join(home(model), 'ready'), model.revision + '\n');
  }

  async function stop(id: string): Promise<void> {
    const job = jobs.get(id);
    job?.stop.abort();
    await job?.done;
  }

  return {
    list: (): Promise<ModelInfo[]> => Promise.all(catalog.map(info)),

    /** Starts or resumes, and returns as soon as the download runs. */
    async download(id: unknown): Promise<void> {
      const model = known(id);
      if (jobs.has(model.id) || (await ready(model))) return;
      await mkdir(home(model), { recursive: true });
      const missing =
        model.files.reduce((sum, file) => sum + file.bytes, 0) - (await received(model));
      if ((await free(home(model))) < missing + spare)
        throw new ApiError(
          507,
          `Not enough disk space. Free ${Math.ceil((missing + spare) / 1e8) / 10} GB and try again.`,
        );
      if (jobs.has(model.id)) return;
      errors.delete(model.id);
      const control = new AbortController();
      const job: Job = {
        stop: control,
        done: run(model, control.signal)
          .catch((error: unknown) => {
            if (!control.signal.aborted)
              errors.set(model.id, error instanceof ApiError ? error.message : offline);
          })
          .finally(() => jobs.delete(model.id)),
      };
      jobs.set(model.id, job);
    },
    async pause(id: unknown): Promise<void> {
      await stop(known(id).id);
    },
    /** Also how a model is removed. */
    async remove(id: unknown): Promise<void> {
      const model = known(id);
      await stop(model.id);
      errors.delete(model.id);
      await rm(home(model), { recursive: true, force: true });
    },
    /** The folder of a model that is complete. */
    async folder(id: string): Promise<string | undefined> {
      const model = known(id);
      return !jobs.has(model.id) && (await ready(model)) ? home(model) : undefined;
    },
    async close(): Promise<void> {
      await Promise.all([...jobs.keys()].map(stop));
    },
  };
}
export type LocalModels = ReturnType<typeof createLocalModels>;
