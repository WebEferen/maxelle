import type { Device, Workspace } from './types.js';

export interface OfferedTool {
  name: string;
  description: string;
}
/** An integration by name. Its address, sign-in and arguments stay on the computer. */
export interface OfferedService {
  id: string;
  name: string;
  tools: OfferedTool[];
  /** Maxelle in the cloud may use it too, when no computer is on. */
  cloud?: true;
}
/** What one computer can reach, for the "/" list of a phone. */
export interface DeviceServices {
  /** The computer it belongs to. */
  id: string;
  device: Device;
  services: OfferedService[];
}

const most = { services: 60, tools: 60, bytes: 120_000 };

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const line = (value: unknown, max: number) =>
  typeof value === 'string'
    ? value
        .replace(/[\s\x00-\x1f\x7f]+/g, ' ')
        .trim()
        .slice(0, max)
    : '';
const entries = (value: unknown) => (Array.isArray(value) ? value.map(record) : []);

function bounded(value: unknown): OfferedService[] {
  const services = entries(value)
    .flatMap((entry) => {
      const [id, name] = [line(entry.id, 128), line(entry.name, 80)];
      return id && name ? [{ id, name, entry }] : [];
    })
    .slice(0, most.services);
  const encoder = new TextEncoder();
  let size = 0;
  // Every name goes, and the tools as long as there is room in one synced record.
  return services.map(({ id, name, entry }) => {
    const tools: OfferedTool[] = [];
    for (const one of entries(entry.tools).slice(0, most.tools)) {
      const tool = { name: line(one.name, 128), description: line(one.description, 120) };
      size += encoder.encode(JSON.stringify(tool)).length;
      if (size > most.bytes) break;
      if (tool.name) tools.push(tool);
    }
    return { id, name, tools, ...(entry.cloud === true ? { cloud: true as const } : {}) };
  });
}

/** A list that cannot be read is left out, and the workspace still opens. */
export function decodeServices(value: unknown): DeviceServices[] {
  const found = new Map<string, DeviceServices>();
  for (const entry of entries(value)) {
    const from = record(entry.device);
    const id = line(from.id, 64);
    const services = bounded(entry.services);
    if (id && services.length)
      found.set(id, { id, device: { id, name: line(from.name, 80) || 'Computer' }, services });
  }
  return [...found.values()];
}

/** Renews the list of one computer. Tools that were not read this time stay as they were. */
export function shareServices(
  state: Workspace,
  device: Device,
  services: readonly (Omit<OfferedService, 'tools'> & { tools?: readonly OfferedTool[] })[],
): Workspace {
  const before = state.services?.find(({ id }) => id === device.id);
  const [next] = decodeServices([
    {
      device,
      services: services.map(({ id, name, tools, cloud }) => ({
        id,
        name,
        cloud,
        tools: tools ?? before?.services.find((one) => one.id === id)?.tools ?? [],
      })),
    },
  ]);
  if (JSON.stringify(before) === JSON.stringify(next)) return state;
  const others = (state.services ?? []).filter((entry) => entry !== before);
  return { ...state, services: next ? [...others, next] : others };
}

/** What the computers of the person can reach together, each name once. */
export function offeredServices(state: Workspace): (OfferedService & { on: string })[] {
  const found = new Map<string, OfferedService & { on: string }>();
  for (const { device, services } of state.services ?? [])
    for (const service of services) {
      const key = service.name.toLowerCase();
      const known = found.get(key);
      const best = !known || known.tools.length < service.tools.length;
      const cloud = known?.cloud || service.cloud;
      found.set(key, {
        ...(best ? { ...service, on: device.name } : known),
        ...(cloud ? { cloud } : {}),
      });
    }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const hasService = (state: Workspace, device: string, name: string): boolean =>
  !!state.services
    ?.find(({ id }) => id === device)
    ?.services.some((service) => service.name.toLowerCase() === name.toLowerCase());

/** Whether some computer let the cloud use the integration of this name. */
export const cloudService = (state: Workspace, name: string): boolean =>
  !!state.services?.some(({ services }) =>
    services.some((one) => one.cloud && one.name.toLowerCase() === name.toLowerCase()),
  );

/** The integration a message starts with, as in "Use Linear: ..." or "Use Linear list_issues: ...". */
export function serviceAsked(state: Workspace, text: string): string | undefined {
  const said = text.trimStart().toLowerCase();
  return offeredServices(state)
    .map(({ name }) => name)
    .sort((a, b) => b.length - a.length)
    .find((name) => {
      const start = 'use ' + name.toLowerCase();
      return said.startsWith(start) && /^(?: [^\s:]{1,128})?\s*:/.test(said.slice(start.length));
    });
}
