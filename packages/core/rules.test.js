import test from 'node:test'
import assert from 'node:assert/strict'
import {createWorkspace, removeTask, updateTask} from './index.js'
import {applyIssueInbox,configureIssueRule,disableIssueRule,evidenceForTask} from './rules.js'

const hook={id:'gh',name:'Team GitHub',kind:'github-webhook',provider:'github-webhook'}
const config={sourceId:'gh',agentId:'mira'}
const start='2026-04-04T10:00:00.000Z'
const later='2026-04-04T10:00:01.000Z'
const event=(id,change={})=>({id:'gh:'+id,sourceId:'gh',deliveryId:id,type:'issues',action:'opened',
  receivedAt:later,repository:'team/jinx',summary:'team/jinx · issues · opened · #11',...change})
const enable=(state=createWorkspace())=>configureIssueRule(state,config,[hook],start)

test('existing workspaces are opt-in and an installed GitHub webhook and agent are required',()=>{
  const legacy=createWorkspace()
  assert.equal(applyIssueInbox(legacy,[event('1')],[hook]),legacy)
  assert.throws(()=>configureIssueRule(legacy,{...config,agentId:'gone'},[hook],start))
  assert.throws(()=>configureIssueRule(legacy,config,[{...hook,kind:'mcp'}],start))
  assert.equal(applyIssueInbox(enable(),[event('1')],[]).tasks.length,0)
})
test('only new issues.opened from the selected, still installed source generate owned tasks',()=>{
  const state=enable()
  const records=[event('old',{receivedAt:'2026-04-03T13:00:02.000Z'}),event('other',{sourceId:'team2'}),
    event('pr',{type:'pull_request'}),event('closed',{action:'closed'}),event('bad-time',{receivedAt:'not-a-date'}),event('ok')]
  const next=applyIssueInbox(state,records,[hook])
  assert.equal(state.tasks.length,0)
  assert.equal(next.tasks.length,1)
  assert.equal(next.tasks[0].agentId,'mira')
  assert.equal(next.tasks[0].title,'Review team/jinx issue #11')
  assert.equal(evidenceForTask(next,next.tasks[0].id).deliveryId,'ok')
  assert.equal(next.tasks[0].date,'')
})
test('durable receipts survive relaunch, task deletion or edits and replay in the same batch',()=>{
  let state=applyIssueInbox(enable(),[event('a'),event('a')],[hook])
  assert.equal(state.tasks.length,1)
  state=updateTask(state,state.tasks[0].id,{title:'Triage tomorrow'})
  assert.equal(applyIssueInbox(state,[event('a')],[hook]),state)
  state=removeTask(state,state.tasks[0].id)
  const restored=JSON.parse(JSON.stringify(state))
  assert.equal(applyIssueInbox(restored,[event('a')],[hook]),restored)
})
test('edits and re-enabling begin a fresh interval; equal timestamps use the activation snapshot',()=>{
  let state=configureIssueRule(createWorkspace(),config,[hook],start,[event('known',{receivedAt:start})])
  state=applyIssueInbox(state,[event('known',{receivedAt:start}),event('new',{receivedAt:start})],[hook])
  assert.equal(state.tasks.length,1)
  assert.equal(configureIssueRule(state,config,[hook],later),state)
  state=disableIssueRule(state)
  assert.equal(applyIssueInbox(state,[event('pause')],[hook]),state)
  state=configureIssueRule(state,{...config,agentId:'niko'},[hook],'2026-04-04T10:02:00.000Z')
  state=applyIssueInbox(state,[event('pause'),event('fresh',{receivedAt:'2026-04-04T10:03:00.000Z'})],[hook])
  assert.deepEqual(state.tasks.map(t=>t.agentId),['mira','niko'])
})
