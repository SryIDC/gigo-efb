// VATSIM events: the list, reminders, and optional Discord posts for new ones.
import { $, h, empty, toast, notify, read, write } from "./ui.js";

const desktop = window.flightdeckBuildInfo;
let api = null;
let networkEvents = [];
const EVENT_INTEREST_KEY = "flightdeck.vatsim.events.interested.v1";
let interestedEvents = read(EVENT_INTEREST_KEY, {});
const EVENT_REMIND_KEY = "flightdeck.vatsim.events.reminders.v1";
let remindEvents = read(EVENT_REMIND_KEY, {});
const DISCORD_PREF_KEY = "flightdeck.vatsim.events.discord.v1";
let discordPrefs = read(DISCORD_PREF_KEY, { enabled:false, url:"", sentIds:null });
const saveInterested = () => write(EVENT_INTEREST_KEY, interestedEvents);
function toggleEventReminder(event, button) {
  const id=String(event.id ?? event.name ?? ""); if(!id)return;
  if(remindEvents[id]) { delete remindEvents[id]; write(EVENT_REMIND_KEY,remindEvents); button.textContent="🔔 Remind me"; button.classList.remove("interested"); toast("Event reminder turned off."); return; }
  const start=new Date(event.start_time).getTime(); if(!Number.isFinite(start)||start<=Date.now()){toast("This event has already started or has an invalid start time.");return;}
  remindEvents[id]={id,name:event.name||"VATSIM event",start_time:event.start_time,notified:{}}; write(EVENT_REMIND_KEY,remindEvents);
  if("Notification" in window&&Notification.permission==="default")Notification.requestPermission().catch(()=>{});
  button.textContent="🔔 Reminder on";button.classList.add("interested");toast("Reminder enabled. You’ll get alerts 2 hours, 1 hour and 30 minutes before the event while the app is running.");checkEventReminders();
}
function toggleEventInterest(event, button) {
  const id = String(event.id ?? event.name ?? "");
  if (!id) return;
  if (interestedEvents[id]) {
    delete interestedEvents[id]; saveInterested();
    button.textContent = "♡ Interested"; button.classList.remove("interested");
    toast("Removed from your interested events.");
    return;
  }
  interestedEvents[id] = { id, name: event.name || "VATSIM event", start_time: event.start_time };
  saveInterested(); button.textContent = "♥ Interested"; button.classList.add("interested");
}
function checkEventReminders() {
  const now = Date.now(); let changed = false;
  const reminders = [{ key: "2h", ms: 2 * 60 * 60 * 1000 }, { key: "1h", ms: 60 * 60 * 1000 }, { key: "30m", ms: 30 * 60 * 1000 }];
  for (const [id, item] of Object.entries(remindEvents)) {
    const start = new Date(item.start_time).getTime();
    if (!Number.isFinite(start)) continue;
    if (!item.notified || typeof item.notified !== "object") item.notified = {};
    // Opening the app shortly before an event gives one alert, not one for every time already passed.
    const due = reminders.filter(r => !item.notified[r.key] && now >= start - r.ms && now < start);
    if (due.length) {
      const minutes = Math.max(1, Math.round((start - now) / 60000));
      const away = minutes >= 90 ? `${Math.round(minutes / 60)} hours` : minutes >= 55 && minutes <= 65 ? "1 hour" : `${minutes} minutes`;
      notify({ page: "events", title: `${item.name} in ${away}`, text: `Starts ${eventDate(item.start_time)}`, tag: `vatsim-event-${id}` });
      for (const r of due) item.notified[r.key] = true;
      changed = true;
    }
    if (now > start + 24 * 60 * 60 * 1000) { delete remindEvents[id]; changed = true; }
  }
  if (changed) write(EVENT_REMIND_KEY, remindEvents);
}
const eventDate = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? "Time not available" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC"; };
function renderEvents() {
  const query = $("eventsSearch").value.trim().toLowerCase(), type = $("eventsType").value;
  const filtered = networkEvents.filter(event => {
    const airports = (event.airports || []).map(a => a.icao).join(" ");
    const organizers = (event.organisers || []).map(o => [o.region,o.division,o.subdivision].filter(Boolean).join(" ")).join(" ");
    return (!type || event.type === type) && [event.name,event.type,event.short_description,event.description,airports,organizers].join(" ").toLowerCase().includes(query);
  });
  $("eventsGrid").replaceChildren(...filtered.map(event => {
    const airports = (event.airports || []).map(a => a.icao).filter(Boolean).join(" · ");
    const organizers = (event.organisers || []).map(o => [o.region,o.division,o.subdivision].filter(Boolean).join(" / ")).filter(Boolean).join(", ");
    const banner = event.banner && /^https:\/\//i.test(event.banner) ? h("img", { className: "event-banner", src: event.banner, alt: "", loading: "lazy" }) : null;
    const routeList = (event.routes || []).map(route => (route.departure || "?") + " → " + (route.arrival || "?") + (route.route ? " · " + route.route : "")).join("\n");
    const description = String(event.short_description || event.description || "No event description provided.").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();
    const link = /^https:\/\/(my\.vatsim\.net|vatsim\.net)\//i.test(event.link || "") ? event.link : "https://my.vatsim.net/events";
    return h("article", { className: "card event-card" }, banner,
      h("div", { className: "row between" }, h("span", { className: "chip" }, event.type || "Event"), h("span", { className: "muted" }, "#" + (event.id ?? ""))),
      h("h2", {}, event.name || "Untitled event"),
      h("p", { className: "event-time" }, "START · " + eventDate(event.start_time)),
      h("p", { className: "event-time" }, "END · " + eventDate(event.end_time)),
      airports ? h("p", { className: "event-airports" }, "✈ " + airports) : null,
      organizers ? h("p", { className: "muted" }, "Organised by " + organizers) : null,
      h("p", { className: "event-description" }, description || "Event details available on VATSIM."),
      routeList ? h("details", {}, h("summary", {}, "Published routes"), h("pre", { className: "event-routes" }, routeList)) : null,
      h("div", { className: "row event-actions" },
        h("button", { className: "btn" + (interestedEvents[String(event.id ?? event.name ?? "")] ? " interested" : ""), onclick: e => toggleEventInterest(event, e.currentTarget) }, interestedEvents[String(event.id ?? event.name ?? "")] ? "♥ Interested" : "♡ Interested"),
        new Date(event.start_time) > Date.now() && h("button", { className: "btn" + (remindEvents[String(event.id ?? event.name ?? "")] ? " interested" : ""), onclick: e => toggleEventReminder(event, e.currentTarget) }, remindEvents[String(event.id ?? event.name ?? "")] ? "🔔 Reminder on" : "🔔 Remind me"),
        h("a", { className: "btn primary", href: link, target: "_blank", rel: "noopener noreferrer" }, "Event details ↗")));
  }));
  $("eventsStatus").textContent = filtered.length ? "Showing " + filtered.length + " of " + networkEvents.length + " current and upcoming events · Times shown in UTC." : networkEvents.length ? "No events match your search." : "No events available yet.";
}
async function loadEvents() {
  $("eventsRefresh").disabled = true; $("eventsStatus").textContent = "Fetching current and upcoming VATSIM events…";
  try {
    let result;
    if (desktop?.events) result = await desktop.events();
    else result = await api("events", {}).catch(() => null);
    // Static hosting such as GitHub Pages has no /api, so ask VATSIM directly there.
    if (!desktop?.events && result?.status !== 200) { const response = await fetch("https://my.vatsim.net/api/v2/events/latest", { headers: { Accept: "application/json" }, cache: "no-store" }); result = { status: response.status, body: await response.json() }; }
    if (result.status !== 200) throw new Error(result.body?.error || "VATSIM Events API request failed.");
    networkEvents = Array.isArray(result.body.events) ? result.body.events : Array.isArray(result.body.data) ? result.body.data : [];
    networkEvents.sort((a,b) => new Date(a.start_time) - new Date(b.start_time));
    renderEvents();
    notifyDiscordNewEvents(networkEvents);
  } catch (error) { $("eventsStatus").textContent = "Could not load events: " + error.message; $("eventsGrid").replaceChildren(empty("Check your internet connection and refresh. Events are provided by VATSIM.")); }
  finally { $("eventsRefresh").disabled = false; }
}
$("eventsRefresh").onclick = loadEvents;
$("eventsSearch").oninput = renderEvents;
$("eventsType").onchange = renderEvents;

// ---------- Optional Discord event updates ----------
// Webhook URL is user-provided, stored locally, and never sent to our own server.
function validDiscordWebhook(value) { try { const u = new URL(value); const parts = u.pathname.split("/"); return u.protocol === "https:" && u.hostname === "discord.com" && parts[1] === "api" && parts[2] === "webhooks" && /^\d+$/.test(parts[3] || "") && Boolean(parts[4]); } catch { return false; } }
function saveDiscordSettings() {
  const enabled=$("discordEvents").checked, url=$("discordWebhook").value.trim();
  if(enabled&&!validDiscordWebhook(url)){ $("discordStatus").textContent="Enter a valid Discord webhook URL (discord.com/api/webhooks/…)."; return false; }
  // Start from the events already published, so switching this on does not post all of them.
  if(enabled&&!discordPrefs.enabled)discordPrefs.sentIds=networkEvents.length?networkEvents.map(e=>String(e.id)):null;
  discordPrefs={...discordPrefs,enabled,url};write(DISCORD_PREF_KEY,discordPrefs);$("discordStatus").textContent=enabled?"Discord event updates enabled. URL is stored locally.":"Webhook saved but disabled.";return true;
}
async function postDiscord(payload) {
  if(!validDiscordWebhook(discordPrefs.url))throw new Error("Invalid Discord webhook URL.");
  const response=await fetch(discordPrefs.url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  if(!response.ok)throw new Error("Discord webhook returned HTTP "+response.status);
}
async function notifyDiscordNewEvents(events) {
  if(!discordPrefs.enabled||!validDiscordWebhook(discordPrefs.url))return;
  if(!discordPrefs.sentIds){discordPrefs.sentIds=events.map(e=>String(e.id));write(DISCORD_PREF_KEY,discordPrefs);return;}
  const sent=new Set(discordPrefs.sentIds);
  const fresh=events.filter(e=>e.id!=null&&!sent.has(String(e.id))&&new Date(e.start_time).getTime()>Date.now());
  if(!fresh.length)return;
  // Keep webhook posts bounded; only newly seen events, max 5 per refresh.
  for(const event of fresh.slice(0,5)) {
    try { await postDiscord({embeds:[{title:String(event.name||"VATSIM event").slice(0,256),description:String(event.short_description||"New VATSIM event published.").replace(/<[^>]*>/g," ").slice(0,1500),url:(()=>{try{const u=new URL(event.link||"");return u.protocol==="https:"&&(u.hostname==="my.vatsim.net"||u.hostname==="vatsim.net")?u.href:"https://my.vatsim.net/events";}catch{return "https://my.vatsim.net/events";}})(),color:5814783,fields:[{name:"Starts (UTC)",value:eventDate(event.start_time),inline:true},{name:"Airports",value:(event.airports||[]).map(a=>a.icao).filter(Boolean).join(", ").slice(0,200)||"Not specified",inline:true}],footer:{text:"Flight EFB · VATSIM event feed"}}]});sent.add(String(event.id)); }
    catch(error){$("discordStatus").textContent="Webhook delivery failed: "+error.message;break;}
  }
  discordPrefs.sentIds=[...sent].slice(-500);write(DISCORD_PREF_KEY,discordPrefs);
}
$("discordEvents").checked=!!discordPrefs.enabled;$("discordWebhook").value=discordPrefs.url||"";
$("saveDiscord").onclick=()=>{if(saveDiscordSettings())toast("Discord webhook settings saved.");};
$("testDiscord").onclick=async()=>{if(!saveDiscordSettings())return;try{await postDiscord({content:"Flight EFB Discord webhook test — event updates are configured."});$("discordStatus").textContent="Test message sent successfully.";toast("Discord test message sent.");}catch(error){$("discordStatus").textContent="Webhook test failed: "+error.message;}};

export function showEvents() { if (!networkEvents.length) loadEvents(); }
export function initEvents(request) {
  api = request;
  setInterval(checkEventReminders, 30000); checkEventReminders();
  if (discordPrefs.enabled) loadEvents();
  setInterval(() => { if (discordPrefs.enabled) loadEvents(); }, 15 * 60000);
}
