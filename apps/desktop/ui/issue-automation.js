import {applyIssueInbox,configureIssueRule,disableIssueRule,evidenceForTask,isGitHubWebhook,issueRule} from './core/rules.js'
import {integrationRequest} from './platform.js'
import {action,escapeText,field,options} from './view-helpers.js'

let pollInProgress=false
let serviceUnavailable=false

export function automationCard(state,native) {
  const rule=issueRule(state)
  const owner=state.agents.find(a=>a.id===rule?.agentId)
  const found=rule?.enabled
  return '<section class="card stack"><h2>Agent automation</h2><strong>New GitHub issues</strong>'+
    '<p class="small muted">While the desktop app is open, a newly opened issue from your selected webhook adds a local review task for your agent.</p>'+
    (found?'<p>'+escapeText(rule.sourceName)+' → '+escapeText(owner?.name||'Assigned agent')+'</p>':'<p class="small muted">Rule is off.</p>')+
    (found && serviceUnavailable?'<p class="small muted">The local event service is unavailable. Jinx will check again.</p>':'')+
    (native?'<div class="actions">'+action('rule-configure',found?'Edit rule':'Configure')+(found?action('rule-disable','Disable'):'')+'</div>':'<p class="small muted">Open the desktop app to configure a live webhook rule.</p>')+'</section>'
}

export function evidencePanel(state,taskId) {
  const evidence=evidenceForTask(state,taskId)
  if(!evidence)return ''
  return '<div class="stack"><p class="small muted">Created from GitHub · '+escapeText(evidence.summary || evidence.repository)+' · '+
    escapeText(new Date(evidence.receivedAt).toLocaleString('en-US'))+'</p>'+action('rule-evidence','View source in event inbox',{id:taskId,className:'text-button'})+'</div>'
}

async function sources() {
  const result=await integrationRequest('GET','/v1/integrations')
  return result.integrations.filter(isGitHubWebhook)
}

async function inbox() {
  const result=await integrationRequest('GET','/v1/inbox')
  return result.events
}

async function editRule(ctx) {
  ctx.modal('New GitHub issues','<p id="issue-rule-loading">Loading installed webhooks…</p>')
  let installed
  try {installed=await sources()} catch {
    if(document.getElementById('issue-rule-loading') && document.querySelector('dialog[open]'))
      ctx.modal('New GitHub issues','<p>Could not reach the local integrations service.</p>'+action('rule-configure','Retry'))
    return
  }
  if(!document.getElementById('issue-rule-loading') || !document.querySelector('dialog[open]'))return
  if(!installed.length){
    ctx.modal('New GitHub issues','<p>Install a GitHub webhook and subscribe it to Issues events in your repository.</p>'+
      action('go','Open Integrations',{id:'integrations',className:'primary'}))
    return
  }
  const state=ctx.getState()
  const rule=issueRule(state)
  const content='<form id="issue-rule-form" class="stack">'+
    field('Signed webhook','<select name="sourceId" required>'+options(installed,rule?.sourceId || installed[0].id)+'</select>')+
    field('Assign tasks to','<select name="agentId" required>'+options(state.agents,rule?.agentId || state.agents[0].id)+'</select>')+
    '<p class="small muted">New issues create one task each. Changing the source or owner starts a new interval. Earlier tasks keep their owner.</p>'+
    '<div class="actions"><button type="submit" class="primary">'+(rule?.enabled?'Save rule':'Enable rule')+'</button></div></form>'
  ctx.modal('New GitHub issues',content)
}

export async function saveIssueRule(form,ctx) {
  if(!ctx.native)throw new Error('Open the desktop app to configure this rule.')
  const [installed,events]=await Promise.all([sources(),inbox()])
  const data=new FormData(form)
  const config={sourceId:data.get('sourceId'),agentId:data.get('agentId')}
  const activated=new Date()
  await ctx.commit(s=>configureIssueRule(s,config,installed,activated,events))
  serviceUnavailable=false
  ctx.close();ctx.render();ctx.notice('Agent rule enabled.')
}

export async function ruleAction(name,id,ctx) {
  if(name==='rule-configure' && ctx.native) return editRule(ctx)
  if(name==='rule-disable'){
    await ctx.commit(disableIssueRule)
    ctx.render();ctx.notice('Agent rule disabled.');return
  }
  if(name==='rule-evidence'){
    const evidence=evidenceForTask(ctx.getState(),id)
    if(!evidence)return
    await ctx.go('integrations')
    const rows=document.querySelectorAll('[data-delivery-id]')
    const row=Array.from(rows).find(el=>el.dataset.deliveryId===evidence.sourceId+':'+evidence.deliveryId)
    const target=row || document.getElementById('event-inbox')
    if(target) {target.focus({preventScroll:true});target.scrollIntoView({block:'center'})}
    if(!row)ctx.notice('This delivery is no longer in the live inbox. Its source summary is saved with the task.')
  }
}

export async function pollIssueRule(ctx) {
  if(!ctx.native || pollInProgress || !issueRule(ctx.getState())?.enabled)return
  pollInProgress=true
  try {
    let events,installed
    try {
      [events,installed]=await Promise.all([inbox(),sources()])
      serviceUnavailable=false
    }catch{serviceUnavailable=true;return}
    let created=0
    await ctx.commit(s=>{
      const next=applyIssueInbox(s,events,installed)
      created=next.tasks.length-s.tasks.length
      return next
    })
    if(created){
      ctx.refreshPlanner()
      ctx.notice(created===1?'Your agent added a task from a new GitHub issue.':'Your agent added '+created+' tasks from new GitHub issues.')
    }
  }finally{pollInProgress=false}
}
