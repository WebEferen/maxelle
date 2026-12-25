import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isObject, type AppleApp, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';
import type { McpConnection } from './mcp.js';

export type ScriptRunner = (script: string, args: string[], signal: AbortSignal) => Promise<string>;

const run = promisify(execFile);
export const runScript = async (
  script: string,
  args: string[],
  signal: AbortSignal,
  maxBuffer = 256 * 1024,
): Promise<string> => {
  const { stdout } = await run(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', script, '--', ...args],
    { signal, timeout: 60000, maxBuffer },
  );
  return stdout;
};

// Scripts are constants. Caller values reach them only as the JSON in argv[0].
const MAIN = String.raw`
function run(argv) {
  return JSON.stringify(main(JSON.parse(argv[0])));
}
function str(value) {
  return value && value.js ? String(value.js) : '';
}
function list(array) {
  const out = [];
  for (let i = 0; i < array.count; i++) out.push(array.objectAtIndex(i));
  return out;
}
function waitFor(done) {
  const end = Date.now() + 45000;
  while (!done() && Date.now() < end)
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  return done();
}
`;

const EVENTKIT = String.raw`
ObjC.import('EventKit');
function access(type) {
  const status = () => Number($.EKEventStore.authorizationStatusForEntityType(type));
  if (status() === 0) {
    const asking = $.EKEventStore.alloc.init;
    if (asking.respondsToSelector('requestFullAccessToEventsWithCompletion:')) {
      if (type === 0) asking.requestFullAccessToEventsWithCompletion(function () {});
      else asking.requestFullAccessToRemindersWithCompletion(function () {});
    } else asking.requestAccessToEntityTypeCompletion(type, function () {});
    waitFor(() => status() !== 0);
  }
  return status() === 3 ? $.EKEventStore.alloc.init : null;
}
function date(iso) {
  return $.NSDate.dateWithTimeIntervalSince1970(Date.parse(iso) / 1000);
}
function time(value) {
  return new Date(value.timeIntervalSince1970 * 1000);
}
function day(value) {
  const pad = (n) => String(n).padStart(2, '0');
  return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate());
}
`;

const LIST_CALENDARS = String.raw`
function main() {
  const store = access(0);
  if (!store) return { refused: true };
  return {
    data: list(store.calendarsForEntityType(0)).map((c) => ({
      title: str(c.title),
      account: str(c.source.title),
    })),
  };
}
`;

const LIST_EVENTS = String.raw`
function main(input) {
  const store = access(0);
  if (!store) return { refused: true };
  const predicate = store.predicateForEventsWithStartDateEndDateCalendars(
    date(input.from), date(input.to), $());
  const query = input.query.toLowerCase();
  const events = list(store.eventsMatchingPredicate(predicate))
    .map((e) => {
      const allDay = Boolean(e.allDay);
      const start = time(e.startDate);
      const end = time(e.endDate);
      return {
        at: start.getTime(),
        title: str(e.title).slice(0, 200),
        start: allDay ? day(start) : start.toISOString(),
        end: allDay ? day(end) : end.toISOString(),
        allDay: allDay,
        calendar: str(e.calendar.title),
        account: str(e.calendar.source.title),
        location: str(e.location).slice(0, 200),
        notes: str(e.notes),
      };
    })
    .filter((e) => !query || [e.title, e.location, e.notes].join('\n').toLowerCase().includes(query))
    .sort((a, b) => a.at - b.at);
  return {
    data: {
      events: events.slice(0, 150).map(({ at, ...e }) => ({ ...e, notes: e.notes.slice(0, 200) })),
      truncated: events.length > 150,
    },
  };
}
`;

const ADD_EVENT = String.raw`
function main(input) {
  const store = access(0);
  if (!store) return { refused: true };
  const event = $.EKEvent.eventWithEventStore(store);
  event.title = $(input.title);
  event.startDate = date(input.start);
  event.endDate = date(input.end);
  if (input.place) event.location = $(input.place);
  if (input.about) event.notes = $(input.about);
  event.calendar = store.defaultCalendarForNewEvents;
  if (!store.saveEventSpanCommitError(event, 0, true, $())) return { error: 'Calendar did not save the event.' };
  return { data: { calendar: str(event.calendar.title) } };
}
`;

// Only the person's own click may bring up the question of macOS, never a timer.
const UNASKED = String.raw`
  if (!input.ask && Number($.EKEventStore.authorizationStatusForEntityType(0)) === 0)
    return { unasked: true };
  const store = access(0);
  if (!store) return { refused: true };
`;

const SYNC_READ =
  String.raw`
function main(input) {` +
  UNASKED +
  String.raw`
  const predicate = store.predicateForEventsWithStartDateEndDateCalendars(
    date(input.from), date(input.to), $());
  const call = /https:\/\/[^\s<>"]*(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com)\/[^\s<>"]*/;
  const events = list(store.eventsMatchingPredicate(predicate))
    .filter((e) => Number(e.status) !== 3)
    .map((e) => {
      const allDay = Boolean(e.allDay);
      const start = time(e.startDate);
      const end = time(e.endDate);
      const url = e.URL && !e.URL.isNil() ? str(e.URL.absoluteString) : '';
      const found = call.exec([url, str(e.location), str(e.notes)].join(' '));
      return {
        uid: str(e.calendarItemExternalIdentifier),
        eid: str(e.eventIdentifier),
        title: str(e.title).slice(0, 200),
        start: start.getTime(),
        end: end.getTime(),
        allDay: allDay,
        firstDay: day(start),
        lastDay: day(new Date(end.getTime() - 1000)),
        calendar: str(e.calendar.title).slice(0, 60),
        place: str(e.location).slice(0, 150),
        link: found ? found[0].slice(0, 500) : '',
      };
    })
    .sort((a, b) => a.start - b.start);
  return { data: { events: events.slice(0, 1000) } };
}
`;

// Changes and removes only the events whose ids this computer noted when it made them.
const SYNC_WRITE =
  String.raw`
function main(input) {` +
  UNASKED +
  String.raw`
  const alive = (item) => item && !item.isNil();
  function find(op) {
    const own = op.eid ? store.eventWithIdentifier($(op.eid)) : null;
    if (alive(own)) return own;
    if (!op.uid) return null;
    const same = store.calendarItemsWithExternalIdentifier($(op.uid));
    return alive(same) && same.count === 1 ? same.objectAtIndex(0) : null;
  }
  const made = (op, event) => ({
    key: op.key,
    uid: str(event.calendarItemExternalIdentifier),
    eid: str(event.eventIdentifier),
  });
  function there(op) {
    const near = store.predicateForEventsWithStartDateEndDateCalendars(
      date(op.start), date(op.end), $());
    return list(store.eventsMatchingPredicate(near)).some(
      (e) =>
        !e.allDay &&
        str(e.title) === op.title &&
        time(e.startDate).getTime() === Date.parse(op.start) &&
        time(e.endDate).getTime() === Date.parse(op.end));
  }
  const results = input.ops.map((op) => {
    const event = op.op === 'add' ? $.EKEvent.eventWithEventStore(store) : find(op);
    if (op.op === 'add') {
      // One that is there already is somebody else's and stays untouched.
      if (there(op)) return { key: op.key, foreign: true };
      event.calendar = store.defaultCalendarForNewEvents;
    } else if (!event) return { key: op.key, gone: true };
    else if (event.hasRecurrenceRules) return { key: op.key, foreign: true };
    // Changed by the person since it was written: theirs stays until they say otherwise.
    if (op.op === 'update' && op.was) {
      const found = [str(event.title), time(event.startDate).getTime(), time(event.endDate).getTime()];
      if (found[0] !== op.was.title || found[1] !== Date.parse(op.was.start) ||
          found[2] !== Date.parse(op.was.end))
        return { key: op.key, changed: { title: found[0], start: found[1], end: found[2] } };
    }
    if (op.op === 'remove')
      return store.removeEventSpanCommitError(event, 0, true, $())
        ? { key: op.key, gone: true }
        : { key: op.key, failed: true };
    event.title = $(op.title);
    event.startDate = date(op.start);
    event.endDate = date(op.end);
    return store.saveEventSpanCommitError(event, 0, true, $())
      ? made(op, event)
      : { key: op.key, failed: true };
  });
  return { data: { results: results } };
}
`;

export const calendarScripts = {
  read: MAIN + EVENTKIT + SYNC_READ,
  write: MAIN + EVENTKIT + SYNC_WRITE,
};

const LIST_LISTS = String.raw`
function main() {
  const store = access(1);
  if (!store) return { refused: true };
  return {
    data: list(store.calendarsForEntityType(1)).map((c) => ({
      title: str(c.title),
      account: str(c.source.title),
    })),
  };
}
`;

const LIST_REMINDERS = String.raw`
function main(input) {
  const store = access(1);
  if (!store) return { refused: true };
  let lists = $();
  if (input.list) {
    const wanted = list(store.calendarsForEntityType(1)).filter((c) => str(c.title) === input.list);
    if (!wanted.length) return { error: 'No list with that name.' };
    lists = $(wanted);
  }
  const before = input.dueBefore ? Date.parse(input.dueBefore) : 0;
  const predicate = input.completed
    ? store.predicateForCompletedRemindersWithCompletionDateStartingEndingCalendars($(), $(), lists)
    : store.predicateForIncompleteRemindersWithDueDateStartingEndingCalendars(
        $(), before ? date(input.dueBefore) : $(), lists);
  let found;
  store.fetchRemindersMatchingPredicateCompletion(predicate, function (items) {
    found = items;
  });
  if (!waitFor(() => found !== undefined)) return { error: 'Reminders took too long to answer.' };
  const calendar = $.NSCalendar.currentCalendar;
  const reminders = list(found)
    .map((r) => {
      const parts = r.dueDateComponents;
      const due = parts && !parts.isNil() ? calendar.dateFromComponents(parts) : null;
      return {
        at: due && !due.isNil() ? time(due).getTime() : null,
        title: str(r.title).slice(0, 200),
        list: str(r.calendar.title),
        completed: Boolean(r.completed),
        notes: str(r.notes).slice(0, 200),
      };
    })
    .filter((r) => !before || (r.at !== null && r.at <= before))
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  return {
    data: reminders
      .slice(0, input.limit)
      .map(({ at, ...r }) => ({ ...r, due: at === null ? null : new Date(at).toISOString() })),
  };
}
`;

const SEARCH_NOTES = String.raw`
function main(input) {
  const notes = Application('Notes');
  const found = notes.notes.whose({
    _and: [
      { passwordProtected: false },
      { _or: [{ name: { _contains: input.query } }, { plaintext: { _contains: input.query } }] },
    ],
  });
  const ids = found.id();
  const names = found.name();
  const dates = found.modificationDate();
  const newest = ids
    .map((_, i) => i)
    .sort((a, b) => dates[b].getTime() - dates[a].getTime())
    .slice(0, input.limit);
  return {
    data: newest.map((i) => {
      const note = notes.notes.byId(ids[i]);
      const text = note.plaintext();
      const at = Math.max(0, text.toLowerCase().indexOf(input.query.toLowerCase()) - 60);
      return {
        id: ids[i],
        name: names[i].slice(0, 200),
        folder: note.container().name(),
        modified: dates[i].toISOString(),
        excerpt: text.slice(at, at + 200).replace(/\s+/g, ' ').trim(),
      };
    }),
  };
}
`;

const READ_NOTE = String.raw`
function main(input) {
  const note = Application('Notes').notes.byId(input.id);
  if (note.passwordProtected()) return { error: 'That note is locked.' };
  const text = note.plaintext();
  return {
    data: {
      name: note.name(),
      folder: note.container().name(),
      modified: note.modificationDate().toISOString(),
      text: text.slice(0, 20000),
      truncated: text.length > 20000,
    },
  };
}
`;

const LIST_MAILBOXES = String.raw`
function main() {
  const accounts = Application('Mail').accounts();
  return {
    data: accounts.flatMap((account) => {
      const name = account.name();
      const unread = account.mailboxes.unreadCount();
      return account.mailboxes
        .name()
        .map((mailbox, i) => ({ account: name, mailbox: mailbox, unread: unread[i] }));
    }),
  };
}
`;

// JXA has no range specifiers, so the bulk reads of "messages 1 thru n" are AppleScript.
const SEARCH_MAIL = String.raw`
ObjC.import('Foundation');
const SOURCE = [
  'tell application "Mail"',
  'set out to {}',
  'repeat with acct in accounts',
  'try',
  'set box to mailbox "INBOX" of acct',
  'set n to count of messages of box',
  'if n > 300 then set n to 300',
  'if n > 0 then set end of out to {name of acct, name of box, id of messages 1 thru n of box, subject of messages 1 thru n of box, sender of messages 1 thru n of box, date received of messages 1 thru n of box, read status of messages 1 thru n of box}',
  'end try',
  'end repeat',
  'return out',
  'end tell',
].join('\n');
function items(descriptor) {
  const out = [];
  for (let i = 1; i <= descriptor.numberOfItems; i++) out.push(descriptor.descriptorAtIndex(i));
  return out;
}
function inboxes() {
  const failure = Ref();
  const result = $.NSAppleScript.alloc.initWithSource(SOURCE).executeAndReturnError(failure);
  if (!result || result.isNil()) {
    const info = ObjC.deepUnwrap(failure[0]) || {};
    throw new Error('Mail failed (' + info.NSAppleScriptErrorNumber + ')');
  }
  return items(result).flatMap((box) => {
    const [account, mailbox, ids, subjects, senders, dates, reads] = items(box);
    const subject = items(subjects);
    const sender = items(senders);
    const received = items(dates);
    const read = items(reads);
    return items(ids).map((id, i) => ({
      id: String(id.int32Value),
      subject: str(subject[i].stringValue),
      sender: str(sender[i].stringValue),
      at: received[i].dateValue.timeIntervalSince1970 * 1000,
      read: Boolean(read[i].booleanValue),
      mailbox: str(mailbox.stringValue),
      account: str(account.stringValue),
    }));
  });
}
function main(input) {
  const query = input.query.toLowerCase();
  const from = input.from.toLowerCase();
  const since = input.since ? Date.parse(input.since) : 0;
  return {
    data: inboxes()
      .filter(
        (m) =>
          (!query || (m.subject + '\n' + m.sender).toLowerCase().includes(query)) &&
          (!from || m.sender.toLowerCase().includes(from)) &&
          (input.unread === null || m.read !== input.unread) &&
          (!since || m.at >= since),
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, input.limit)
      .map(({ at, ...m }) => ({
        ...m,
        subject: m.subject.slice(0, 300),
        date: new Date(at).toISOString(),
      })),
  };
}
`;

const READ_MAIL = String.raw`
function main(input) {
  for (const account of Application('Mail').accounts()) {
    let found;
    try {
      found = account.mailboxes.byName('INBOX').messages.whose({ id: Number(input.id) })();
    } catch (error) {
      if (error.errorNumber === -1743) throw error;
      continue;
    }
    if (!found.length) continue;
    const message = found[0];
    const text = message.content();
    return {
      data: {
        subject: message.subject(),
        sender: message.sender(),
        date: message.dateReceived().toISOString(),
        account: account.name(),
        text: text.slice(0, 20000),
        truncated: text.length > 20000,
      },
    };
  }
  return { error: 'That message was not found in an inbox.' };
}
`;

// The message opens in Mail, so the person reads it there and sends it.
const WRITE_MAIL = String.raw`
function main(input) {
  const mail = Application('Mail');
  const message = mail.OutgoingMessage({
    subject: input.subject,
    content: input.body + '\n',
    visible: true,
  });
  mail.outgoingMessages.push(message);
  for (const address of input.to) message.toRecipients.push(mail.ToRecipient({ address: address }));
  for (const address of input.cc) message.ccRecipients.push(mail.CcRecipient({ address: address }));
  mail.activate();
  return { data: { opened: true } };
}
`;

const SEARCH_CONTACTS = String.raw`
ObjC.import('Contacts');
function main(input) {
  const status = () => Number($.CNContactStore.authorizationStatusForEntityType(0));
  if (status() === 0) {
    $.CNContactStore.alloc.init.requestAccessForEntityTypeCompletionHandler(0, function () {});
    waitFor(() => status() !== 0);
  }
  if (status() !== 3) return { refused: true };
  const store = $.CNContactStore.alloc.init;
  const predicate = input.query.includes('@')
    ? $.CNContact.predicateForContactsMatchingEmailAddress(input.query)
    : $.CNContact.predicateForContactsMatchingName(input.query);
  const keys = $(['givenName', 'familyName', 'organizationName', 'emailAddresses', 'phoneNumbers']);
  const found = store.unifiedContactsMatchingPredicateKeysToFetchError(predicate, keys, $());
  if (!found || found.isNil()) return { error: 'Could not read Contacts.' };
  return {
    data: list(found)
      .slice(0, input.limit)
      .map((c) => ({
        name: (str(c.givenName) + ' ' + str(c.familyName)).trim(),
        organisation: str(c.organizationName),
        emails: list(c.emailAddresses).map((e) => str(e.value)),
        phones: list(c.phoneNumbers).map((p) => str(p.value.stringValue)),
      })),
  };
}
`;

function invalid(message: string): never {
  throw new ApiError(400, message);
}

function text(args: JsonObject, key: string, max = 200): string {
  const value = args[key] ?? '';
  if (typeof value !== 'string') invalid(`${key} must be text.`);
  return value.replaceAll('\0', '').trim().slice(0, max);
}

function required(args: JsonObject, key: string): string {
  return text(args, key) || invalid(`${key} is required.`);
}

function limit(args: JsonObject): number {
  const value = args.limit ?? 20;
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid('limit must be a number.');
  return Math.min(50, Math.max(1, Math.trunc(value)));
}

function flag(args: JsonObject, key: string): boolean | null {
  const value = args[key] ?? null;
  if (value !== null && typeof value !== 'boolean') invalid(`${key} must be true or false.`);
  return value;
}

const ISO = /^(\d{4})-(\d\d)-(\d\d)(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/;

// A date without a time means the local day, and as an end it includes that whole day.
function instant(args: JsonObject, key: string, end = false): string {
  const value = text(args, key, 40);
  if (!value) return '';
  const match = ISO.exec(value);
  const [year, month, date] = [Number(match?.[1]), Number(match?.[2]), Number(match?.[3])];
  const real = new Date(Date.UTC(year, month - 1, date));
  const parsed =
    match && real.getUTCMonth() === month - 1 && real.getUTCDate() === date
      ? match[4]
        ? new Date(value)
        : new Date(year, month - 1, date + (end ? 1 : 0))
      : undefined;
  if (!parsed || Number.isNaN(parsed.getTime()))
    invalid(`${key} must be an ISO date such as 2026-03-31.`);
  return parsed.toISOString();
}

interface Tool {
  name: string;
  description: string;
  properties: Record<string, 'string' | 'number' | 'boolean'>;
  required?: string[];
  script: string;
  input: (args: JsonObject) => JsonObject;
  /** Changes something, so it runs only as an approved act. */
  writes?: true;
}

const none = () => ({});

const apps: Record<AppleApp, { label: string; refusal: string; tools: Tool[] }> = {
  calendar: {
    label: 'Calendar',
    refusal:
      'Allow Maxelle to read your calendars in System Settings, Privacy & Security, Calendars.',
    tools: [
      {
        name: 'list_calendars',
        description: 'List the calendars on this Mac.',
        properties: {},
        script: EVENTKIT + LIST_CALENDARS,
        input: none,
      },
      {
        name: 'list_events',
        description: 'List events between two ISO dates, at most 92 days apart.',
        properties: { from: 'string', to: 'string', query: 'string' },
        required: ['from', 'to'],
        script: EVENTKIT + LIST_EVENTS,
        input(args) {
          const from = instant(args, 'from');
          const to = instant(args, 'to', true);
          if (!from || !to) invalid('from and to are required.');
          const span = Date.parse(to) - Date.parse(from);
          if (span <= 0) invalid('to must be after from.');
          // The extra hour covers a daylight saving change.
          if (span > (92 * 24 + 1) * 3600000) invalid('Ask for at most 92 days at a time.');
          return { from, to, query: text(args, 'query') };
        },
      },
      {
        name: 'add_event',
        description: 'Add an event to the default calendar.',
        properties: {
          title: 'string',
          start: 'string',
          end: 'string',
          place: 'string',
          about: 'string',
        },
        required: ['title', 'start', 'end'],
        writes: true,
        script: EVENTKIT + ADD_EVENT,
        input: (args) => ({
          title: required(args, 'title'),
          start: instant(args, 'start') || invalid('start is required.'),
          end: instant(args, 'end') || invalid('end is required.'),
          place: text(args, 'place', 300),
          about: text(args, 'about', 4000),
        }),
      },
    ],
  },
  reminders: {
    label: 'Reminders',
    refusal:
      'Allow Maxelle to read your reminders in System Settings, Privacy & Security, Reminders.',
    tools: [
      {
        name: 'list_lists',
        description: 'List the reminder lists on this Mac.',
        properties: {},
        script: EVENTKIT + LIST_LISTS,
        input: none,
      },
      {
        name: 'list_reminders',
        description: 'List reminders, open ones unless completed is true.',
        properties: { list: 'string', completed: 'boolean', dueBefore: 'string', limit: 'number' },
        script: EVENTKIT + LIST_REMINDERS,
        input: (args) => ({
          list: text(args, 'list'),
          completed: flag(args, 'completed') ?? false,
          dueBefore: instant(args, 'dueBefore', true),
          limit: limit(args),
        }),
      },
    ],
  },
  notes: {
    label: 'Notes',
    refusal: 'Allow Maxelle to read your notes in System Settings, Privacy & Security, Automation.',
    tools: [
      {
        name: 'search_notes',
        description: 'Search note titles and text. Locked notes are skipped.',
        properties: { query: 'string', limit: 'number' },
        required: ['query'],
        script: SEARCH_NOTES,
        input: (args) => ({ query: required(args, 'query'), limit: limit(args) }),
      },
      {
        name: 'read_note',
        description: 'Read one note as plain text, by the id from search_notes.',
        properties: { id: 'string' },
        required: ['id'],
        script: READ_NOTE,
        input(args) {
          const id = required(args, 'id');
          return { id };
        },
      },
    ],
  },
  mail: {
    label: 'Mail',
    refusal: 'Allow Maxelle to read your mail in System Settings, Privacy & Security, Automation.',
    tools: [
      {
        name: 'list_mailboxes',
        description: 'List mail accounts, mailboxes and unread counts.',
        properties: {},
        script: LIST_MAILBOXES,
        input: none,
      },
      {
        name: 'search_mail',
        description:
          'Search the newest 300 messages of each inbox by subject or sender. Message bodies are not searched.',
        properties: {
          query: 'string',
          from: 'string',
          unread: 'boolean',
          since: 'string',
          limit: 'number',
        },
        script: SEARCH_MAIL,
        input: (args) => ({
          query: text(args, 'query'),
          from: text(args, 'from'),
          unread: flag(args, 'unread'),
          since: instant(args, 'since'),
          limit: limit(args),
        }),
      },
      {
        name: 'read_mail',
        description: 'Read one inbox message as plain text, by the id from search_mail.',
        properties: { id: 'string' },
        required: ['id'],
        script: READ_MAIL,
        input(args) {
          const id = required(args, 'id');
          if (!/^\d{1,12}$/.test(id)) invalid('id must come from search_mail.');
          return { id };
        },
      },
      {
        name: 'write_mail',
        description: 'Open a new message in Mail, ready to be sent by the person.',
        properties: { to: 'string', cc: 'string', subject: 'string', body: 'string' },
        required: ['body'],
        writes: true,
        script: WRITE_MAIL,
        input: (args) => ({
          to: text(args, 'to', 6000).split('\n').filter(Boolean),
          cc: text(args, 'cc', 6000).split('\n').filter(Boolean),
          subject: text(args, 'subject', 300),
          body: text(args, 'body', 20_000),
        }),
      },
    ],
  },
  contacts: {
    label: 'Contacts',
    refusal:
      'Allow Maxelle to read your contacts in System Settings, Privacy & Security, Contacts.',
    tools: [
      {
        name: 'search_contacts',
        description: 'Find contacts by name or full email address.',
        properties: { query: 'string', limit: 'number' },
        required: ['query'],
        script: SEARCH_CONTACTS,
        input: (args) => ({ query: required(args, 'query'), limit: limit(args) }),
      },
    ],
  },
};

function reply(value: unknown, isError = false) {
  return {
    ...(isError ? { isError } : {}),
    content: [{ type: 'text', text: isError ? String(value) : JSON.stringify(value) }],
  };
}

function failure(error: unknown, label: string, refusal: string): string {
  if (error instanceof ApiError) return error.message;
  const { stderr, killed, code, name } = isObject(error) ? error : ({} as JsonObject);
  const detail = typeof stderr === 'string' ? stderr : '';
  if (/\(-174[34]\)/.test(detail)) return refusal;
  if (detail.includes('(-1728)')) return 'That item was not found.';
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    return 'The answer is too large. Ask for less at a time.';
  if (killed === true || name === 'AbortError') return `${label} took too long to answer.`;
  return `Could not read ${label}.`;
}

export function openAppleApp(app: AppleApp, runner: ScriptRunner = runScript): McpConnection {
  if (process.platform !== 'darwin') throw new ApiError(400, 'This works on a Mac.');
  const { label, refusal, tools } = apps[app];
  const closed = new AbortController();
  return {
    listTools: async () => ({
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: {
          type: 'object',
          properties: Object.fromEntries(
            Object.entries(tool.properties).map(([key, type]) => [key, { type }]),
          ),
          required: tool.required ?? [],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: !tool.writes },
      })),
    }),
    async callTool({ name, arguments: args }, _schema, { signal }) {
      try {
        const tool = tools.find((t) => t.name === name) ?? invalid('Unknown tool.');
        const output = await runner(
          MAIN + tool.script,
          [JSON.stringify(tool.input(args))],
          AbortSignal.any([signal, closed.signal]),
        );
        const result: unknown = JSON.parse(output);
        if (!isObject(result)) return reply(`Could not read ${label}.`, true);
        if (result.refused) return reply(refusal, true);
        if (typeof result.error === 'string') return reply(result.error, true);
        return reply(result.data);
      } catch (error) {
        return reply(failure(error, label, refusal), true);
      }
    },
    close: async () => closed.abort(),
  };
}
