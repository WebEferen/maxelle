import * as core from './core/index.js'
import {native,loadWorkspace,saveWorkspace,providerStatus,setApiKey,forgetApiKey,reply,notifyReminder,requestNotifications} from './platform.js'
import {providerDescriptors} from './providers.js'
import {integrationAction,integrationSubmit,integrationView,loadIntegrations} from './integrations.js'
import {voiceAction,voiceDialogClosed} from './voice.js'
import {pollIssueRule,ruleAction,saveIssueRule} from './issue-automation.js'
import {homeView} from './home.js'
import {escapeText as e, icon, action as btn, dateKey} from './view-helpers.js'
import * as views from './views.js'

const app=document.querySelector('#app')
const dialog=document.querySelector('#dialog')
const dialogBody=document.querySelector('#dialog-content')
const toast=document.querySelector('#toast')
const ui={
  native, page:'team', roomId:'', selected:'jinx', speaker:'jinx', day:dateKey(), scope:'open',
  drafts:new Map(), busy:new Map(), errors:new Map(), hasKey:false, source:null
}
const tabs=[
  ['team','Team','team'],['chats','Conversations','chats'],['calendar','Calendar','calendar'],
  ['tasks','Tasks','tasks'],['integrations','Integrations','integrations'],['settings','Settings','settings']
]
let state, revision, toastTimer, saveQueue=Promise.resolve(), checkingReminders=false, conflict=false
let homeDraft=''
const currentRoom=()=>state.rooms.find(r=>r.id===ui.roomId)
const agentById=id=>state.agents.find(a=>a.id===id)
const nativeErrors = {
  revision_conflict:'This workspace changed in another window. Reload it to continue.',
  database_unavailable:'The local database could not be opened.',
  workspace_too_large:'The workspace exceeds the local storage limit.',
  invalid_workspace:'This workspace could not be saved.',
  notification_unavailable:'Notifications are unavailable. Check your system notification settings.',
  invalid_reminder:'This reminder could not be delivered.'
}
function messageText(error) {
  const raw=String(error?.message||error||'This action could not be completed.')
  return nativeErrors[raw]||raw
}
function notice(text) {
  toast.textContent=text
  toast.hidden=false
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>{toast.hidden=true},5500)
}

// Save transitions in order. Never overwrite another window's newer revision.
function commit(reducer) {
  const operation=saveQueue.then(async()=>{
    if(conflict) throw new Error('This workspace changed in another window. Reload it to continue.')
    const next=reducer(state)
    if(next===state) return
    try {
      const result=await saveWorkspace(next,revision)
      revision=result.revision
      state=next
    } catch(err) {
      if(/conflict|revision|another window/i.test(messageText(err))) {
        conflict=true
        document.querySelectorAll('.conflict-bar').forEach(el=>el.remove())
        const bar=document.createElement('div')
        bar.className='conflict-bar notice'
        bar.innerHTML='Your workspace changed in another window. '+btn('reload','Reload workspace')
        app.before(bar)
      }
      throw err
    }
  })
  saveQueue=operation.catch(()=>{})
  return operation
}
function modal(title,body) {
  dialogBody.innerHTML='<header class="dialog-head"><h2 id="dialog-title">'+e(title)+'</h2>'+btn('close','',{aria:'Close',className:'icon-button',pictogram:'close'})+'</header>'+body+'<p class="form-error" id="dialog-error" role="alert" hidden></p>'
  if(!dialog.open) dialog.showModal()
  dialogBody.querySelector('input:not([type=checkbox]),textarea,select')?.focus()
}
function close(){ if(dialog.open) dialog.close(); ui.source=null }
function fail(err) {
  const message=messageText(err)
  if(dialog.open) {
    const box=document.querySelector('#dialog-error')
    box.textContent=message
    box.hidden=false
  } else notice(message)
}
function render() {
  if(!state.profile.name){ app.innerHTML=views.welcome(state); return }
  let body
  const room=currentRoom()
  if(ui.page==='room' && room) body=views.roomView(state,room,ui)
  else if(ui.page==='chats') body=views.roomList(state)
  else if(ui.page==='calendar') body=views.calendarView(state,ui.day)
  else if(ui.page==='tasks') body=views.tasksView(state,ui.scope)
  else if(ui.page==='integrations') body=integrationView(state)
  else if(ui.page==='settings') body=views.settingsView(state,ui,native)
  else body=homeView(state,ui.selected)
  const active=ui.page==='room'?'chats':ui.page
  const nav=tabs.map(([id,name,symbol])=>'<button type="button" class="nav-item '+(active===id?'active':'')+'" data-action="go" data-id="'+id+'" aria-label="'+name+'" title="'+name+'" '+(active===id?'aria-current="page"':'')+'>'+icon(symbol)+'<span>'+name+'</span></button>')
  app.innerHTML='<div class="shell"><aside class="rail" aria-label="Navigation"><button class="brand" type="button" aria-label="Jinx — team" data-action="go" data-id="team"><img src="./assets/jinx-avatar.png" alt="" width="40" height="40"></button><nav>'+nav.slice(0,-1).join('')+'</nav><div class="rail-tail">'+nav.at(-1)+'</div></aside><main class="main"><div class="topbar"><strong>Jinx</strong><span> / </span><span>'+e(tabs.find(t=>t[0]===active)?.[1]||'Team')+'</span></div><div class="content">'+body+'</div></main></div>'
  if(ui.page==='team'){
    const input=app.querySelector('#home-compose [name="text"]')
    if(input) input.value=homeDraft
  }
  if(ui.page==='room'){
    const thread=document.querySelector('#thread')
    if(thread) thread.scrollTop=thread.scrollHeight
  }
}
function go(page) {
  close()
  ui.page=page
  render()
  window.scrollTo(0,0)
  if(page==='integrations')return loadIntegrations(integrationContext()).catch(fail)
}
function openRoom(id) {
  const room=state.rooms.find(r=>r.id===id)
  if(!room) throw new Error('Conversation not found.')
  ui.roomId=id
  ui.speaker=room.agentIds[0]
  go('room')
}
async function startRoom(text='',respond=false,selected=ui.selected) {
  const id=core.newId()
  const members=selected==='all'?state.agents.map(a=>a.id):[selected]
  await commit(s=>{
    let next=core.createRoom(s,{id,title:text.replace(/\s+/g,' ').slice(0,80),agentIds:members})
    if(text) next=core.addMessage(next,id,{role:'user',text})
    return next
  })
  homeDraft=''
  openRoom(id)
  if(respond&&text) await requestReply(id,ui.speaker)
}
function modelContext(s,room,agent) {
  const team=room.agentIds.map(id=>s.agents.find(a=>a.id===id)?.name).filter(Boolean)
  const instruction=[
    'You are '+agent.name+'. Your role: '+agent.role+'. '+agent.instructions,
    'Conversation participants: '+team.join(', ')+'. Offer concrete next steps when useful. Users can save tasks from messages in the app.',
    'You have access only to the text provided here. Clearly distinguish proposed actions from completed actions. Reply in the language used by the user.',
    'User-provided profile: '+JSON.stringify(s.profile)
  ].join('\n')
  // Keep the latest, complete turns that fit this small local-model context.
  const history=[]
  let budget=18000
  for(const m of room.messages.slice(-32).reverse()) {
    const who=m.role==='assistant'?s.agents.find(a=>a.id===m.agentId)?.name:''
    const content=(who?who+': ':'')+m.text
    if(history.length && content.length>budget) break
    history.unshift({role:m.role,content:content.slice(-budget)})
    budget-=history[0].content.length
    if(budget===0) break
  }
  return [{role:'system',content:instruction},...history]
}
async function requestReply(roomId,agentId) {
  if(ui.busy.has(roomId)) return
  const room=state.rooms.find(r=>r.id===roomId)
  const agent=agentById(agentId)
  if(!agent||!room||!room.agentIds.includes(agentId)) throw new Error('Choose a conversation participant.')
  const refresh=()=>{if(ui.roomId===roomId && ui.page==='room')render()}
  if(!native) {
    ui.errors.set(roomId,'Message saved locally. Model replies are available in the desktop app.')
    refresh(); return
  }
  ui.busy.set(roomId,agentId)
  ui.errors.delete(roomId)
  refresh()
  try {
    const text=await reply({provider:state.settings.provider,model:state.settings.model,messages:modelContext(state,room,agent)})
    if(typeof text!=='string'||!text.trim()) throw new Error('The model returned an empty reply.')
    await commit(s=>core.addMessage(s,roomId,{role:'assistant',agentId,text}))
  } catch(err) {
    ui.errors.set(roomId,'Message saved. '+messageText(err))
  } finally {ui.busy.delete(roomId);refresh()}
}
async function sendTurn(form,asNote=false) {
  const text=form.elements.text.value.trim()
  if(!text){form.elements.text.focus();return}
  const roomId=ui.roomId
  const agentId=form.elements.speaker.value
  if(ui.busy.has(roomId)){notice('Please wait for the current response.');return}
  const invite=/^(invite|add)\s+(everyone|the whole team|all agents)[.!?\s]*$/iu.test(text)
  await commit(s=>{
    let next=core.addMessage(s,roomId,{role:'user',text})
    if(invite&&!asNote) next=core.inviteAgents(next,roomId,s.agents.map(a=>a.id))
    return next
  })
  ui.drafts.delete(roomId)
  ui.errors.delete(roomId)
  render()
  if(asNote){notice('Note saved to this conversation.');return}
  if(invite){notice('The whole team has joined this conversation.');return}
  await requestReply(roomId,agentId)
}
function recordEditor(kind,id='',defaults={}) {
  const task=kind==='task'
  const r=id?(task?state.tasks:state.events).find(x=>x.id===id):null
  if(id&&!r) throw new Error('Record not found.')
  ui.source=r?.source||defaults.source||null
  modal(task?(id?'Edit task':'New task'):(id?'Edit event':'New event'),views.editorDialog(state,kind,r,defaults))
}
async function checkReminders() {
  if(checkingReminders||!state?.settings.notifications||conflict)return
  checkingReminders=true
  try {
    for(const item of core.dueReminders(state).slice(0,5)){
      if(!state.settings.notifications)break
      await notifyReminder({reminderId:item.id,title:'Jinx · '+(item.kind==='task'?'Task':'Event'),body:item.title})
      await commit(s=>core.markReminderDelivered(s,item.id))
    }
  } catch(err){console.warn('Reminders:',messageText(err))} finally {checkingReminders=false}
}
function integrationContext() {
  const refreshPlanner=()=>{if(!dialog.open && ['team','calendar','tasks'].includes(ui.page))render()}
  return {state,getState:()=>state,native,commit,render,modal,close,notice,go,checkReminders,refreshPlanner}
}
function checkIssueRule() {
  if(state && !conflict)pollIssueRule(integrationContext()).catch(fail)
}
function sourceTask(id) {
  const room=currentRoom()
  const message=room?.messages.find(m=>m.id===id)
  if(!message) throw new Error('This message is no longer available.')
  const found=state.tasks.find(t=>t.source?.roomId===room.id && t.source?.messageId===id)
  if(found) recordEditor('task',found.id)
  else recordEditor('task','',{title:message.text.replace(/\s+/g,' ').slice(0,240),source:{roomId:room.id,messageId:id},agentId:message.agentId||ui.speaker})
}
async function handleAction(action,id,button) {
  if(action.startsWith('rule-'))return ruleAction(action,id,integrationContext())
  if(action.startsWith('integration-'))return integrationAction(action,id,integrationContext())
  if(action.startsWith('voice-'))return voiceAction(action,voiceContext())
  switch(action){
    case 'reload':window.location.reload();break
    case 'go': go(id);break
    case 'select-agent': ui.selected=id;render();break
    case 'team-profile': {const agent=agentById(id);if(agent)modal(agent.name,views.agentDialog(agent));break}
    case 'start-with': await startRoom('',false,id);break
    case 'new-agent':modal('Create an agent',views.newAgentDialog());break
    case 'room':case 'source':openRoom(id);break
    case 'invite': if(currentRoom())modal('Invite agents',views.inviteDialog(state,currentRoom()));break
    case 'invite-all':await commit(s=>core.inviteAgents(s,ui.roomId,s.agents.map(a=>a.id)));close();render();notice('The whole team has joined this conversation.');break
    case 'keep-note':await sendTurn(button.closest('form'),true);break
    case 'retry':await requestReply(ui.roomId,ui.speaker);break
    case 'extract-task':sourceTask(id);break
    case 'new-task':recordEditor('task','',ui.page==='calendar'?{date:ui.day}:{});break
    case 'new-event':recordEditor('event','',{date:ui.day,start:'09:00',end:'10:00'});break
    case 'edit-task':recordEditor('task',id);break
    case 'edit-event':recordEditor('event',id);break
    case 'filter-tasks':ui.scope=id;render();break
    case 'toggle-task':await commit(s=>core.updateTask(s,id,{done:!s.tasks.find(t=>t.id===id).done}));render();break
    case 'date':ui.day=id;render();break
    case 'calendar-add':modal('Add to calendar','<div class="stack">'+btn('new-event','Event')+btn('new-task','Task deadline')+'</div>');break
    case 'delete-task':case 'delete-event':
      modal('Delete this '+(action==='delete-task'?'task':'event')+'?','<div class="actions">'+btn('close','Cancel')+btn('confirm-'+action,'Delete',{id,className:'primary'})+'</div>');break
    case 'confirm-delete-task':case 'confirm-delete-event':
      await commit(s=>(action.endsWith('task')?core.removeTask:core.removeEvent)(s,id));close();render();break
    case 'notifications':{
      const enabled=!state.settings.notifications
      if(enabled && await requestNotifications()!=='granted')throw new Error('Notifications are unavailable or permission was denied. Check system settings.')
      await commit(s=>core.setSettings(s,{notifications:enabled}))
      render();if(enabled) await checkReminders();break
    }
    case 'forget-key':await forgetApiKey();ui.hasKey=false;render();notice('API key removed.');break
    case 'close':close();break
  }
}
async function handleForm(form) {
  if(form.id==='issue-rule-form')return saveIssueRule(form,integrationContext())
  if(form.id.startsWith('integration-'))return integrationSubmit(form,integrationContext())
  const data=new FormData(form)
  const get=key=>String(data.get(key)||'').trim()
  switch(form.id){
    case 'profile-form':await commit(s=>core.setProfile(s,{name:get('name'),about:get('about')}));render();notice('Profile saved.');break
    case 'agent-form':
      await commit(s=>core.addAgent(s,{name:get('name'),role:get('role'),instructions:get('instructions')}));close();render();break
    case 'home-compose':{const text=get('text');await startRoom(text,!!text);break}
    case 'chat-compose':await sendTurn(form);break
    case 'invite-form':{
      const ids=data.getAll('agent')
      if(!ids.length)throw new Error('Choose at least one agent to invite.')
      await commit(s=>core.inviteAgents(s,ui.roomId,ids));close();render();break
    }
    case 'record-form':{
      const kind=form.dataset.kind
      const id=form.dataset.id
      const local=get('reminder')
      const common={title:get('title'),date:get('date'),reminderAt:local?new Date(local).toISOString():''}
      const record=kind==='task'?{...common,time:get('time'),agentId:get('agentId'),source:ui.source}:{...common,start:get('start'),end:get('end')}
      await commit(s=>kind==='task'?(id?core.updateTask(s,id,record):core.addTask(s,record)):(id?core.updateEvent(s,id,record):core.addEvent(s,record)))
      close();render();notice(kind==='task'?'Task saved.':'Event saved.')
      await checkReminders();break
    }
    case 'provider-form':await commit(s=>core.setSettings(s,{provider:get('provider'),model:get('model')}));render();notice('Model selection saved.');break
    case 'key-form':
      if(!native)throw new Error('API keys can only be saved in the desktop app.')
      await setApiKey(get('key'));form.reset();ui.hasKey=true;render();notice('API key saved.');break
  }
}
function voiceContext() {
  const roomId=ui.roomId
  return {native,hasKey:ui.hasKey,roomId,modal,close,notice,render,fail,
    draft:text=>{ui.drafts.set(roomId,[ui.drafts.get(roomId),text].filter(Boolean).join(' '));render()}}
}
document.addEventListener('click',ev=>{
  const button=ev.target.closest('button[data-action]')
  if(!button || button.disabled)return
  if(button.dataset.pending)return
  button.dataset.pending='yes'
  handleAction(button.dataset.action,button.dataset.id||'',button)
    .catch(fail).finally(()=>{delete button.dataset.pending})
})
document.addEventListener('input',ev=>{
  const input=ev.target
  if(input.name!=='text')return
  if(input.form?.id==='home-compose')homeDraft=input.value
  if(input.form?.id==='chat-compose')ui.drafts.set(ui.roomId,input.value)
})
document.addEventListener('change',ev=>{
  if(ev.target.name==='speaker')ui.speaker=ev.target.value
  if(ev.target.id==='provider'){
    const target=ev.target.value
    document.querySelector('#model-name').value=target===state.settings.provider?state.settings.model:providerDescriptors.find(p=>p.id===target)?.defaultModel||''
    document.querySelector('#provider-hint').textContent=views.providerHint(target,native)
  }
})
document.addEventListener('submit',async ev=>{
  ev.preventDefault()
  const form=ev.target
  if(form.dataset.submitting==='yes')return
  form.dataset.submitting='yes'
  try{await handleForm(form)}catch(err){fail(err)}finally{delete form.dataset.submitting}
})
document.addEventListener('keydown',ev=>{
  if(ev.key==='Enter'&&(ev.ctrlKey||ev.metaKey)&&ev.target.name==='text') {
    ev.preventDefault();ev.target.form.requestSubmit()
  }
})
dialog.addEventListener('close',()=>{if(!dialog.open){ui.source=null;voiceDialogClosed().catch(fail)}})
window.addEventListener('focus',()=>{checkReminders();checkIssueRule()})
window.addEventListener('storage',ev=>{if(!native && (ev.key===null||ev.key?.startsWith('jinx.')))checkReminders()})
async function init(){
  const initial=await loadWorkspace()
  state=initial.workspace || core.createWorkspace()
  revision=initial.revision
  if(native) {try{ui.hasKey=(await providerStatus()).hasKey}catch(err){notice(messageText(err))}}
  render();checkIssueRule();await checkReminders();setInterval(()=>{checkReminders();checkIssueRule()},30000)
}
init().catch(err=>{
  app.innerHTML='<main class="setup"><div class="card"><h1>Could not open your workspace</h1><p>'+e(messageText(err))+'</p>'+btn('reload','Try again')+'</div></main>'
})
