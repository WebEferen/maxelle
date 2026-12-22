import test from 'node:test';
import assert from 'node:assert/strict';
import {createRegistry} from './registry.js';
import {ollamaAdapter,openaiAdapter} from './api.js';
import {claudeAdapter,codexAdapter} from './agents.js';
import {access} from 'node:fs/promises';

const input = {provider:'custom',model:'test',messages:[{role:'user',content:'Plan a walking tour.'}]};
test('independent adapters share a validated contract and host credentials stay out of the turn', async () => {
  const provider={id:'custom',generate: async (turn,{apiKey,signal}) => {
    assert.equal(apiKey,'test-credential'); assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(turn,input); return 'Start with the waterfront.';
  }};
  const registry=createRegistry([provider]);
  assert.deepEqual(await registry.reply({...input,apiKey:'discard-this'},{apiKey:'test-credential'}),{text:'Start with the waterfront.'});
  await assert.rejects(registry.reply({...input,provider:'missing'}),/Unknown provider/);
  await assert.rejects(registry.reply({...input,messages:[{role:'tool',content:'x'}]}),/Invalid message/);
  assert.throws(()=>createRegistry([provider,provider]),/duplicate/);
});
test('Ollama confirms local weights before sending the transcript; OpenAI normalizes the reply', async () => {
  const calls=[];
  class Remote { async show(){return {remote_host:'cloud.example'}} async chat(){throw new Error('must never send');} }
  await assert.rejects(createRegistry([ollamaAdapter(async()=>({Ollama:Remote}))]).reply({...input,provider:'ollama'}),/local model weights/);
  class Local { async show(){calls.push('show');return {model_info:{architecture:'llama'}}} async chat(){calls.push('chat');return {message:{content:'Local answer'}}} }
  const client=ollamaAdapter(async()=>({Ollama:Local}));
  assert.deepEqual(await createRegistry([client]).reply({...input,provider:'ollama'}),{text:'Local answer'});assert.deepEqual(calls,['show','chat']);
  class OpenAI {constructor(options){assert.equal(options.apiKey,'fixture'); this.chat={completions:{create: async req=>{assert.equal(req.store,false);return {choices:[{message:{content:'API answer'}}]};}}};}}
  assert.deepEqual(await createRegistry([openaiAdapter(async()=>({default:OpenAI}))]).reply({...input,provider:'openai'},{apiKey:'fixture'}),{text:'API answer'});
});
test('agent SDK adapters isolate working directories and normalize final text',async()=>{
  let cwd1,cwd2;
  const previous=process.env.ANTHROPIC_API_KEY;process.env.ANTHROPIC_API_KEY='fixture';
  try {
    async function* query({options}) {cwd1=options.cwd;assert.deepEqual(options.tools,[]);assert.deepEqual(options.settingSources,[]);assert.equal(options.env.ANTHROPIC_API_KEY,'fixture');yield {type:'result',subtype:'success',result:'Claude answer'};}
    class Codex { constructor(options){assert.equal(options.apiKey,'fixture');} startThread(options){cwd2=options.workingDirectory;assert.equal(options.sandboxMode,'read-only');return {run:async prompt=>{assert.deepEqual(JSON.parse(prompt),input.messages);return {finalResponse:'Codex answer'};}}}}
    const registry=createRegistry([claudeAdapter(async()=>({query})),codexAdapter(async()=>({Codex}))]);
    assert.deepEqual(await registry.reply({...input,provider:'claude-sdk'}),{text:'Claude answer'});
    assert.deepEqual(await registry.reply({...input,provider:'codex-sdk'},{apiKey:'fixture'}),{text:'Codex answer'});
    await assert.rejects(access(cwd1));await assert.rejects(access(cwd2));
  } finally {if(previous===undefined)delete process.env.ANTHROPIC_API_KEY;else process.env.ANTHROPIC_API_KEY=previous}
});
