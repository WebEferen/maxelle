import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '../integrations/errors.js';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import type { Vault } from '../integrations/vault.js';
import {
  askAssistant,
  assistantAnswers,
  checkAssistant,
  localAddress,
} from '../providers/assistants/chat.js';
import { AssistantError, type AssistantDriver } from '../providers/assistants/contract.js';
import { assistantDrivers } from '../providers/assistants/index.js';

export interface AssistantStatus {
  id: string;
  /** Empty until the person connects it. */
  address: string;
  connected: boolean;
  reachable?: boolean;
}

const maxBytes = 160_000;
const vaultId = (id: string) => 'assistant:' + id;

/** Connections to assistants on this computer. Keys live in the vault only. */
export function createAssistants(
  { vault, dataDir }: { vault: Vault; dataDir: string },
  { connectMs = 10_000, replyMs = 180_000 } = {},
) {
  const path = join(dataDir, 'assistants.json');
  function addresses(): Record<string, string> {
    try {
      const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
      return isObject(value) ? (value as Record<string, string>) : {};
    } catch {
      return {};
    }
  }
  const keep = (value: Record<string, string>) =>
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  const driverOf = (id: string): AssistantDriver => {
    const driver = assistantDrivers.find((entry) => entry.id === id);
    if (!driver) throw new ApiError(404, 'Unknown assistant.');
    return driver;
  };
  const keyOf = (id: string, address: string) =>
    address ? vault.get(vaultId(id), address) : undefined;
  async function guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AssistantError) throw new ApiError(error.status, error.message);
      if (error instanceof Error && error.name === 'TimeoutError')
        throw new ApiError(504, 'The assistant took too long.');
      throw error;
    }
  }
  return {
    list(): Promise<AssistantStatus[]> {
      const known = addresses();
      return Promise.all(
        assistantDrivers.map(async ({ id }) => {
          const address = known[id] ?? '';
          const connected = keyOf(id, address) !== undefined;
          return {
            id,
            address,
            connected,
            ...(connected ? { reachable: await assistantAnswers(address) } : {}),
          };
        }),
      );
    },
    connect(id: string, input: JsonObject): Promise<void> {
      const driver = driverOf(id);
      return guard(async () => {
        const address = localAddress(input.address);
        const key = input.key === '' ? keyOf(id, address) : input.key;
        // A header value: printable characters only.
        if (typeof key !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(key))
          throw new ApiError(400, 'Enter the key, without spaces.');
        await checkAssistant({ driver, address, key, signal: AbortSignal.timeout(connectMs) });
        vault.set(vaultId(id), address, key);
        keep({ ...addresses(), [id]: address });
      });
    },
    disconnect(id: string): void {
      driverOf(id);
      vault.delete(vaultId(id));
      const known = addresses();
      delete known[id];
      keep(known);
    },
    /** A reply the person stops keeps what had arrived. */
    async reply(
      id: string,
      input: JsonObject,
      stop: AbortSignal,
      onText: (text: string) => void,
    ): Promise<{ text: string; stopped?: true }> {
      const driver = driverOf(id);
      const { conversation, messages } = input;
      if (typeof conversation !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(conversation))
        throw new ApiError(400, 'Invalid conversation.');
      const said: unknown[] = Array.isArray(messages) ? messages : [];
      if (
        !said.length ||
        said.length > 32 ||
        !said.every((entry): entry is string => typeof entry === 'string' && !!entry.trim())
      )
        throw new ApiError(400, 'There is nothing to send.');
      const message = said.join('\n\n');
      if (Buffer.byteLength(message) > maxBytes)
        throw new ApiError(400, 'Conversation exceeds the context limit.');
      const address = addresses()[id] ?? '';
      const key = keyOf(id, address);
      if (key === undefined) throw new ApiError(400, 'Connect this assistant in Settings first.');
      let text = '';
      return guard(async () => {
        try {
          const whole = await askAssistant(
            {
              driver,
              address,
              key,
              signal: AbortSignal.any([stop, AbortSignal.timeout(replyMs)]),
            },
            'maxelle-' + conversation,
            message,
            (grown) => onText((text = grown)),
          );
          return { text: whole };
        } catch (error) {
          if (stop.aborted) return { text, stopped: true as const };
          throw error;
        }
      });
    },
  };
}
export type Assistants = ReturnType<typeof createAssistants>;
