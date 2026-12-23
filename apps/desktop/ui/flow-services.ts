import { integrationRequest } from '@maxelle/desktop-platform';
import { flowLimits, readableName, type FlowService, type FlowTool } from '@maxelle/core';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const staleAfter = 10 * 60_000;

function toolsOf(value: unknown, readOnly: boolean): FlowTool[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== 'string' || entry.name.length > 180) return [];
    const { name, title, description, inputSchema } = entry;
    return [
      {
        name,
        title:
          (typeof title === 'string' ? title : '').slice(0, flowLimits.name) || readableName(name),
        description: typeof description === 'string' ? description.slice(0, 300) : '',
        readOnly,
        risky: !readOnly && entry.risky !== false,
        ...(isRecord(inputSchema) ? { inputSchema } : {}),
      },
    ];
  });
}

/** The connected services and their tools, kept for a few minutes. */
export class FlowServices {
  list: FlowService[] | undefined;
  private at = 0;
  private pending: Promise<void> | undefined;

  load(force = false): Promise<void> {
    if (!force && this.list && Date.now() - this.at < staleAfter) return Promise.resolve();
    this.pending ??= this.fetch().finally(() => (this.pending = undefined));
    return this.pending;
  }

  private async fetch(): Promise<void> {
    const value = await integrationRequest('GET', '/v1/integrations');
    if (!isRecord(value) || !Array.isArray(value.integrations))
      throw new Error('The connected services could not be read.');
    const connected = value.integrations.flatMap((entry: unknown) =>
      isRecord(entry) &&
      entry.kind === 'mcp' &&
      typeof entry.id === 'string' &&
      typeof entry.name === 'string'
        ? [{ id: entry.id, name: entry.name.slice(0, flowLimits.name) }]
        : [],
    );
    this.list = await Promise.all(
      connected.map(async ({ id, name }): Promise<FlowService> => {
        try {
          const found = await integrationRequest(
            'POST',
            `/v1/integrations/${encodeURIComponent(id)}/tools`,
            {},
          );
          if (!isRecord(found)) throw new Error();
          return {
            id,
            name,
            tools: [...toolsOf(found.tools, true), ...toolsOf(found.changes, false)],
          };
        } catch {
          return { id, name, tools: [], failed: true };
        }
      }),
    );
    this.at = Date.now();
  }
}
