export const escapeText = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char])

const iconPaths = {
  team: '<path d="M4 13c4-9 10-10 15-6-4 0-5 4-6 7-1 4-4 5-7 4 3-2 4-5 5-8-2 1-4 2-7 3Z"/>',
  integrations:'<path d="m9 6 3-3 4 4-3 3m-2 2-3 3-4-4 3-3m0 7-3 3m10-12 3-3"/>',
  chats: '<path d="M5 5h14v10h-8l-5 4v-4H5Z"/><path d="M8 9h8"/>',
  calendar: '<rect x="4" y="6" width="16" height="14" rx="3"/><path d="M8 4v4m8-4v4M4 11h16"/>',
  tasks: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8 12 3 3 5-6"/>',
  settings: '<path d="m14 4 1 2 3 .3 1.5 2.4-1.3 2.3.2 2.3 1.2 1.9-1.6 2.5-2.6.1-1.6 2H10l-1.4-2-2.7-.1-1.5-2.5L5.7 13v-2L4.4 8.7l1.5-2.4L8.7 6l1-2Z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6 6 12 12M6 18 18 6"/>',
  left:'<path d="m14 6-6 6 6 6"/>', right:'<path d="m10 6 6 6-6 6"/>',
  arrow:'<path d="m5 12 13 0m-6-6 6 6-6 6"/>', check:'<path d="m5 12 4 4L19 6"/>',
  send:'<path d="M12 19V5m-6 6 6-6 6 6"/>', user:'<circle cx="12" cy="8" r="3"/><path d="M5 20c0-7 14-7 14 0"/>',
  bell:'<path d="M5 16h14l-2-3V9a5 5 0 0 0-10 0v4zM10 19h4"/>',
  clock:'<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>', edit:'<path d="m5 15 10-10 4 4L9 19H5z"/>',
  key:'<circle cx="8" cy="9" r="4"/><path d="m11 12 7 7h2v-3h-2v-2h-2"/>'
}
export function icon(name) {
  return '<svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">'+(iconPaths[name] || '')+'</svg>'
}
export function action(actionName, label, {id='', className='soft', aria='', pictogram='', disabled=false}={}) {
  const title = aria || label
  return '<button type="button" class="'+className+'" data-action="'+actionName+'" data-id="'+escapeText(id)+'" aria-label="'+escapeText(title)+'"'+(disabled?' disabled':'')+'>'+(pictogram?icon(pictogram):'')+escapeText(label)+'</button>'
}
export function dateKey(d = new Date()) {
  const pad = x => String(x).padStart(2,'0')
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())
}
export function localDate(key) {
  const [y,m,d]=key.split('-').map(Number)
  return new Date(y,m-1,d,12)
}
export function shiftDay(key,delta) {
  const d=localDate(key)
  d.setDate(d.getDate()+delta)
  return dateKey(d)
}
export function prettyDate(key,options={day:'numeric',month:'long'}) {
  return key ? localDate(key).toLocaleDateString('en-US',options) : 'Unscheduled'
}
export function instantInput(iso) {
  if(!iso) return ''
  const d=new Date(iso)
  return dateKey(d)+'T'+[d.getHours(),d.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':')
}
export function agentArt(id) { return './assets/'+(['mira','niko'].includes(id)?id:'jinx')+'.svg' }
export function avatar(agent) {
  return '<img class="avatar" alt="" width="42" height="42" src="'+agentArt(agent?.id)+'">'
}
export function options(items,selected) {
  return items.map(({id,name})=>'<option value="'+escapeText(id)+'"'+(id===selected?' selected':'')+'>'+escapeText(name)+'</option>').join('')
}
export function field(label, inner) {
  return '<label class="field"><span>'+escapeText(label)+'</span>'+inner+'</label>'
}
export function titleBlock(title, eyebrow='', extra='') {
  return '<header class="page-head"><div>'+(eyebrow?'<span class="eyebrow">'+escapeText(eyebrow)+'</span>':'')+'<h1>'+escapeText(title)+'</h1></div>'+extra+'</header>'
}
