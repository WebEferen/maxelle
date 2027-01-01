/**
 * The desktop host of Tauri, replaced for every test. `host.test.ts` compares these commands with
 * the ones in main.rs, so a new command has to be answered here too.
 */
import { routeListed } from './routes.js';
import type { Runtime } from './runtime.js';

type Args = Record<string, unknown>;

export function fakeHost(runtime: Runtime, saved: { workspace: unknown; key?: string }) {
  const store = { revision: saved.workspace ? 1 : 0, workspace: saved.workspace };
  const keys = new Map<string, string>(saved.key ? [['openai', saved.key]] : []);
  const links: string[] = [];
  /** What the person picks in the folder dialog. Empty when they close it. */
  const dialog = { folder: '' };
  const calls: string[] = [];
  const nothing = () => null;

  /** What runtime.rs does: adds the saved keys, and never lets one reach the window. */
  async function request({ method, path, body }: Args): Promise<unknown> {
    calls.push(`${method} ${path}`);
    if (!routeListed(String(method), String(path)))
      throw new Error('Unsupported integration route.');
    let sent = body as Args | null;
    if (method === 'POST') {
      sent = { ...sent };
      if (
        [
          '/v1/assist',
          '/v1/models/reply',
          '/v1/models/list',
          '/v1/control',
          '/v1/project/reply',
          '/v1/code/review',
          '/v1/code/pull-read',
          '/v1/code/reply-draft',
        ].includes(String(path))
      ) {
        const key = keys.get(String(sent.provider));
        if (key) sent.apiKey = key;
      }
      if (path === '/v1/account/sync')
        sent.apiKeys = { openai: keys.get('openai') ?? null, gemini: keys.get('gemini') ?? null };
    }
    const response = await fetch(runtime.origin + path, {
      method: String(method),
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        ...(sent ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(sent ? { body: JSON.stringify(sent) } : {}),
    });
    if (response.status === 204) return null;
    const result = (await response.json()) as Args;
    if (!response.ok) {
      const error = result.error as string | { message?: string } | undefined;
      const detail = typeof error === 'string' ? error : error?.message;
      throw new Error(`${detail ?? 'The integration request failed.'} (${response.status})`);
    }
    if (path === '/v1/account/sync' && result.apiKeys) {
      for (const [provider, key] of Object.entries(result.apiKeys))
        if (typeof key === 'string') keys.set(provider, key);
        else keys.delete(provider);
      delete result.apiKeys;
      result.keysChanged = true;
    }
    return result;
  }

  type Line = { seq: number };
  const lines = new Map<string, Line[]>();
  const commands: Record<string, (args: Args) => unknown> = {
    runtime_request: request,
    load_workspace: () => store,
    save_workspace({ workspace, expectedRevision }) {
      if (expectedRevision !== store.revision) throw new Error('revision_conflict');
      store.workspace = workspace;
      return { revision: ++store.revision };
    },
    notify_reminder: () => true,
    request_notifications: () => 'granted',
    unread_badge: nothing,
    provider_status: () => ({ hasKey: keys.has('openai'), hasGeminiKey: keys.has('gemini') }),
    set_api_key: ({ provider, key }) => (keys.set(String(provider), String(key)), null),
    forget_api_key: ({ provider }) => (keys.delete(String(provider)), null),
    voice_start: () => ({ maxSeconds: 45 }),
    voice_stop: () => ({ durationMs: 2000 }),
    voice_discard: nothing,
    voice_transcribe: () => 'Spoken words.',
    voice_on_device: () => false,
    voice_level: () => ({ level: 0, seconds: 0 }),
    voice_stream_start: nothing,
    voice_stream_take: () => ({ audio: '', level: 0 }),
    permission_status: () => ({ platform: 'macos', permissions: [] }),
    permission_request: nothing,
    guide_drag: nothing,
    guide_close: nothing,
    permission_open: nothing,
    app_reopen: nothing,
    open_link: ({ url }) => (links.push(String(url)), null),
    project_add_folder: ({ room }) =>
      dialog.folder
        ? request({
            method: 'POST',
            path: '/v1/project/folder',
            body: { room, path: dialog.folder },
          })
        : null,
    code_add_folder: ({ project }) =>
      dialog.folder
        ? request({
            method: 'POST',
            path: '/v1/code/folder',
            body: { project, path: dialog.folder },
          })
        : null,
    app_version: () => '0.0.0',
    update_check: () => ({ current: '0.0.0', version: '', notes: '', installs: false }),
    update_download: nothing,
    update_install: nothing,
    control_banner: nothing,
    control_banner_state: () => null,
    control_banner_answer: nothing,
    focus_state: nothing,
    focus_current: () => null,
    focus_layout: nothing,
    focus_say: nothing,
    focus_act: nothing,
    focus_rest: nothing,
    focus_menu: nothing,
    focus_veil: nothing,
    web_view_state: () => ({ tabs: [], shown: 0 }),
    web_view_place: nothing,
    web_view_do: nothing,
    web_view_picture: () => '',
    web_view_forget: nothing,
    meeting_start: nothing,
    meeting_pause: nothing,
    meeting_resume: nothing,
    meeting_stop: nothing,
    meeting_state: () => null,
    meeting_lines: ({ id, after }) =>
      (lines.get(String(id)) ?? []).filter((line) => line.seq > Number(after)),
    meeting_keep: ({ id, lines: kept }) => {
      const known = lines.get(String(id)) ?? [];
      const fresh = (kept as Line[]).filter((line) => !known.some(({ seq }) => seq === line.seq));
      lines.set(String(id), [...known, ...fresh]);
      return null;
    },
    meeting_forget: ({ id }) => (lines.delete(String(id)), null),
  };

  return {
    commands,
    keys,
    links,
    dialog,
    /** Every request the window made to the runtime, as `METHOD /path`. */
    calls,
    get workspace() {
      return store.workspace;
    },
    async invoke(command: string, args: Args = {}) {
      const run = commands[command];
      if (!run) throw new Error(`The test host has no command ${command}.`);
      return run(args);
    },
  };
}
export type FakeHost = ReturnType<typeof fakeHost>;
