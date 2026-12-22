import { agentArt, dateKey, escapeText as escapeHtml, icon, prettyDate } from "./view-helpers.js";

function artFile(agent) {
  const name = String(agent?.name ?? "").toLowerCase();
  const id = String(agent?.id ?? "").toLowerCase();
  const stem = [id, name].find((candidate) => ["jinx", "mira", "niko"].includes(candidate));
  return stem ? agentArt(stem) : "";
}

function portrait(agent, className = "agent-portrait") {
  const src = artFile(agent);
  if (src) return `<img class="${className}" src="${src}" alt="" draggable="false">`;
  const letter = Array.from(String(agent?.name || "A").trim())[0] || "A";
  return `<span aria-hidden="true" class="${className} letter-portrait">${escapeHtml(letter.toLocaleUpperCase("en-US"))}</span>`;
}

function displayDate(item, today) {
  if (!item.date) return "No due date";
  const day = item.date === today ? "Today" : prettyDate(item.date,{day:"numeric",month:"short"});
  return [day, item.time].filter(Boolean).join(", ");
}

function plannerSection(name, target, type, list, today) {
  const rows = list.slice(0, 2).map((item) => `<li><button type="button" class="home-event" data-action="go" data-id="${target}">
    ${icon(type)}<span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(displayDate(item,today))}</small></span></button></li>`).join("");
  return `<section class="home-planner"><h2><button class="home-section-link" type="button" data-action="go" data-id="${target}">
    <span>${name}</span>${icon("right")}</button></h2>
    ${rows ? `<ul>${rows}</ul>` : `<p class="home-empty">${target === "calendar" ? "No upcoming dates." : "No undated tasks."}</p>`}</section>`;
}

export function homeView(state, selectedId) {
  const agents = Array.isArray(state.agents) ? state.agents : [];
  const selected = agents.find((a) => a.id === selectedId);
  const all = !selected;
  const target = all ? "Whole team" : selected.name;
  const defaultPortrait = agents.find((a) => artFile(a).endsWith("jinx.svg")) || { name:"Jinx", id:"jinx" };
  const display = selected || defaultPortrait;
  const choice = (id,name) => `<button role="menuitemradio" aria-checked="${String((all ? "all" : selected.id) === id)}" type="button" data-action="select-agent" data-id="${escapeHtml(id)}">${escapeHtml(name)}</button>`;
  const menu = [choice("all","Whole team"), ...agents.map((a) => choice(a.id,a.name))].join("");
  const profileRows = agents.map((a) => `<li><button type="button" data-action="team-profile" data-id="${escapeHtml(a.id)}" class="home-person">
    ${portrait(a)}<span class="person-name"><strong>${escapeHtml(a.name)}</strong><small>${escapeHtml(a.role || "Personal agent")}</small></span>${icon("right")}</button></li>`).join("");
  const today = dateKey();
  const tasks = (state.tasks || []).filter((t) => !t.done);
  const appointments = (state.events || []).filter((e) => e.date >= today).map((e) => ({...e,time:e.start || ""}));
  const dated = [...appointments,...tasks.filter((t) => t.date)].sort((a,b) => a.date.localeCompare(b.date) || (a.time || "23:59").localeCompare(b.time || "23:59"));
  const placeholder = all ? "Message your team…" : `Message ${selected.name}…`;
  return `<div class="home-workspace">
    <section class="home-stage" aria-label="Start a conversation">
      <h1>Who are we talking to?</h1>
      <div class="voice-stage">${portrait(display,"stage-object")}</div>
      <form class="home-compose glass" id="home-compose">
        <textarea name="text" rows="2" maxlength="16000" aria-label="Message" placeholder="${escapeHtml(placeholder)}"></textarea>
        <div class="compose-controls"><details class="target-menu"><summary>${icon("user")}<span>${escapeHtml(target)}</span>${icon("right")}</summary><div role="menu">${menu}</div></details>
        <button type="submit" class="primary talk-button">${icon("chats")} Chat</button></div>
      </form>
    </section>
    <section class="home-team"><div class="home-section-head"><h2>Your agents</h2><button type="button" class="plain-action" data-action="new-agent">${icon("plus")} Add agent</button></div>
      ${profileRows ? `<ul class="home-people">${profileRows}</ul>` : '<p class="home-empty">Add your first agent.</p>'}
    </section>
    <div class="home-planners">${plannerSection("Calendar","calendar","calendar",dated,today)}${plannerSection("To-do","tasks","tasks",tasks.filter((t) => !t.date),today)}</div>
  </div>`;
}
