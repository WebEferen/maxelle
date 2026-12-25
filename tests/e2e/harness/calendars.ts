/** Apple Calendar behind its two scripts, and Google Calendar behind MCP. */
import { calendarScripts } from '../../../packages/integrations/apple.js';
import { answer, serve } from './serve.js';

export interface Entry {
  title: string;
  start: string;
  end: string;
  allDay?: boolean;
  calendar?: string;
  place?: string;
  link?: string;
}
interface Op extends Entry {
  key: string;
  op: 'add' | 'update' | 'remove';
  eid?: string;
}

export async function fakeApple(entries: Record<string, Entry>) {
  const events = new Map(Object.entries(entries));
  const asked: boolean[] = [];
  let made = 0;
  const day = (iso: string) => iso.slice(0, 10);
  const server = await serve((_request, body, response) => {
    const { script, input } = JSON.parse(body.toString()) as { script: string; input: string };
    const { ask, ops = [] } = JSON.parse(input) as { ask: boolean; ops?: Op[] };
    asked.push(ask);
    if (script === calendarScripts.read)
      return answer(response, 200, {
        data: {
          events: [...events].map(([id, event]) => ({
            ...event,
            uid: 'u' + id,
            eid: id,
            start: Date.parse(event.start),
            end: Date.parse(event.end),
            firstDay: day(event.start),
            lastDay: day(event.end),
          })),
        },
      });
    const results = ops.map(({ key, op, eid, title, start, end }) => {
      if (op === 'add') {
        const there = [...events.values()].some(
          (one) => one.title === title && one.start === start && one.end === end,
        );
        if (there) return { key, foreign: true };
        const id = 'made' + ++made;
        events.set(id, { title, start, end, calendar: 'Home' });
        return { key, uid: 'u' + id, eid: id };
      }
      if (!events.has(eid!)) return { key, gone: true };
      if (op === 'remove') {
        events.delete(eid!);
        return { key, gone: true };
      }
      events.set(eid!, { title, start, end, calendar: 'Home' });
      return { key, uid: 'u' + eid, eid };
    });
    answer(response, 200, { data: { results } });
  });
  return { ...server, events, asked };
}

export const googleOrigin = 'https://calendarmcp.googleapis.com';

export async function fakeGoogleCalendar(entries: Entry[]) {
  const created: Record<string, unknown>[] = [];
  const server = await serve((request, body, response) => {
    if (request.method !== 'POST') return answer(response, 405);
    const { id, method, params } = JSON.parse(body.toString()) as {
      id?: number;
      method: string;
      params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> };
    };
    if (id === undefined) return answer(response, 202);
    let result: object = {};
    if (method === 'initialize')
      result = {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'e2e-calendar', version: '1' },
      };
    if (method === 'tools/list')
      result = {
        tools: [
          {
            name: 'list_events',
            annotations: { readOnlyHint: true },
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      };
    if (method === 'tools/call') {
      if (params?.name === 'create_event') created.push(params.arguments ?? {});
      const events = entries.map((entry, at) => ({
        id: 'g' + at,
        summary: entry.title,
        location: entry.place,
        start: { dateTime: entry.start },
        end: { dateTime: entry.end },
      }));
      result = {
        content: [{ type: 'text', text: JSON.stringify({ summary: 'sam@example.com', events }) }],
      };
    }
    answer(response, 200, { jsonrpc: '2.0', id, result });
  });
  return { ...server, created };
}
