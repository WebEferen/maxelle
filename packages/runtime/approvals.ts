import { randomBytes, randomUUID } from 'node:crypto';
import {
  approvalText,
  decisionLife,
  decodeDecisions,
  signedBy,
  type Decision,
} from '../core/decisions.js';
import {
  cloudViewKey,
  decodeLiveRequest,
  liveMark,
  liveRequestLife,
  liveSigned,
  liveViewKey,
  type LiveScope,
} from '../core/live.js';
import { ApiError } from '../integrations/errors.js';
import type { Vault } from '../integrations/vault.js';

export interface ApprovedPhone {
  id: string;
  name: string;
  added: string;
  /**
   * Live views, each off until turned on: the cloud computer, the browser window of this computer
   * and, on top of that, its whole screen. `control` lets the phone also use what it sees.
   */
  cloud?: boolean;
  watch?: boolean;
  screen?: boolean;
  control?: boolean;
}
type Kept = ApprovedPhone & { secret: string };

// The colon keeps these rows apart from the ids of connections.
const phonesRow = 'approvals:phones';
const usedRow = 'approvals:used';
const watchedRow = 'approvals:live';
const computerRow = 'approvals:computer';
/** Set while a permission for the cloud computer was taken away and its sandbox may not know. */
const owedRow = 'approvals:cloud-owed';
const scope = 'maxelle:approvals';

const id = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(value))
    throw new ApiError(400, 'This request is not valid.');
  return value;
};

/** Who may approve from a phone, and which answers were used. A secret leaves only once. */
export function createApprovals({ vault, durable }: { vault: Vault; durable: boolean }) {
  function read<T>(row: string): T[] {
    try {
      const value: unknown = JSON.parse(vault.get(row, scope) ?? '[]');
      return Array.isArray(value) ? (value as T[]) : [];
    } catch {
      return [];
    }
  }
  const keep = (row: string, value: unknown) => vault.set(row, scope, JSON.stringify(value));
  const named = (computer: string) => vault.set(computerRow, scope, computer);
  /** Everything that changes who may see the cloud computer goes through here. */
  function keepPhones(phones: Kept[]): void {
    const before = read<Kept>(phonesRow).filter((phone) => phone.cloud);
    if (before.some(({ id }) => !phones.some((phone) => phone.id === id && phone.cloud)))
      vault.set(owedRow, scope, 'yes');
    keep(phonesRow, phones);
  }
  const view = () => ({
    phones: read<Kept>(phonesRow).map(({ secret: _, ...phone }) => phone),
  });
  async function known(computer: string, decision: Decision): Promise<boolean> {
    let found = false;
    for (const { secret } of read<Kept>(phonesRow))
      if (await signedBy(secret, computer, decision)) found = true;
    return found;
  }
  function asked(body: Record<string, unknown>) {
    const [decision] = decodeDecisions([body.decision]);
    if (!decision) throw new ApiError(400, 'This request is not valid.');
    return { computer: id(body.computer), decision };
  }
  return {
    view,
    add(body: Record<string, unknown>) {
      if (!durable)
        throw new ApiError(
          503,
          'This computer cannot keep the secret safe, so no phone was added.',
        );
      const computer = (body.computer ?? {}) as Record<string, unknown>;
      const device = { id: id(computer.id), name: String(computer.name ?? '').slice(0, 80) };
      const secret = randomBytes(32).toString('hex');
      const name =
        (typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '') || 'My phone';
      const phone = { id: randomUUID(), name, added: new Date().toISOString(), secret };
      named(device.id);
      keepPhones([...read<Kept>(phonesRow), phone].slice(-10));
      return { text: approvalText({ computer: device, secret }), ...view() };
    },
    remove(body: Record<string, unknown>) {
      const gone = id(body.id);
      keepPhones(read<Kept>(phonesRow).filter((phone) => phone.id !== gone));
      return view();
    },
    async check(body: Record<string, unknown>) {
      const { computer, decision } = asked(body);
      return { known: await known(computer, decision) };
    },
    allow(body: Record<string, unknown>) {
      const chosen = id(body.id);
      const cloud = body.cloud === true;
      const watch = body.watch === true;
      keepPhones(
        read<Kept>(phonesRow).map((phone) =>
          phone.id === chosen
            ? {
                ...phone,
                cloud,
                watch,
                screen: watch && body.screen === true,
                control: watch && body.control === true,
              }
            : phone,
        ),
      );
      return view();
    },
    /** Tells the phones that may watch, in a way only they can check. */
    async marks(body: Record<string, unknown>) {
      const computer = id(body.computer);
      named(computer);
      return {
        marks: await Promise.all(
          read<Kept>(phonesRow)
            .filter((phone) => phone.cloud)
            .map((phone) => liveMark(phone.secret, computer)),
        ),
      };
    },
    /** What the program of the cloud computer checks phones against. */
    async cloudKeys(): Promise<{ computer: string; keys: string[] } | undefined> {
      const computer = vault.get(computerRow, scope);
      if (!computer) return undefined;
      return {
        computer,
        keys: await Promise.all(
          read<Kept>(phonesRow)
            .filter((phone) => phone.cloud)
            .map((phone) => cloudViewKey(phone.secret, computer)),
        ),
      };
    },
    cloudOwed: () => vault.get(owedRow, scope) === 'yes',
    cloudTold: () => vault.set(owedRow, scope, ''),
    /** Who asks to watch. A request is good once, and only for what this computer allowed. */
    async watcher(
      computer: string,
      asking: unknown,
    ): Promise<
      { phone: ApprovedPhone; scope: LiveScope; control: boolean; key: string } | undefined
    > {
      const request = decodeLiveRequest(asking);
      if (!request) return undefined;
      let found: Kept | undefined;
      for (const phone of read<Kept>(phonesRow))
        if (await liveSigned(phone.secret, computer, request)) found = phone;
      if (!found?.watch || (request.scope === 'screen' && !found.screen)) return undefined;
      const key = await liveViewKey(found.secret, computer, request.nonce);
      // Nothing is awaited between reading the list and writing it.
      const seen = read<{ nonce: string; at: number }>(watchedRow).filter(
        (entry) => Date.now() - entry.at < 3 * liveRequestLife,
      );
      if (seen.some((entry) => entry.nonce === request.nonce)) return undefined;
      keep(watchedRow, [...seen, { nonce: request.nonce, at: Date.now() }]);
      const { id: chosen, name, added } = found;
      return {
        phone: { id: chosen, name, added },
        scope: request.scope,
        control: found.control === true,
        key,
      };
    },
    /** Written down before the answer is yes, so nothing is carried out a second time. */
    async use(body: Record<string, unknown>) {
      const { computer, decision } = asked(body);
      if (!(await known(computer, decision))) return { fresh: false };
      // Nothing is awaited between reading the list and writing it.
      const used = read<{ id: string; at: number }>(usedRow).filter(
        (entry) => Date.now() - entry.at < 2 * decisionLife,
      );
      if (used.some((entry) => entry.id === decision.id)) return { fresh: false };
      keep(usedRow, [...used, { id: decision.id, at: Date.now() }]);
      return { fresh: true };
    },
  };
}
