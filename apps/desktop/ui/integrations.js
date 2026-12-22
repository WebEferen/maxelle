import { integrationRequest, native } from "./platform.js";
import { action, escapeText as e, field, icon, titleBlock } from "./view-helpers.js";

const previewCatalog = [
  { id: "github", name: "GitHub", kind: "mcp", description: "Read repository information and approved tools.", requiresToken: true },
  { id: "github-webhook", name: "GitHub webhooks", kind: "github-webhook", description: "Receive repository events." },
  { id: "microsoft-learn", name: "Microsoft Learn", kind: "mcp", description: "Search and read Microsoft technical documentation." },
];
let catalog = previewCatalog;
let installed = [];
let events = [];
let status = native ? "idle" : "preview";
let problem = "";
let inboxProblem = false;
let generation = 0;
const pending = new Set();
const toolsById = new Map();

const button = (cmd, label, id = "", css = "soft", disabled = false) =>
  action("integration-" + cmd, label, { id, className: css, disabled });
const apiPath = (record, suffix = "") => "/v1/integrations/" + encodeURIComponent(record.id) + suffix;
const installFor = (provider) => installed.find((item) => item.provider === provider);
const findRecord = (id) => installed.find((item) => item.id === id);
const formatTime = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-US");
};

export async function loadIntegrations(ctx) {
  const request = ++generation;
  if (!ctx.native) {
    status = "preview";
    ctx.render();
    return;
  }
  status = "loading";
  problem = "";
  ctx.render();
  try {
    const [config, inbox] = await Promise.allSettled([
      integrationRequest("GET", "/v1/integrations"),
      integrationRequest("GET", "/v1/inbox"),
    ]);
    if (generation !== request) return;
    if (config.status !== "fulfilled") throw config.reason;
    installed = config.value.integrations;
    catalog = config.value.catalog;
    events = inbox.status === "fulfilled" ? inbox.value.events : [];
    inboxProblem = inbox.status === "rejected";
    status = "ready";
  } catch {
    if (generation !== request) return;
    status = "failed";
    problem = "Jinx could not reach the integrations service on this computer.";
  }
  ctx.render();
}

function installButton(provider, label) {
  const record = installFor(provider);
  return record ? button("detail", label + " settings", record.id)
    : button("install", label, provider, "soft", status !== "ready");
}

function tile(name, glyph, summary, actions) {
  return `<article class="integration-tile"><div class="integration-title"><span class="integration-mark">${icon(glyph)}</span><h3>${e(name)}</h3></div><p>${e(summary)}</p><div class="integration-tags">${actions}</div></article>`;
}

function catalogTiles() {
  const github = catalog.find((item) => item.id === "github");
  const webhook = catalog.find((item) => item.id === "github-webhook");
  const result = [];
  if (github || webhook) {
    const actions = (github ? installButton("github", "MCP") : "") + (webhook ? installButton("github-webhook", "Webhook") : "");
    result.push(tile("GitHub", "chats", "Read repository information with MCP, or receive repository events through a webhook.", actions));
  }
  for (const item of catalog.filter((entry) => entry.id !== "github" && entry.id !== "github-webhook")) {
    const isMcp = item.kind === "mcp";
    const current = installFor(item.id);
    const command = current ? button("detail", "Settings", current.id)
      : button("install", isMcp ? "Install MCP" : "Set up webhook", item.id, "soft", status !== "ready");
    result.push(tile(item.name, isMcp ? "team" : "bell", item.description || (isMcp ? "Remote MCP server." : "Incoming event webhook."), command));
  }
  return result.join("");
}

function displayUrl(value) {
  try {
    const url = new URL(value);
    return url.origin + url.pathname;
  } catch { return ""; }
}

function installedList() {
  if (!installed.length) return '<p class="home-empty">No integrations installed.</p>';
  return `<div class="list">${installed.map((r) =>
    `<button type="button" class="row integration-row" data-action="integration-detail" data-id="${e(r.id)}">
      <span class="integration-mark">${icon(r.kind === "mcp" ? "team" : "bell")}</span>
      <span class="row-body"><strong>${e(r.name)}</strong><small>${e(r.kind === "mcp" ? displayUrl(r.url) : r.webhookPath)}</small></span>
      <span class="pill">${r.kind === "mcp" ? "MCP" : "Webhook"}</span>${icon("right")}</button>`
  ).join("")}</div>`;
}

function inboxView() {
  if (inboxProblem) return '<p class="home-empty">The event inbox could not be loaded.</p>';
  if (!events.length) return '<p class="home-empty">Incoming webhook deliveries will appear here.</p>';
  return `<div class="list">${events.map((item) => `<div class="row integration-row" tabindex="-1" data-delivery-id="${e(item.id)}">${icon("bell")}<div class="row-body"><strong>${e(item.summary || item.type)}</strong><small>${e([item.repository,formatTime(item.receivedAt)].filter(Boolean).join(" · "))}</small></div></div>`).join("")}</div>`;
}

export function integrationView() {
  return `<section class="page integrations-page">${titleBlock("Integrations","",button("custom","Add custom MCP","","primary",status !== "ready"))}
    <p class="integration-intro">Connect the services your team can read and choose which events reach your inbox.</p>
    ${status === "preview" ? '<p class="notice">Open the desktop app to install integrations and receive events.</p>' : ""}
    ${status === "failed" ? `<div class="notice">${e(problem)} ${button("reload","Retry")}</div>` : ""}
    ${status === "loading" ? '<p class="small muted" role="status">Loading integrations…</p>' : ""}
    <section class="integration-section"><div class="integration-section-head"><h2>Catalog</h2></div><div class="integration-catalog">${catalogTiles()}</div></section>
    ${status === "ready" ? `<section class="integration-section"><div class="integration-section-head"><h2>Installed</h2></div>${installedList()}</section><section class="integration-section" id="event-inbox" tabindex="-1"><div class="integration-section-head"><h2>Event inbox</h2>${button("reload","Refresh")}</div>${inboxView()}</section>` : ""}
  </section>`;
}

function requireReady(ctx) {
  if (!ctx.native || status !== "ready") throw new Error("Open an available desktop integrations service to continue.");
}

function passwordField(required) {
  return field(required ? "Access token" : "Access token (optional)", '<input type="password" name="token" autocomplete="off" spellcheck="false" maxlength="8192"'+(required?' required':'')+'>');
}

function openInstall(ctx, provider, record) {
  const custom = provider === "custom";
  const mcp = custom || record.kind === "mcp";
  const content = custom
    ? field("Server name",'<input name="name" required maxlength="80" placeholder="My MCP server">')+
      field("HTTPS endpoint",'<input name="url" type="url" required placeholder="https://example.com/mcp" autocomplete="off" spellcheck="false">')
    : `<p class="muted small">${e(record.description || record.name)}</p>`;
  ctx.modal(custom ? "Add a custom MCP server" : "Connect " + record.name,
    `<form class="stack" id="integration-install" data-id="${e(provider)}">${content}${custom || record.requiresToken ? passwordField(!custom) : ""}
      <p class="integration-field-help">${custom ? "Use a trusted HTTPS endpoint. Tools marked read-only by a custom server still run on that server." : "Use a token with only the permissions this integration needs."}</p>
      <button class="primary" type="submit">${mcp ? "Install MCP" : "Set up webhook"}</button></form>`);
}

async function once(key, work) {
  if (pending.has(key)) return;
  pending.add(key);
  try { await work(); } finally { pending.delete(key); }
}

async function createIntegration(ctx, provider, input = {}) {
  const config = catalog.find((item) => item.id === provider);
  const custom = provider === "custom";
  if (!custom && !config) throw new Error("This integration is no longer available.");
  if (!custom && installFor(provider)) { showDetails(ctx,installFor(provider)); return; }
  const id = custom ? "custom-" + crypto.randomUUID().slice(0,12) : provider;
  const body = { id, provider, name: custom ? input.name : config.name, kind: custom ? "mcp" : config.kind };
  if (custom) {
    const url = new URL(input.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Enter an HTTPS endpoint without embedded credentials.");
    body.url = url.href;
  } else if (config.url) body.url = config.url;
  if (input.token) body.token = input.token;
  const result = await integrationRequest("POST","/v1/integrations",body);
  delete body.token;
  await loadIntegrations(ctx);
  if (result.webhookSecret) showWebhookSetup(ctx,result.integration,result.webhookSecret);
  else {
    ctx.close();
    ctx.notice(result.integration.name+" installed.");
  }
}

function showWebhookSetup(ctx, record, secret) {
  const github = record.kind === "github-webhook";
  ctx.modal("Configure the webhook",
    `<div class="integration-detail"><p>${github ? "In your repository settings, add a webhook that forwards signed GitHub events to this route." : "Configure the event sender to deliver signed events to this route."} Remote senders require a public HTTPS ingress.</p>
    <div><strong>Payload route</strong><code>${e(record.webhookPath)}</code></div>
    <p class="small muted">${github ? "Select application/json and the GitHub event types you want to receive." : "Use the signing format specified by the event sender and the Jinx integration."}</p>
    <label class="field"><span>Signing secret · shown once</span><input id="integration-once-secret" type="password" readonly autocomplete="off"></label>
    <div class="integration-detail-actions">${button("reveal-secret","Show secret")}${button("copy-secret","Copy secret")}${action("close","Done",{className:"primary"})}</div></div>`);
  const input = document.getElementById("integration-once-secret");
  if (input) {
    input.value = secret;
    input.closest("dialog")?.addEventListener("close",()=>{input.value="";},{once:true});
  }
}

function showDetails(ctx,r) {
  const mcp = r.kind === "mcp";
  ctx.modal(r.name,`<div class="integration-detail">
    <div><strong>${mcp?"MCP endpoint":"Webhook route"}</strong><code>${e(mcp?displayUrl(r.url):r.webhookPath)}</code></div>
    <p class="small muted">${mcp ? (r.hasToken ? "Access token configured." : "No access token configured.") : "Forward a public HTTPS endpoint to this route to receive signed deliveries. Select your event types at the source."}</p>
    <div class="integration-detail-actions">${mcp ? button("tools","Browse read tools",r.id,"primary")+button("test","Check connection",r.id)+button("edit","Edit settings",r.id) : ""}${button("remove","Remove",r.id)}</div></div>`);
}

async function showTools(ctx,r) {
  const response = await integrationRequest("POST",apiPath(r,"/tools"),{});
  const tools = response.tools.filter((t) => t.readOnly === true);
  toolsById.set(r.id,tools);
  const rows = tools.map((t,i) => `<li><strong>${e(t.name)}</strong><small>${e(t.description || "")}</small>${button("tool","Open",r.id+":"+i)}</li>`).join("");
  ctx.modal("Read tools", `<div class="integration-detail"><p class="muted small">${e(r.name)}</p>${rows ? '<ul class="integration-tools">'+rows+'</ul>' : '<p>No eligible read tools were returned.</p>'}</div>`);
}

function openTool(ctx,id) {
  const [recordId,index] = id.split(":");
  const tool = toolsById.get(recordId)?.[Number(index)];
  if (!tool || !findRecord(recordId)) throw new Error("Reload the tool list.");
  ctx.modal(tool.name,`<form id="integration-call" data-id="${e(id)}" class="stack">
    <p class="small muted">${e(tool.description || "")}</p>
    <details><summary>Input schema</summary><pre class="integration-result">${e(JSON.stringify(tool.inputSchema || {},null,2))}</pre></details>
    ${field("JSON arguments",'<textarea name="arguments" rows="5" required spellcheck="false">{}</textarea>')}
    <button class="primary" type="submit">Run read tool</button></form>`);
}

export async function integrationAction(actionName,id,ctx) {
  if (actionName === "integration-reload") return loadIntegrations(ctx);
  if (actionName === "integration-copy-secret" || actionName === "integration-reveal-secret") {
    const input = document.getElementById("integration-once-secret");
    if (!input) return;
    if (actionName === "integration-copy-secret") {
      try { await navigator.clipboard.writeText(input.value); ctx.notice("Signing secret copied."); }
      catch { input.type="text"; input.focus(); input.select();ctx.notice("Select and copy the signing secret."); }
    } else {
      input.type=input.type==="password"?"text":"password";
      const control = input.closest("dialog")?.querySelector('[data-action="integration-reveal-secret"]');
      if(control) { control.textContent=input.type==="password"?"Show secret":"Hide secret"; control.setAttribute("aria-label",control.textContent); }
    }
    return;
  }
  requireReady(ctx);
  if (actionName === "integration-custom") return openInstall(ctx,"custom",{});
  if (actionName === "integration-install") {
    const config = catalog.find((entry) => entry.id === id);
    if (!config) throw new Error("Reload the catalog.");
    if (config.requiresToken) return openInstall(ctx,id,config);
    return once("install:"+id,()=>createIntegration(ctx,id));
  }
  if (actionName === "integration-tool") return openTool(ctx,id);
  const r = findRecord(id);
  if (!r) throw new Error("This integration is no longer installed.");
  if (actionName === "integration-detail") return showDetails(ctx,r);
  if (actionName === "integration-edit" && r.kind === "mcp") {
    ctx.modal("MCP settings", `<form class="stack" id="integration-update" data-id="${e(id)}">
      ${field("Name",'<input required maxlength="80" name="name" value="'+e(r.name)+'">')}
      ${passwordField(false)}<p class="integration-field-help">Leave the field empty to keep the current token.</p>
      ${r.hasToken ? '<label><input type="checkbox" name="clearToken"> Remove stored token</label>' : ""}
      <button type="submit" class="primary">Save settings</button></form>`);
    return;
  }
  if (actionName === "integration-tools") return once("tools:"+id,()=>showTools(ctx,r));
  if (actionName === "integration-test") {
    const outcome=await integrationRequest("POST",apiPath(r,"/test"),{});
    ctx.modal("Connection check",`<div class="integration-detail"><strong>${outcome.ok?"Connected":"Could not connect"}</strong><p>${e(outcome.detail || "")}</p></div>`);
  }
  if (actionName === "integration-remove") {
    ctx.modal("Remove integration",`<p>Remove ${e(r.name)} from this device?</p><div class="actions">${action("close","Cancel")}${button("confirm-remove","Remove integration",id,"primary")}</div>`);
  }
  if (actionName === "integration-confirm-remove") {
    return once("remove:"+id,async()=>{
      await integrationRequest("DELETE",apiPath(r));
      toolsById.delete(id);
      ctx.close();
      await loadIntegrations(ctx);
      ctx.notice("Integration removed.");
    });
  }
}

export async function integrationSubmit(form,ctx) {
  requireReady(ctx);
  const id = form.dataset.id;
  const data = new FormData(form);
  if (form.id === "integration-install") {
    const token = String(data.get("token") || "").trim();
    if (form.elements.token) form.elements.token.value="";
    return once("install:"+id,()=>createIntegration(ctx,id,{
      name:String(data.get("name") || "").trim(),url:String(data.get("url") || "").trim(),token,
    }));
  }
  if (form.id === "integration-update") {
    const r=findRecord(id);
    if (!r || r.kind !== "mcp") throw new Error("Reload your integrations.");
    const body = {id, provider:r.provider, kind:r.kind, name:String(data.get("name")||"").trim(), url:r.url};
    const token = String(data.get("token") || "").trim();
    if (form.elements.token) form.elements.token.value="";
    if (token && data.has("clearToken")) throw new Error("Choose either a new token or removal.");
    if (token || data.has("clearToken")) body.token=token;
    return once("update:"+id,async()=>{
      await integrationRequest("POST","/v1/integrations",body);
      delete body.token;
      toolsById.delete(id);
      ctx.close();
      await loadIntegrations(ctx);
      ctx.notice("Integration settings saved.");
    });
  }
  if (form.id === "integration-call") {
    const [key, idx] = id.split(":");
    const r=findRecord(key);
    const tool=toolsById.get(key)?.[Number(idx)];
    if (!r || !tool?.readOnly) throw new Error("Reload the tool list.");
    let args;
    try { args = JSON.parse(String(data.get("arguments"))); }
    catch { throw new Error("Enter a valid JSON object."); }
    if (!args || Array.isArray(args) || typeof args !== "object") throw new Error("Arguments must be a JSON object.");
    return once("call:"+id,async()=>{
      const response=await integrationRequest("POST",apiPath(r,"/call"),{name:tool.name,arguments:args});
      ctx.modal(tool.name,`<div class="integration-detail"><strong>Result</strong><pre class="integration-result">${e(typeof response.result==="string" ? response.result : JSON.stringify(response.result,null,2))}</pre></div>`);
    });
  }
}
