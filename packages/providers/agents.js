import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join, delimiter, dirname } from 'node:path';
import { tmpdir } from 'node:os';

function childEnvironment(dir) {
  const env = {};
  for (const k of ['PATH','Path','SystemRoot','WINDIR','PATHEXT','LANG','LC_ALL','COMSPEC']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  return { ...env, HOME:dir, USERPROFILE:dir, APPDATA:dir, LOCALAPPDATA:dir, TMPDIR:join(dir,'scratch'), TMP:join(dir,'scratch'), TEMP:join(dir,'scratch') };
}

async function isolatedTurn(run) {
  const root = await mkdtemp(join(tmpdir(), 'jinx-model-'));
  try {
    const work = join(root, 'work');
    await Promise.all([mkdir(work), mkdir(join(root,'scratch')), mkdir(join(root,'codex'))]);
    return await run(root, work);
  } finally { await rm(root, { force:true, recursive:true, maxRetries:3, retryDelay:100 }); }
}

function transcript(messages) {
  // SDK runs are stateless. The workspace holds the canonical speaker history.
  return JSON.stringify(messages);
}

export function claudeAdapter(load = () => import('@anthropic-ai/claude-agent-sdk')) {
  return { id:'claude-sdk', async generate({model,messages}, {signal}) {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('Set ANTHROPIC_API_KEY for the Jinx process to use Claude Agent SDK.');
    const {query} = await load();
    return isolatedTurn(async (root,work) => {
      const abortController = new AbortController();
      const abort = () => abortController.abort();
      signal.addEventListener('abort', abort, {once:true});
      if (signal.aborted) abort();
      try {
        const session = query({prompt:transcript(messages), options:{
          model, cwd:work, tools:[], settingSources:[], mcpServers:{}, strictMcpConfig:true,
          permissionMode:'dontAsk', canUseTool:async () => ({behavior:'deny',message:'Tools are disabled for chat.'}),
          maxTurns:1, persistSession:false, abortController,
          env:{...childEnvironment(root),PATH:[dirname(process.execPath), process.env.PATH ?? ''].join(delimiter), ANTHROPIC_API_KEY:key,CLAUDE_CONFIG_DIR:root}
        }});
        for await (const event of session) {
          if (event.type === 'result') {
            if (event.subtype !== 'success' || event.is_error) throw new Error('Claude did not finish this turn.');
            return event.result;
          }
        }
        throw new Error('Claude ended before returning a reply.');
      } finally { signal.removeEventListener('abort', abort); }
    });
  }};
}

export function codexAdapter(load = () => import('@openai/codex-sdk')) {
  return { id:'codex-sdk', async generate({model,messages}, {apiKey,signal}) {
    const key = apiKey ?? process.env.CODEX_API_KEY ?? process.env.OPENAI_API_KEY;
    if (!key) throw new Error('Add an OpenAI API key or set CODEX_API_KEY for Jinx.');
    const {Codex} = await load();
    return isolatedTurn(async (root,work) => {
      const codex = new Codex({apiKey:key, env:{...childEnvironment(root), CODEX_HOME:join(root,'codex')}, config:{
        features:{shell_tool:false, unified_exec:false}, mcp_servers:{}, web_search:'disabled'
      }});
      const thread = codex.startThread({model, workingDirectory:work, skipGitRepoCheck:true,
        sandboxMode:'read-only', approvalPolicy:'never', networkAccessEnabled:false, webSearchMode:'disabled'});
      const result = await thread.run(transcript(messages), {signal});
      return result.finalResponse;
    });
  }};
}
