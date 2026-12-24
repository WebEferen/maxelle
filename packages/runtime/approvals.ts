import { randomBytes, randomUUID } from 'node:crypto';
import {
  approvalText,
  decisionLife,
  decodeDecisions,
  signedBy,
  type Decision,
} from '../core/decisions.js';
import { ApiError } from '../integrations/errors.js';
import type { Vault } from '../integrations/vault.js';

export interface ApprovedPhone {
  id: string;
  name: string;
  added: string;
}
type Kept = ApprovedPhone & { secret: string };

// The colon keeps these rows apart from the ids of connections.
const phonesRow = 'approvals:phones';
const usedRow = 'approvals:used';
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
      keep(phonesRow, [...read<Kept>(phonesRow), phone].slice(-10));
      return { text: approvalText({ computer: device, secret }), ...view() };
    },
    remove(body: Record<string, unknown>) {
      const gone = id(body.id);
      keep(
        phonesRow,
        read<Kept>(phonesRow).filter((phone) => phone.id !== gone),
      );
      return view();
    },
    async check(body: Record<string, unknown>) {
      const { computer, decision } = asked(body);
      return { known: await known(computer, decision) };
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
