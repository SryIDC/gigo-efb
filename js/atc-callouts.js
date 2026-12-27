// Tells the pilot which controller's airspace has just been entered, on screen and by voice.
import { $, read, write, notify, say } from "./ui.js";
import { share, gameConnected, onGameChange } from "./game-link.js";
import { parseVatspy, createAtcZones, createZoneWatcher, sayFrequency } from "./atc-zones.js";

const KEY = "flightdeck.atc.callouts.v1";
const SPY = "https://raw.githubusercontent.com/vatsimnetwork/vatspy-data-project/master/";
const APPROACH = "https://raw.githubusercontent.com/vatsimnetwork/simaware-tracon-project/main/Boundaries/";
const FEED_MS = 45000, CHECK_MS = 5000;
const options = { screen: false, voice: false, ...read(KEY, {}) };
const watcher = createZoneWatcher();
let api = null, zones = null, loading = null, controllers = [], feedAt = 0, checkAt = 0, busy = false;

const enabled = () => options.screen || options.voice || gameConnected(); // the tablet in the game shows it too
const show = text => { $("atcNow").textContent = text; $("atcStatus").textContent = text; };

/** Boundaries change every few weeks, so the browser's own cache is used between flights. */
function loadZones() {
  loading ??= (async () => {
    const get = async file => { const r = await fetch(SPY + file, { cache: "force-cache" }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; };
    const [names, shapes] = await Promise.all([get("VATSpy.dat").then(r => r.text()), get("Boundaries.geojson").then(r => r.json())]);
    const areas = new Map();
    const approach = prefix => {
      if (!/^[A-Z0-9]{2,5}$/.test(prefix)) return null;
      if (!areas.has(prefix)) areas.set(prefix, fetch(`${APPROACH}${prefix}/${prefix}.json`, { cache: "force-cache" }).then(r => (r.ok ? r.json() : null)).catch(() => { areas.delete(prefix); return null; }));
      return areas.get(prefix);
    };
    zones = createAtcZones({ vatspy: parseVatspy(names), boundaries: shapes, approach });
  })().catch(error => { loading = null; throw error; });
  return loading;
}
function announce(station) {
  const onGround = station.facility === 2 || station.facility === 3; // delivery and ground have no airspace
  if (options.screen) notify({ page: "radar", title: onGround ? `${station.name} is your controller` : `Entering ${station.name} airspace`, text: `Frequency ${station.frequency}`, tag: "atc-zone" });
  if (options.voice) say(`${onGround ? `${station.name} is online` : `Entering ${station.name} airspace`}. Frequency ${sayFrequency(station.frequency)}.`);
}
/** Called with every simulator sample. */
export async function setAtcPosition(d) {
  if (!d) { controllers = []; feedAt = 0; watcher.reset(); if (enabled()) show("Connect the simulator to see who controls your airspace."); return; }
  if (!enabled() || busy || Date.now() - checkAt < CHECK_MS || (Math.abs(d.latitude) < 0.01 && Math.abs(d.longitude) < 0.01)) return;
  busy = true; checkAt = Date.now();
  try {
    await loadZones();
    if (Date.now() - feedAt > FEED_MS) {
      const feed = await api("vatsim", { feed: "data" });
      if (feed.status !== 200) throw new Error("VATSIM data unavailable");
      controllers = feed.body.controllers || []; feedAt = Date.now();
    }
    const list = await zones.at({ ...d, at: [d.longitude, d.latitude] }, controllers);
    share("controller", list[0] ? { name: list[0].name, frequency: list[0].frequency } : null);
    const news = watcher.update(list[0] || null);
    show(list.length ? `${list[0].name} · ${list[0].frequency}${list.length > 1 ? ` (also ${list.slice(1, 4).map(s => s.name).join(", ")})` : ""}` : "No controller online here. UNICOM 122.800.");
    if (news) announce(news);
  } catch (error) { show(`Controller zones unavailable: ${error.message}`); }
  finally { busy = false; }
}

export function initAtcCallouts(request) {
  api = request;
  const refresh = () => { $("atcNowRow").hidden = !enabled(); if (!enabled()) $("atcStatus").textContent = "Off."; };
  for (const [id, key] of [["atcScreen", "screen"], ["atcVoice", "voice"]]) {
    $(id).checked = options[key];
    $(id).onchange = event => {
      options[key] = event.target.checked; write(KEY, options); watcher.reset(); checkAt = 0; refresh();
      if (enabled()) show("Connect the simulator to see who controls your airspace.");
      if (key === "screen" && options.screen && "Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
    };
  }
  $("atcTest").onclick = () => say("Entering Chennai Control airspace. Frequency one two five decimal niner.", { urgent: true });
  onGameChange(refresh); refresh();
  if (enabled()) show("Connect the simulator to see who controls your airspace.");
}
