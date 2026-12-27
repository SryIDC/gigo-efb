// vPilot inbox. Messages come from the bridge plugin inside vPilot, through the desktop app.
import { clearanceFromMessage } from "./taxi-route.js";
import { $, h, empty, notify, readText, write } from "./ui.js";

const AUTO_KEY = "flightdeck.vpilot.autostart.v1";
const desktop = window.flightdeckBuildInfo;
const LABELS = { radio: "Text radio", private: "Private", broadcast: "Broadcast", selcal: "SELCAL", controller: "Controller" };
let messages = [], status = { running: false }, plugin = null, note = "";

const named = (m, callsign) => !!callsign && m.text.toUpperCase().includes(callsign.toUpperCase());
/** Worth interrupting for: sent to you, or your callsign on the radio. Other radio text is only listed. */
const forMe = m => !m.mine && (["private", "broadcast", "selcal"].includes(m.type) || (m.type === "radio" && named(m, status.network?.callsign || m.to)));
function clock(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : `${d.toISOString().slice(11, 16)}Z`;
}
const online = () => status.running && status.plugin && !!status.network?.connected;

function renderStatus() {
  const { network } = status, chip = $("vpilotBridgeStatus");
  const [label, style] = !status.running ? ["Bridge off", "warn"] : !status.plugin ? ["Waiting for vPilot", "warn"] : online() ? [`Connected${network.callsign ? ` · ${network.callsign}` : ""}`, "ok"] : ["vPilot open, not on VATSIM", ""];
  chip.textContent = label; chip.className = `chip ${style}`;
  $("vpilotStart").textContent = status.running ? "Stop bridge" : "Start bridge";
  const install = $("vpilotInstall");
  install.hidden = !plugin || plugin.current || !plugin.available;
  install.textContent = plugin?.installed ? "Update plugin" : "Install plugin in vPilot";
  const problem = status.error || (plugin && !plugin.available ? "This copy of the app was built without the vPilot plugin. The installed Windows version includes it." : "");
  $("vpilotHelp").textContent = problem || note
    || (plugin && !plugin.installed ? "Install the plugin once. It lets vPilot pass its messages to this app."
      : plugin && !plugin.current ? "A newer version of the plugin came with this app. Close vPilot, then update it."
        : plugin?.stray?.length ? "Another add-on left a file in vPilot's Plugins folder that stops plugins from loading. Choose Repair."
          : !status.running ? "The plugin is installed. Start the bridge to receive messages."
            : !status.plugin ? "Waiting for vPilot. Open it, or restart it if it was open when the plugin was installed."
              : online() ? "Messages arrive here as vPilot gets them. Replies go out through vPilot." : "vPilot is running. Connect it to VATSIM.");
  $("vpilotHelp").classList.toggle("error", !!problem);
  if (plugin?.current && plugin.stray?.length) { install.hidden = false; install.textContent = "Repair"; }
  $("vpilotSend").disabled = !online();
  $("vpilotText").disabled = $("vpilotTo").disabled = !online();
  $("vpilotText").placeholder = online() ? "Type a reply" : "Connect vPilot to VATSIM to reply";
}
function renderMessages() {
  const filter = $("vpilotMessageFilter").value;
  const shown = messages.filter(m => (filter === "all" ? true : filter === "unread" ? m.unread : m.type === filter));
  $("vpilotInbox").replaceChildren(...(shown.length ? shown.map(m => h("article", { className: `vpilot-message${m.unread ? " unread" : ""}${m.mine ? " mine" : ""}` },
    h("time", {}, clock(m.time)),
    h("div", {}, h("b", {}, m.mine ? "Me" : m.from || "Unknown"), h("small", { className: "muted" }, m.mine && m.to ? `to ${m.to}` : LABELS[m.type] || m.type)),
    h("span", {}, m.frequency || "—"),
    h("div", { className: "vpilot-message-text" }, m.text, actions(m))))
    : [empty(messages.length ? "No messages match this filter." : "Text radio, private messages, broadcasts and SELCAL alerts appear here.")]));
  $("vpilotMarkAllRead").disabled = !messages.some(m => m.unread);
  $("vpilotClearMessages").disabled = !messages.length;
  const count = messages.filter(m => m.unread && forMe(m)).length, badge = $("vpilotBadge");
  badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = !count;
}
let useClearance = () => {};
function actions(m) {
  if (m.mine || !["radio", "private"].includes(m.type)) return null;
  const clearance = clearanceFromMessage(m.text);
  return h("div", { className: "row" },
    // A message with a taxi route in it can go straight onto the moving map.
    clearance && h("button", { className: "btn small", type: "button", onclick: () => useClearance(clearance) }, `Draw taxi route · ${clearance.tokens.join(" ")}`),
    h("button", { className: "btn small", type: "button", onclick: () => replyTo(m) }, "Reply"));
}
function replyTo(m) {
  $("vpilotTo").value = m.type === "private" ? m.from : "";
  $("vpilotText").focus();
}
async function send(event) {
  event.preventDefault();
  const text = $("vpilotText"), to = $("vpilotTo").value.trim(), button = $("vpilotSend");
  if (!text.value.trim()) return;
  button.disabled = true; $("vpilotSendNote").textContent = "Sending…";
  const result = await desktop.vpilotSend({ type: to ? "private" : "radio", to, text: text.value }).catch(error => ({ error: error.message }));
  $("vpilotSendNote").textContent = result.error ? `Not sent. ${result.error}` : `Sent ${to ? `to ${to.toUpperCase()}` : "on your radio frequency"} at ${clock(new Date())}.`;
  $("vpilotSendNote").classList.toggle("error", !!result.error);
  if (!result.error) text.value = ""; // what was typed stays when it did not go out
  button.disabled = !online();
}
function alertPilot(m) {
  if (!forMe(m)) return;
  const title = `${m.from}${m.frequency ? ` · ${m.frequency}` : ""}`;
  notify({ page: "vpilot", title, text: m.text.slice(0, 200), tag: m.id });
}
async function start() {
  $("vpilotStart").disabled = true;
  status = await desktop.vpilotStart();
  messages = await desktop.vpilotMessages();
  $("vpilotStart").disabled = false;
  renderStatus(); renderMessages();
}
async function install() {
  const button = $("vpilotInstall");
  button.disabled = true;
  const result = await desktop.vpilotInstall();
  button.disabled = false;
  plugin = result; note = result.error || "";
  if (result.ok) {
    note = "Plugin installed. Restart vPilot if it is open.";
    $("vpilotAuto").checked = true; write(AUTO_KEY, "1");
    if (!status.running) return start();
  }
  renderStatus();
}
/** Read in the game: the same as reading them here. */
export async function markMessagesRead() { if (desktop?.vpilotMarkRead) { messages = await desktop.vpilotMarkRead(); renderMessages(); } }
/** Called when the page is opened: vPilot or the plugin may have changed since. */
export async function showVpilot() {
  if (!desktop?.vpilotPlugin) return;
  plugin = await desktop.vpilotPlugin(); renderStatus();
}

export function initVpilot(onClearance) {
  useClearance = onClearance;
  $("vpilotMessageFilter").onchange = renderMessages;
  renderStatus(); renderMessages();
  if (!desktop?.vpilotStart) {
    $("vpilotBridgeStatus").textContent = "Desktop app only";
    $("vpilotHelp").textContent = "vPilot messages work in the Windows desktop app.";
    $("vpilotStart").disabled = $("vpilotAuto").disabled = true;
    return;
  }
  desktop.onVpilotEvent(event => {
    if (event.type === "status") { if (event.status.plugin) note = ""; status = event.status; renderStatus(); return; }
    messages = [event.message, ...messages].slice(0, 500);
    alertPilot(event.message);
    renderMessages();
  });
  $("vpilotStart").onclick = async () => { note = ""; if (!status.running) return start(); status = await desktop.vpilotStop(); renderStatus(); };
  $("vpilotInstall").onclick = install;
  $("vpilotReply").onsubmit = send;
  $("vpilotMarkAllRead").onclick = async () => { messages = await desktop.vpilotMarkRead(); renderMessages(); };
  $("vpilotClearMessages").onclick = async () => { messages = await desktop.vpilotClear(); renderMessages(); };
  $("vpilotAuto").checked = readText(AUTO_KEY) === "1";
  $("vpilotAuto").onchange = event => write(AUTO_KEY, event.target.checked ? "1" : "0");
  if ($("vpilotAuto").checked) start();
  showVpilot();
}
