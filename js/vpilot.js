// vPilot inbox. Messages come from the FLIGHTDECK vPilot plugin through the desktop app.
import { clearanceFromMessage } from "./taxi-route.js";
import { $, h, empty, toast, readText, write } from "./ui.js";

const AUTO_KEY = "flightdeck.vpilot.autostart.v1";
const desktop = window.flightdeckBuildInfo;
const LABELS = { radio: "Text radio", private: "Private", broadcast: "Broadcast", selcal: "SELCAL", controller: "Controller" };
// Controllers logging on and off are worth listing, but not worth an alert.
const ALERTS = new Set(["radio", "private", "broadcast", "selcal"]);
let messages = [], status = { running: false };

const unread = () => messages.filter(m => m.unread && ALERTS.has(m.type)).length;
function clock(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : `${d.toISOString().slice(11, 16)}Z`;
}
function renderStatus() {
  const chip = $("vpilotBridgeStatus"), network = status.network;
  // Before the first connection notice, a message is itself the sign that the plugin works.
  const online = network ? network.connected : !!status.lastSeen;
  chip.textContent = !status.running ? "Bridge off" : online ? (network?.callsign ? `Connected · ${network.callsign}` : "Receiving") : network ? "vPilot offline" : "Waiting for vPilot";
  chip.className = `chip ${status.running && online ? "ok" : "warn"}`;
  $("vpilotStart").textContent = status.running ? "Stop bridge" : "Start bridge";
  $("vpilotHelp").textContent = status.error ? status.error
    : !status.running ? "Start the bridge to receive vPilot messages here. The plugin has to be installed in vPilot once."
      : status.lastSeen ? `Last message from vPilot at ${clock(status.lastSeen)}.`
        : "Bridge is running and the plugin settings are saved. Install the plugin in vPilot's Plugins folder if you have not yet, then restart vPilot.";
  $("vpilotHelp").classList.toggle("error", !!status.error);
}
function renderMessages() {
  const filter = $("vpilotMessageFilter").value;
  const shown = messages.filter(m => filter === "all" || (filter === "unread" ? m.unread : m.type === filter));
  $("vpilotInbox").replaceChildren(...(shown.length ? shown.map(m => h("article", { className: `vpilot-message${m.unread ? " unread" : ""}` },
    h("time", {}, clock(m.time)),
    h("div", {}, h("b", {}, m.from || "Unknown"), h("small", { className: "muted" }, m.to && m.type === "private" ? `to ${m.to}` : LABELS[m.type] || m.type)),
    h("span", {}, m.frequency || "—"),
    h("div", { className: "vpilot-message-text" }, m.text, clearanceButton(m))))
    : [empty(messages.length ? "No messages match this filter." : "Incoming text radio, private messages, broadcasts and SELCAL alerts appear here.")]));
  $("vpilotMarkAllRead").disabled = !messages.some(m => m.unread);
  $("vpilotClearMessages").disabled = !messages.length;
  const count = unread(), badge = $("vpilotBadge");
  badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = !count;
}
let useClearance = () => {};
/** A message with a taxi route in it can go straight onto the moving map. */
function clearanceButton(m) {
  const clearance = ["radio", "private"].includes(m.type) ? clearanceFromMessage(m.text) : null;
  return clearance && h("div", {}, h("button", { className: "btn small", type: "button", onclick: () => useClearance(clearance) }, `Draw taxi route · ${clearance.tokens.join(" ")}`));
}
async function start() {
  $("vpilotStart").disabled = true;
  status = await desktop.vpilotStart();
  messages = await desktop.vpilotMessages();
  $("vpilotStart").disabled = false;
  renderStatus(); renderMessages();
}

export function initVpilot(onClearance) {
  useClearance = onClearance;
  $("vpilotMessageFilter").onchange = renderMessages;
  if (!desktop?.vpilotStart) {
    renderStatus(); renderMessages();
    $("vpilotBridgeStatus").textContent = "Desktop app only";
    $("vpilotHelp").textContent = "The vPilot bridge works in the Windows desktop app.";
    $("vpilotStart").disabled = $("vpilotAuto").disabled = true;
    return;
  }
  desktop.onVpilotEvent(event => {
    if (event.type === "status") { status = event.status; renderStatus(); return; }
    messages = [event.message, ...messages].slice(0, 500);
    status = { ...status, lastSeen: new Date().toISOString() };
    if (ALERTS.has(event.message.type) && $("page-vpilot").hidden) toast(`vPilot · ${event.message.from}: ${event.message.text.slice(0, 120)}`);
    renderStatus(); renderMessages();
  });
  $("vpilotStart").onclick = async () => { if (!status.running) return start(); status = await desktop.vpilotStop(); renderStatus(); };
  $("vpilotMarkAllRead").onclick = async () => { messages = await desktop.vpilotMarkRead(); renderMessages(); };
  $("vpilotClearMessages").onclick = async () => { messages = await desktop.vpilotClear(); renderMessages(); };
  $("vpilotAuto").checked = readText(AUTO_KEY) === "1";
  $("vpilotAuto").onchange = event => write(AUTO_KEY, event.target.checked ? "1" : "0");
  renderStatus(); renderMessages();
  if ($("vpilotAuto").checked) start();
}
