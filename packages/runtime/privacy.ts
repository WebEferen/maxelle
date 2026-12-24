/** Looks for personal data with the downloaded model. It is loaded only while a document is read. */
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import type { LocalModels } from './local-models.js';
import type { Span } from './pii-decode.js';

/** One request. A longer document comes in several, with `more` on all but the last. */
export const privacyLimits = { characters: 60_000, texts: 4000 } as const;
const failed = 'The model on this computer stopped working. Only the rules were used.';

export function createPrivacy(
  models: Pick<LocalModels, 'folder'>,
  script = fileURLToPath(new URL('pii-worker.js', import.meta.url)),
  idleMs = 30_000,
) {
  let child: ChildProcess | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let next = 0;

  function end(): void {
    clearTimeout(idle);
    child?.kill();
    child = undefined;
  }

  async function read(texts: string[], more: boolean): Promise<Span[][]> {
    const folder = await models.folder('privacy');
    if (!folder) throw new ApiError(409, 'Download the model in Settings first.');
    clearTimeout(idle);
    if (!child || child.exitCode !== null || !child.connected)
      child = fork(script, [folder], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced',
      });
    const running = child;
    const id = ++next;
    try {
      return await new Promise<Span[][]>((resolve, reject) => {
        const fail = () => done(() => reject(new ApiError(502, failed)));
        const timer = setTimeout(fail, 150_000);
        const heard = (message: { id: number; value?: Span[][]; error?: boolean }) => {
          if (message.id !== id) return;
          if (message.value) done(() => resolve(message.value!));
          else fail();
        };
        const done = (finish: () => void) => {
          clearTimeout(timer);
          running.off('message', heard).off('exit', fail).off('error', fail);
          finish();
        };
        running.on('message', heard).once('exit', fail).once('error', fail);
        running.send({ id, texts }, (error) => error && fail());
      });
    } catch (error) {
      end();
      throw error;
    } finally {
      if (more) idle = setTimeout(end, idleMs);
      else end();
    }
  }

  return {
    find({ texts, more }: JsonObject): Promise<{ found: Span[][] }> {
      if (
        !Array.isArray(texts) ||
        texts.length > privacyLimits.texts ||
        !texts.every((text): text is string => typeof text === 'string') ||
        texts.reduce((sum, text) => sum + text.length, 0) > privacyLimits.characters
      )
        return Promise.reject(new ApiError(400, 'Too much text at once.'));
      const result = queue.then(() => read(texts, more === true));
      queue = result.catch(() => {});
      return result.then((found) => ({ found }));
    },
    /** Whether the model is in memory. */
    loaded: (): boolean => !!child,
    close: end,
  };
}
export type Privacy = ReturnType<typeof createPrivacy>;
