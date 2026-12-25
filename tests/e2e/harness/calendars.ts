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

/** Google Calendar, which asks the person its own question before every act. */
export async function fakeGoogleCalendar(entries: Entry[]) {
  const events = new Map(entries.map((entry, at) => ['g' + at, entry]));
  const acted: { name: string; arguments: Record<string, string> }[] = [];
  let made = 0;
  const told = (id: string) => {
    const { title, start, end, place } = events.get(id)!;
    return {
      id,
      summary: title,
      location: place,
      start: { dateTime: start },
      end: { dateTime: end },
    };
  };
  const text = (value: object) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  const at = (time: string) => new Date(time + 'Z').toISOString();
  function act(name: string, args: Record<string, string>) {
    acted.push({ name, arguments: args });
    const id = name === 'create_event' ? 'made' + ++made : args.eventId!;
    if (name === 'delete_event') events.delete(id);
    else
      events.set(id, { title: args.summary!, start: at(args.startTime!), end: at(args.endTime!) });
    return text({ id });
  }
  function call(name: string, args: Record<string, string>, choice?: string) {
    if (name === 'list_events')
      return text({ summary: 'sam@example.com', events: [...events.keys()].map(told) });
    if (name === 'get_event')
      return events.has(args.eventId!)
        ? text(told(args.eventId!))
        : { isError: true, content: [{ type: 'text', text: 'Event not found.' }] };
    if (choice === 'ALLOW_ONCE') return act(name, args);
    if (choice) return { isError: true, content: [{ type: 'text', text: 'UserDeniedAction' }] };
    return {
      resultType: 'input_required',
      requestState: 'asked',
      inputRequests: {
        confirm: {
          method: 'elicitation/create',
          params: {
            message: `Calendar will run **${name}** on your main calendar.`,
            requestedSchema: {
              properties: {
                answer: {
                  type: 'string',
                  title: 'Allow this change?',
                  enum: ['ALLOW_ONCE', 'DENY_ONCE'],
                  enumNames: ['Allow once', 'Deny'],
                },
              },
            },
          },
        },
      },
    };
  }
  const server = await serve((request, body, response) => {
    if (request.method !== 'POST') return answer(response, 405);
    const { id, method, params } = JSON.parse(body.toString()) as {
      id?: number;
      method: string;
      params?: {
        protocolVersion?: string;
        name?: string;
        arguments?: Record<string, string>;
        inputResponses?: { confirm?: { content?: { answer?: string } } };
      };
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
    if (method === 'tools/call')
      result = call(
        params!.name!,
        params!.arguments ?? {},
        params!.inputResponses?.confirm?.content?.answer,
      );
    answer(response, 200, { jsonrpc: '2.0', id, result });
  });
  return { ...server, events, acted };
}
