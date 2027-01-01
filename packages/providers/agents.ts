import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, delimiter, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import type { SDKMessage, SDKUserMessage, query } from '@anthropic-ai/claude-agent-sdk';
import type {
  CodexOptions,
  Input,
  ThreadEvent,
  ThreadOptions,
  TurnOptions,
} from '@openai/codex-sdk';

import { localCodex } from './local-codex.js';
import { picturesIn, thinkingAloud, type ModelAdapter, type ModelMessage } from './registry.js';

// The adapter uses only result events and single-turn text. Keeping the ports
// this narrow also lets tests supply protocol fixtures without running a CLI.
type SdkResult = Extract<SDKMessage, { type: 'result' }>;
type SdkSaid = Extract<SDKMessage, { type: 'assistant' }>;
type SdkPart = Extract<SDKMessage, { type: 'stream_event' }>;
type ClaudeEvent =
  | Pick<Exclude<SDKMessage, SdkResult | SdkPart | SdkSaid>, 'type'>
  | (Pick<SdkSaid, 'type'> & { message: { content: SdkSaid['message']['content'] } })
  | Pick<SdkPart, 'type' | 'event'>
  | (Pick<
      Extract<SdkResult, { subtype: 'success' }>,
      'type' | 'subtype' | 'is_error' | 'result'
    > & {
      usage?: SdkResult['usage'];
    })
  | (Pick<Exclude<SdkResult, { subtype: 'success' }>, 'type' | 'subtype' | 'is_error'> & {
      usage?: SdkResult['usage'];
    });
type ClaudeRequest = Parameters<typeof query>[0];
export type ClaudeQuery = (request: ClaudeRequest) => AsyncIterable<ClaudeEvent>;
type ClaudeLoader = () => Promise<{ query: ClaudeQuery }>;

interface TextThread {
  runStreamed(prompt: Input, options: TurnOptions): Promise<{ events: AsyncIterable<ThreadEvent> }>;
}
type CodexLoader = () => Promise<{
  Codex: new (options: CodexOptions) => { startThread(options: ThreadOptions): TextThread };
}>;

function childEnvironment(dir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of [
    'PATH',
    'Path',
    'SystemRoot',
    'WINDIR',
    'PATHEXT',
    'LANG',
    'LC_ALL',
    'COMSPEC',
  ]) {
    const value = process.env[k];
    if (value) env[k] = value;
  }
  return {
    ...env,
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: dir,
    LOCALAPPDATA: dir,
    TMPDIR: join(dir, 'scratch'),
    TMP: join(dir, 'scratch'),
    TEMP: join(dir, 'scratch'),
  };
}

async function isolatedTurn(run: (root: string, work: string) => Promise<string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'maxelle-model-'));
  try {
    const work = join(root, 'work');
    await Promise.all([mkdir(work), mkdir(join(root, 'scratch')), mkdir(join(root, 'codex'))]);
    return await run(root, work);
  } finally {
    await rm(root, { force: true, recursive: true, maxRetries: 3, retryDelay: 100 });
  }
}

/** A CLI the person installed and signed in to on their own, with what it needs to start. */
export interface LocalProgram {
  file: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** Profiles created by a sign-in on the vendor's own page. Tokens stay with the vendor CLI. */
export interface SignedInProfiles {
  profile(provider: 'codex-sdk' | 'claude-sdk'): Promise<string | undefined>;
  program?(provider: 'codex-sdk' | 'claude-sdk'): Promise<LocalProgram | undefined>;
  withCodex<T>(run: (home: string) => Promise<T>): Promise<T>;
  environment(extra: Record<string, string>): Record<string, string>;
  codexStore: string;
}

/** The CLIs report a spent limit, and when it resets, only in their message. */
export function limitError(message: string): Error | undefined {
  if (!/usage limit|rate limit|credit balance/i.test(message)) return undefined;
  const resets = /try again at ([\w ,:]{4,40})/i.exec(message)?.[1].trim();
  return Object.assign(
    new Error(
      'The provider rate limit or billing limit was reached.' +
        (resets ? ` It resets ${resets}.` : ''),
    ),
    { status: 429 },
  );
}

/** Longest wait for one tool, which includes the person's answer. */
const toolSeconds = 900;
const maxToolTurns = 80;
const webTools = ['WebSearch', 'WebFetch'];
function searchOf(input: unknown): string {
  if (typeof input !== 'object' || input === null) return 'web';
  if ('query' in input && typeof input.query === 'string') return input.query;
  return 'url' in input && typeof input.url === 'string' ? input.url : 'web';
}

function transcript(messages: readonly ModelMessage[]): string {
  // SDK runs are stateless. The workspace holds the canonical speaker history.
  return JSON.stringify(messages.map(({ role, content }) => ({ role, content })));
}
async function* oneMessage(text: string, messages: readonly ModelMessage[]) {
  yield {
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        { type: 'text', text },
        ...picturesIn(messages).flatMap(({ name, data }) => [
          { type: 'text' as const, text: 'Picture from ' + name },
          {
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data },
          },
        ]),
      ],
    },
  } satisfies SDKUserMessage;
}

export function claudeAdapter(
  load: ClaudeLoader = () => import('@anthropic-ai/claude-agent-sdk'),
  profiles?: SignedInProfiles,
): ModelAdapter {
  return {
    id: 'claude-sdk',
    async generate(
      { model, messages, effort },
      { signal, tools, onText, onSearch, onThought, onUsage },
    ) {
      const local = await profiles?.program?.('claude-sdk');
      const signedIn = local ? undefined : await profiles?.profile('claude-sdk');
      const key = process.env.ANTHROPIC_API_KEY;
      if (!local && !signedIn && !key) throw new Error('Sign in to Claude in Settings.');
      const { query } = await load();
      return isolatedTurn(async (root, work) => {
        const abortController = new AbortController();
        const abort = () => abortController.abort();
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        try {
          const text = transcript(tools ? messages.slice(1) : messages);
          const session = query({
            prompt: picturesIn(messages).length ? oneMessage(text, messages) : text,
            options: {
              model,
              ...(tools ? { systemPrompt: messages[0].content } : {}),
              // Claude has no level below low.
              ...(effort ? { effort: effort === 'minimal' ? ('low' as const) : effort } : {}),
              cwd: work,
              tools: onSearch ? webTools : [],
              settingSources: [],
              mcpServers: tools
                ? {
                    maxelle: {
                      type: 'http',
                      url: tools.url,
                      headers: { Authorization: 'Bearer ' + tools.token },
                      alwaysLoad: true,
                    },
                  }
                : {},
              ...(tools
                ? { allowedTools: tools.list.map(({ name }) => 'mcp__maxelle__' + name) }
                : onSearch
                  ? { allowedTools: webTools }
                  : {}),
              strictMcpConfig: true,
              permissionMode: 'dontAsk',
              canUseTool: async () => ({
                behavior: 'deny',
                message: 'Tools are disabled for chat.',
              }),
              maxTurns: tools ? maxToolTurns : onSearch ? 16 : 1,
              persistSession: false,
              ...(onText ? { includePartialMessages: true } : {}),
              // Only asks for the summary. Whether the model thinks stays its own choice.
              ...(onThought ? { extraArgs: { 'thinking-display': 'summarized' } } : {}),
              abortController,
              // Nothing of the person's own setup joins a turn: no skills here, no settings above.
              ...(local ? { pathToClaudeCodeExecutable: local.file, skills: [] } : {}),
              env: {
                ...(local
                  ? {
                      ...local.env,
                      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
                      // The connectors of a claude.ai account are servers of the person too.
                      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
                    }
                  : profiles && signedIn
                    ? profiles.environment({ CLAUDE_CONFIG_DIR: signedIn })
                    : {
                        ...childEnvironment(root),
                        ...(key ? { ANTHROPIC_API_KEY: key } : {}),
                        CLAUDE_CONFIG_DIR: root,
                      }),
                PATH:
                  local?.env.PATH ??
                  [dirname(process.execPath), process.env.PATH ?? ''].join(delimiter),
                // A tool may wait for the person to answer.
                ...(tools ? { MCP_TOOL_TIMEOUT: String(toolSeconds * 1000) } : {}),
              },
            },
          });
          let said = '';
          let aside = '';
          const thoughts = thinkingAloud(onThought);
          for await (const event of session) {
            if (event.type === 'stream_event') {
              const part = event.event;
              if (part.type === 'content_block_delta' && part.delta.type === 'text_delta')
                onText?.((said += part.delta.text));
              else if (part.type === 'content_block_delta' && part.delta.type === 'thinking_delta')
                thoughts.grow(part.delta.thinking);
              else if (
                part.type === 'content_block_start' &&
                part.content_block.type === 'thinking'
              )
                thoughts.part();
              continue;
            }
            if (event.type === 'assistant') {
              for (const part of event.message.content) {
                if (part.type === 'thinking' && !onText) thoughts.add(part.thinking);
                if (part.type === 'text') aside = part.text;
                if (part.type !== 'tool_use') continue;
                if (webTools.includes(part.name)) onSearch?.(searchOf(part.input));
                // Words before a tool are a remark on the way. The last ones are the reply.
                if (tools) thoughts.add(aside);
                aside = '';
              }
              continue;
            }
            if (event.type === 'result') {
              const { usage } = event;
              if (usage)
                onUsage?.(
                  usage.input_tokens +
                    usage.output_tokens +
                    (usage.cache_read_input_tokens ?? 0) +
                    (usage.cache_creation_input_tokens ?? 0),
                );
              if (event.subtype !== 'success' || event.is_error)
                throw (
                  limitError(event.subtype === 'success' ? event.result : '') ??
                  new Error('Claude did not finish this turn.')
                );
              return event.result;
            }
          }
          throw new Error('Claude ended before returning a reply.');
        } finally {
          signal.removeEventListener('abort', abort);
        }
      });
    },
  };
}

export function codexAdapter(
  load: CodexLoader = () => import('@openai/codex-sdk'),
  profiles?: SignedInProfiles,
): ModelAdapter {
  return {
    id: 'codex-sdk',
    async generate(
      { model, messages, effort },
      { apiKey, signal, tools, onSearch, onThought, onUsage },
    ) {
      const local = await profiles?.program?.('codex-sdk');
      const signedIn = local ? undefined : await profiles?.profile('codex-sdk');
      const key = apiKey ?? process.env.CODEX_API_KEY ?? process.env.OPENAI_API_KEY;
      if (!local && !signedIn && !key)
        throw new Error('Sign in with ChatGPT or add an OpenAI API key in Settings.');
      // Codex offers MCP tools only after a search, so naming them saves a wasted turn.
      const found = tools
        ? `\nYour tools are ${tools.list.map(({ name }) => name).join(', ')} from the server "maxelle". Find them with one tool_search call first. Use no other tools.`
        : '';
      const text = transcript(messages) + found;
      const savePictures = (root: string) =>
        Promise.all(
          picturesIn(messages).map(async ({ data }, index) => {
            const path = join(root, 'scratch', `picture-${index}.jpg`);
            await writeFile(path, data, 'base64');
            return path;
          }),
        );
      const reply = async (events: AsyncIterable<ThreadEvent>) => {
        const thoughts = thinkingAloud(onThought);
        let last = '';
        for await (const event of events) {
          if (event.type === 'turn.failed') throw new Error(event.error.message);
          if (event.type === 'turn.completed' && event.usage)
            onUsage?.(event.usage.input_tokens + event.usage.output_tokens);
          if (event.type !== 'item.completed') continue;
          const { item } = event;
          if (item.type === 'web_search') onSearch?.(item.query || 'web');
          if (item.type === 'reasoning') thoughts.add(item.text);
          if (item.type !== 'agent_message') continue;
          thoughts.add(last);
          last = item.text;
        }
        return last;
      };
      const limited = (error: unknown) =>
        limitError(error instanceof Error ? error.message : '') ?? error;
      if (local)
        return isolatedTurn(async (root, work) => {
          try {
            return await reply(
              localCodex(local, {
                model,
                effort,
                prompt: text,
                pictures: await savePictures(root),
                root,
                work,
                signal,
                search: !!onSearch,
                ...(tools ? { tools: { url: tools.url, token: tools.token, toolSeconds } } : {}),
              }),
            );
          } catch (error) {
            throw limited(error);
          }
        });
      const { Codex } = await load();
      const turn = async (root: string, work: string, home?: string) => {
        const codex = new Codex({
          // The plan the person chose to sign in with wins over a key saved for something else.
          ...(home === undefined && key ? { apiKey: key } : {}),
          env: {
            ...(profiles && home !== undefined
              ? profiles.environment({ CODEX_HOME: home })
              : { ...childEnvironment(root), CODEX_HOME: join(root, 'codex') }),
            ...(tools ? { MAXELLE_TOOLS_TOKEN: tools.token } : {}),
          },
          config: {
            ...(profiles && home !== undefined
              ? {
                  cli_auth_credentials_store: profiles.codexStore,
                  history: { persistence: 'none' },
                }
              : {}),
            features: { shell_tool: false, unified_exec: false },
            mcp_servers: tools
              ? {
                  maxelle: {
                    url: tools.url,
                    bearer_token_env_var: 'MAXELLE_TOOLS_TOKEN',
                    tool_timeout_sec: toolSeconds,
                    default_tools_approval_mode: 'approve',
                    required: true,
                  },
                }
              : {},
            web_search: onSearch ? 'live' : 'disabled',
          },
        });
        const thread = codex.startThread({
          model,
          ...(effort ? { modelReasoningEffort: effort } : {}),
          workingDirectory: work,
          skipGitRepoCheck: true,
          sandboxMode: 'read-only',
          approvalPolicy: 'never',
          networkAccessEnabled: false,
          webSearchMode: onSearch ? 'live' : 'disabled',
        });
        const pictures = (await savePictures(root)).map((path) => ({
          type: 'local_image' as const,
          path,
        }));
        try {
          const { events } = await thread.runStreamed(
            pictures.length ? [{ type: 'text', text }, ...pictures] : text,
            { signal },
          );
          return await reply(events);
        } catch (error) {
          throw limited(error);
        }
      };
      return isolatedTurn((root, work) =>
        profiles && signedIn
          ? profiles.withCodex((home) => turn(root, work, home))
          : turn(root, work),
      );
    },
  };
}
