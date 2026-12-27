// The desktop end of the tablet in the game: shares this flight with it and carries out what is asked there.
import { $, h, notify } from "./ui.js";
const desktop = window.flightdeckBuildInfo;
let status = null, handlers = {}, leaving = 0, told = false;
/** Sends a value to the game side. It is kept there until it changes. */
export const share = (key, value) => desktop?.gameSet?.(key, value === undefined ? null : JSON.parse(JSON.stringify(value)));
export const gameConnected = () => !!status?.connected;

function render() {
  const chip = $("gameState"), text = $("gameText"), install = $("gameInstall"), remove = $("gameRemove");
  if (!status) { chip.textContent = "Windows app only"; text.textContent = "The in-game tablet needs the Windows desktop app."; install.disabled = true; remove.hidden = true; return; }
  const { targets, available, installed, current } = status.install;
  chip.textContent = status.connected ? "Connected" : installed ? (current ? "Installed" : "Update ready") : "Not installed"; chip.className = `chip${status.connected ? " ok" : installed && !current ? " warn" : ""}`;
  install.textContent = installed ? "Update in-game version" : "Install in MSFS 2024"; install.hidden = installed && current; install.disabled = !available; remove.hidden = !installed;
  text.classList.toggle("error", !!status.error);
  text.textContent = status.error || (status.connected ? "The tablet in the game is linked. Flight, clearance, checklists and messages are the same on both."
    : !available ? "This copy was built without the in-game version. Run npm run ingame, or use the installed Windows version."
    : status.ok || (installed && current) ? `Installed in ${targets.map(t => t.folder).join(" and ")}. Restart MSFS, open the tablet in the cockpit and choose Flight EFB.`
    : installed ? "A newer version comes with this app. Close MSFS, then update." : "Optional. Puts Flight EFB on the tablet inside the cockpit too. This app works the same without it.");
  for (const f of handlers.changed || []) f();
}
export async function showGameLink() { if (desktop?.gameStatus) { const now = await desktop.gameStatus().catch(() => null); if (!now) return; status = { ...now, error: now.error || status?.error, ok: status?.ok }; render(); } }
export function onGameChange(f) { (handlers.changed ??= []).push(f); }

/** A short break, such as a loading screen, is not worth a message. */
function linkChanged() {
  clearTimeout(leaving);
  if (!gameConnected()) { leaving = setTimeout(() => { told = false; notify({ page: "sim", title: "In-game tablet disconnected", text: "It links up again by itself.", tag: "game" }); }, 15000); return; }
  if (!told) { told = true; notify({ page: "sim", title: "In-game tablet connected", text: "It shows this flight now.", tag: "game" }); }
}
export function initGameLink(actions) {
  handlers = { ...handlers, ...actions };
  render();
  if (!desktop?.gameStatus) return;
  $("gameInstall").onclick = async event => { event.target.disabled = true; status = await desktop.gameInstall(); render(); };
  $("gameRemove").onclick = async () => { status = await desktop.gameRemove(); render(); };
  desktop.onGameEvent(event => {
    if (event.type === "status") {
      const was = gameConnected(); status = { ...status, ...event.status, error: event.status.error || "" }; render();
      if (was !== gameConnected()) linkChanged();
    } else if (event.type === "do") actions[event.name]?.(event.args);
    else if (event.type === "event" && event.name === "touch") actions.touch?.(event.data);
  });
  showGameLink();
}
export { h };
