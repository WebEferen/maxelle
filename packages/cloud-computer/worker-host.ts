/**
 * What the desktop host does for the window, for Maxelle in the cloud. The workspace and the keys
 * live in memory only, and nothing here can reach a screen, a program or an account setting.
 */
type Args = Record<string, unknown>;
export interface LocalService {
  origin: string;
  token: string;
}

const steps = ['sync', 'keep', 'documents', 'documents-keep', 'notify', 'file'].join('|');
const allowed: readonly RegExp[] = [
  new RegExp(`^POST /v1/account/(${steps})$`),
  /^GET \/v1\/(account|accounts|accounts\/limits|integrations|inbox|approvals|social|assistants|local\/models)$/,
  /^POST \/v1\/(assist|models\/reply|models\/list|files)$/,
  // Both only read. What changes something has another path, which stays closed.
  /^POST \/v1\/integrations\/[\w-]{1,64}\/(tools|call)$/,
  /^(GET|DELETE) \/v1\/files\/[\w-]{1,64}$/,
  /^GET \/v1\/files\/[\w-]{1,64}\/look$/,
  /^GET \/v1\/drafts\/[\w-]{1,64}$/,
  /^POST \/v1\/drafts\/[\w-]{1,64}\/stop$/,
  /^(GET|POST|DELETE) \/v1\/hidden\/[\w-]{1,64}$/,
];
export const mayAsk = (method: string, path: string): boolean =>
  allowed.some((one) => one.test(`${method} ${path}`));

const providers = ['openai', 'gemini'] as const;
const withKey = ['/v1/assist', '/v1/models/reply', '/v1/models/list'];

export function workerHost(service: LocalService) {
  const store = { revision: 1, workspace: undefined as unknown };
  const keys = new Map<string, string>();
  let running = 0;
  let lastWork = Date.now();

  async function request({ method, path, body }: Args): Promise<unknown> {
    const verb = String(method);
    const address = String(path);
    if (!mayAsk(verb, address)) throw new Error('This is not available in the cloud.');
    const sent: Args = { ...(body as Args | null) };
    const key = keys.get(String(sent.provider));
    if (withKey.includes(address) && key) sent.apiKey = key;
    if (address === '/v1/account/sync')
      sent.apiKeys = Object.fromEntries(providers.map((name) => [name, keys.get(name) ?? null]));
    const works = address === '/v1/assist' || address === '/v1/models/reply';
    if (works) running++;
    try {
      const response = await fetch(service.origin + address, {
        method: verb,
        headers: {
          Authorization: `Bearer ${service.token}`,
          ...(verb === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(verb === 'POST' ? { body: JSON.stringify(sent) } : {}),
      });
      if (response.status === 204) return null;
      const result = (await response.json()) as Args;
      if (!response.ok) {
        const error = result.error as string | { message?: string } | undefined;
        const detail = typeof error === 'string' ? error : error?.message;
        throw new Error(`${detail ?? 'The request failed.'} (${response.status})`);
      }
      if (address === '/v1/account/sync' && result.apiKeys) {
        for (const [name, value] of Object.entries(result.apiKeys))
          if (typeof value === 'string') keys.set(name, value);
          else keys.delete(name);
        delete result.apiKeys;
        result.keysChanged = true;
      }
      return result;
    } finally {
      if (works) {
        running--;
        lastWork = Date.now();
      }
    }
  }

  const commands: Record<string, (args: Args) => unknown> = {
    runtime_request: request,
    load_workspace: () => store,
    save_workspace({ workspace, expectedRevision }) {
      if (expectedRevision !== store.revision) throw new Error('revision_conflict');
      store.workspace = workspace;
      return { revision: ++store.revision };
    },
    provider_status: () => ({ hasKey: keys.has('openai'), hasGeminiKey: keys.has('gemini') }),
    // Notifications reach the phone through the service, never from here.
    notify_reminder: () => false,
    request_notifications: () => 'denied',
    permission_status: () => ({ platform: 'linux', permissions: [] }),
    voice_on_device: () => false,
    app_version: () => '0.0.0',
    update_check: () => ({ current: '0.0.0', version: '', notes: '', installs: false }),
    web_view_state: () => ({ tabs: [], shown: 0 }),
    web_view_picture: () => '',
    meeting_lines: () => [],
  };
  const refused =
    /^(open_link|set_api_key|forget_api_key|project_|voice_|meeting_start|web_view_do)/;

  return {
    /** Asks the runtime past the window. */
    request,
    hasKey: (name: string) => keys.has(name),
    get workspace() {
      return store.workspace;
    },
    /** Set once, before the window opens. */
    set workspace(first: unknown) {
      store.workspace = first;
    },
    /** When a model last wrote. Now, while one does. */
    lastWork: () => (running ? Date.now() : lastWork),
    async invoke(command: string, args: Args = {}): Promise<unknown> {
      const run = commands[command];
      if (run) return run(args);
      if (refused.test(command)) throw new Error('This is not available in the cloud.');
      return null;
    },
  };
}
export type WorkerHost = ReturnType<typeof workerHost>;
