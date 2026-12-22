import {providerDescriptors} from './providers.js'
import {automationCard,evidencePanel} from './issue-automation.js'
import {agendaForDay} from './core/index.js'
import {escapeText as e, icon, avatar, agentArt, action as btn, dateKey, localDate, shiftDay, prettyDate, instantInput, options, field, titleBlock} from './view-helpers.js'

const button = (cmd, text, id='', css='soft') => btn(cmd,text,{id,className:css})
const empty = text => '<p class="empty">'+e(text)+'</p>'
const findAgent = (s,id) => s.agents.find(a=>a.id===id)
const ownName = (s,id) => findAgent(s,id)?.name || 'Me'

export function welcome(s) {
  return '<main class="setup"><div class="setup-body"><img class="welcome-art" src="./assets/jinx.svg" alt=""><span class="eyebrow">Jinx</span><h1>What’s your name?</h1><p class="muted">This is how your team will address you.</p><form id="profile-form" class="stack">'+profileFields(s)+'<button class="primary">Meet your team '+icon('arrow')+'</button></form></div></main>'
}
function profileFields(s) {
  return field('Name','<input name="name" maxlength="80" autocomplete="given-name" required value="'+e(s.profile.name)+'">')+field('What should your team know about you? (optional)','<textarea name="about" rows="2" maxlength="1600" placeholder="Your interests, your work or what you would like help with.">'+e(s.profile.about)+'</textarea>')
}

export function roomList(s) {
  const rows=s.rooms.slice().reverse().map(room=>{
    const lead=findAgent(s,room.agentIds[0])
    const names=room.agentIds.map(id=>findAgent(s,id)?.name).filter(Boolean).join(', ')
    return '<button class="row wide-row" data-action="room" data-id="'+e(room.id)+'">'+avatar(lead)+'<span class="row-body"><strong>'+e(room.title)+'</strong><span class="muted small">'+e(names)+'</span></span>'+icon('right')+'</button>'
  })
  return '<section class="page">'+titleBlock('Conversations','',button('go','New conversation','team','primary'))+'<div class="list">'+(rows.join('')||empty('Your conversations will appear here. Start one with an agent of your choice.'))+'</div></section>'
}

export function roomView(s,room,ui) {
  const participants=room.agentIds.map(id=>findAgent(s,id)).filter(Boolean)
  const speaker=participants.find(a=>a.id===ui.speaker)||participants[0]
  const busy=ui.busy.has(room.id)
  const error=ui.errors.get(room.id)
  const messages=room.messages.map(m=>{
    const agent=findAgent(s,m.agentId)
    const assistant=m.role==='assistant'
    const name=assistant?agent?.name||'Agent':s.profile.name
    const saved=s.tasks.some(t=>t.source?.roomId===room.id && t.source?.messageId===m.id)
    return '<article class="message '+(assistant?'assistant':'user')+'"><div class="message-by">'+(assistant?avatar(agent):icon('user'))+'<strong>'+e(name)+'</strong><time>'+e(new Date(m.createdAt).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit'}))+'</time></div><p class="message-body">'+e(m.text)+'</p>'+btn('extract-task',saved?'View task':'Create task',{id:m.id,className:'text-button',pictogram:saved?'check':'plus'})+'</article>'
  }).join('')
  const participantsLine=participants.map(a=>a.name).join(' · ')
  return '<section class="page room-page"><div class="room-crumb">'+btn('go','Conversations',{id:'chats',className:'text-button',pictogram:'left'})+'</div>'+titleBlock(room.title,participantsLine,btn('invite','Invite agents',{className:'soft',pictogram:'plus'}))+
    '<div class="thread" id="thread">'+(messages||empty('What would you like to discuss? You can also save a note here.'))+
    (busy?'<div class="turn-wait" role="status"><img class="speaking-art" src="'+agentArt(ui.busy.get(room.id))+'" alt="">'+e(ownName(s,ui.busy.get(room.id)))+' is responding…</div>':'')+'</div>'+
    (error?'<div class="notice" role="status"><span>'+e(error)+'</span>'+button('retry','Retry','', 'text-button')+'</div>':'')+
    '<form id="chat-compose" class="chat-compose glass"><label class="sr-only" for="chat-input">Message</label><textarea id="chat-input" name="text" rows="2" maxlength="12000" required placeholder="Tell your team what’s on your mind…">'+e(ui.drafts.get(room.id)||'')+'</textarea><div class="toolbar">'+
    '<label class="speaker-select">Speaker <select name="speaker" aria-label="Replying agent">'+options(participants,speaker.id)+'</select></label><div class="actions">'+(ui.native?btn('voice-open','Dictate',{className:'text-button'}):'')+btn('keep-note','Save note',{className:'text-button'})+'<button type="submit" class="primary"'+(busy?' disabled':'')+'>'+icon('send')+'Send</button></div></div></form></section>'
}

export function tasksView(s,scope) {
  const filtered=s.tasks.filter(t=>scope==='done'?t.done:!t.done)
  const rows=filtered.map(t=>'<div class="row task-row"><button type="button" class="check-task '+(t.done?'checked':'')+'" data-action="toggle-task" data-id="'+e(t.id)+'" aria-label="'+e((t.done?'Reopen: ':'Complete: ')+t.title)+'">'+(t.done?icon('check'):'')+'</button><button type="button" class="row-body row-open" data-action="edit-task" data-id="'+e(t.id)+'"><strong>'+e(t.title)+'</strong><span class="muted small">'+e([ownName(s,t.agentId),t.date?prettyDate(t.date)+(t.time?' · '+t.time:''):'Unscheduled',t.reminderAt?'Reminder set':''].filter(Boolean).join(' · '))+'</span></button>'+btn('edit-task','',{aria:'Edit task '+t.title,id:t.id,className:'icon-button',pictogram:'edit'})+'</div>')
  return '<section class="page">'+titleBlock('To do','',button('new-task','Add task','','primary'))+'<div class="toolbar segmented">'+button('filter-tasks','Open','open',scope==='open'?'pill selected':'pill')+button('filter-tasks','Completed','done',scope==='done'?'pill selected':'pill')+'</div><div class="list">'+(rows.join('')||empty(scope==='open'?'No open tasks. Add one or save one from a conversation.':'Completed tasks will appear here.'))+'</div></section>'
}

export function calendarView(s,day) {
  const weekOffset=(localDate(day).getDay()+6)%7
  const monday=shiftDay(day,-weekOffset)
  const cells=Array.from({length:7},(_,i)=>{
    const key=shiftDay(monday,i)
    return '<button type="button" data-action="date" data-id="'+key+'" class="day-button '+(key===day?'selected':'')+'" aria-pressed="'+(key===day)+'" aria-label="'+e(prettyDate(key,{weekday:'long',day:'numeric',month:'long'}))+'"><small>'+e(prettyDate(key,{weekday:'short'}))+'</small><strong>'+localDate(key).getDate()+'</strong>'+(agendaForDay(s,key).length?'<i aria-hidden="true"></i>':'')+'</button>'
  })
  const items=agendaForDay(s,day).map(x=>{
    const sub=x.kind==='event'?'Event':'Task · '+ownName(s,x.record.agentId)
    return '<button class="row wide-row" data-action="'+(x.kind==='task'?'edit-task':'edit-event')+'" data-id="'+e(x.id)+'"><time>'+e(x.time||'All day')+'</time><span class="row-body"><strong>'+e(x.title)+'</strong><span class="muted small">'+e(sub)+(x.kind==='event'?' · until '+e(x.record.end):'')+'</span></span>'+icon('right')+'</button>'
  }).join('')
  return '<section class="page">'+titleBlock('Calendar','',button('calendar-add','Add','','primary'))+
    '<div class="week-nav"><strong>'+e(prettyDate(day,{month:'long',year:'numeric'}))+'</strong><div class="actions">'+button('date','Today',dateKey())+btn('date','',{id:shiftDay(day,-7),aria:'Previous week',pictogram:'left',className:'icon-button'})+btn('date','',{id:shiftDay(day,7),aria:'Next week',pictogram:'right',className:'icon-button'})+'</div></div><div class="day-strip">'+cells.join('')+'</div><h2 class="day-heading">'+e(prettyDate(day,{weekday:'long',day:'numeric',month:'long'}))+'</h2><div class="list">'+(items||empty('Nothing scheduled for this day.'))+'</div></section>'
}

export function settingsView(s,ui,native) {
  const {provider,model,notifications}=s.settings
  return '<section class="page settings-page">'+titleBlock('Settings')+
  '<div class="settings-grid"><div class="card stack"><h2>Your profile</h2><form id="profile-form" class="stack">'+profileFields(s)+'<button class="soft">Save profile</button></form></div>'+
  '<div class="card stack"><h2>Conversation model</h2><form id="provider-form" class="stack">'+field('Provider','<select name="provider" id="provider">'+options(providerDescriptors.map(p=>({id:p.id,name:p.label})),provider)+'</select>')+field('Model name','<input required maxlength="100" name="model" id="model-name" value="'+e(model)+'">')+
  '<p id="provider-hint" class="small muted">'+providerHint(provider,native)+'</p><button class="soft">Save model</button></form>'+
  (native?'<div class="key-block"><strong>OpenAI key</strong><p class="small muted">'+(ui.hasKey?'Key stored in your system credential store.':'No key saved.')+'</p><form class="stack" id="key-form">'+field('API key','<input name="key" type="password" maxlength="512" autocomplete="off" required>')+'<div class="actions"><button class="soft">Save key</button>'+(ui.hasKey?button('forget-key','Remove key'):'')+'</div></form></div>':'')+'</div>'+
  '<div class="card stack"><h2>Reminders</h2><p class="small muted">While Jinx is open, it checks due reminders. Notifications display the task or event title.</p>'+button('notifications',notifications?'Turn off notifications':'Enable notifications')+'</div>'+automationCard(s,native)+'</div></section>'
}
export function providerHint(provider,native) {
  if(!native) return 'You can save notes in the browser preview. Model replies and API keys are available in the desktop app.'
  if(provider==='claude-sdk') return 'Start Jinx with ANTHROPIC_API_KEY configured. Sending a turn shares your profile and recent conversation with Anthropic through the Claude Agent SDK.'
  if(provider==='codex-sdk') return 'Uses your saved OpenAI key or CODEX_API_KEY. Sending a turn shares your profile and recent conversation with OpenAI through the Codex SDK.'
  return provider==='openai'?'Sending a message shares your profile, the selected agent’s instructions and recent conversation with OpenAI.':'Start Ollama on this computer and download the selected model first.'
}

export function editorDialog(s,kind,record,defaults={}) {
  const task=kind==='task'
  const r={...defaults,...record}
  const dtMin=task?'':' required'
  const dateInput='<input type="date" name="date"'+dtMin+' value="'+e(r.date||'')+'">'
  const timeBox=(name,value)=>'<input type="time" name="'+name+'"'+(task?'':' required')+' value="'+e(value||'')+'">'
  const assignees=[{id:'',name:'Me'},...s.agents]
  return '<form id="record-form" class="stack" data-kind="'+kind+'" data-id="'+e(record?.id||'')+'">'+
  field('Title','<input autocomplete="off" name="title" maxlength="240" required value="'+e(r.title||'')+'">')+
  (task?field('Assigned to','<select name="agentId">'+options(assignees,r.agentId||'')+'</select>'):'')+
  '<div class="form-grid">'+field(task?'Due date':'Date',dateInput)+field(task?'Time':'From',timeBox(task?'time':'start',task?r.time:r.start))+(task?'':field('To',timeBox('end',r.end)))+'</div>'+
  field('Remind me at','<input type="datetime-local" name="reminder" value="'+e(instantInput(r.reminderAt))+'">')+
  (!s.settings.notifications?'<p class="small muted">Enable notifications in Settings to receive reminders while Jinx is open.</p>':'')+
  (task && record?evidencePanel(s,record.id):'')+
  (r.source?button('source','Open source conversation',r.source.roomId,'text-button'):'')+
  '<div class="actions form-actions">'+(record?button('delete-'+kind,'Delete',record.id,'text-button'):'')+'<button class="primary">Save</button></div></form>'
}

export function inviteDialog(s,room) {
  const eligible=s.agents.filter(a=>!room.agentIds.includes(a.id))
  return eligible.length?'<form id="invite-form" class="stack"><div class="list">'+eligible.map(a=>'<label class="row invite-row">'+avatar(a)+'<span class="row-body"><strong>'+e(a.name)+'</strong><span class="muted small">'+e(a.role)+'</span></span><input type="checkbox" name="agent" value="'+e(a.id)+'"></label>').join('')+'</div><div class="actions">'+button('invite-all','Invite everyone')+'<button class="primary">Invite selected</button></div></form>':empty('Every agent has already joined.')
}
export function agentDialog(agent) {
  return '<div class="agent-intro"><img src="'+agentArt(agent.id)+'" alt=""><div><span class="eyebrow">'+e(agent.role)+'</span><p>'+e(agent.instructions)+'</p></div></div>'+button('start-with','Start conversation',agent.id,'primary')
}
export function newAgentDialog() {
  return '<form id="agent-form" class="stack">'+
  field('Name','<input name="name" required maxlength="60" autocomplete="off">')+
  field('Role','<input name="role" required maxlength="100" placeholder="For example, project assistant">')+
  field('What should this agent do?','<textarea name="instructions" rows="3" required maxlength="1600"></textarea>')+
  '<button class="primary">Add to team</button></form>'
}
