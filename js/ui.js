// Small helpers shared by the app's page modules.
export const $ = id => document.getElementById(id);
/** Builds elements with text nodes only, so stored or remote text is never parsed as HTML. */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.includes("-")) node.setAttribute(key, value); else node[key] = value;
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
/** Replaces what is in a node, leaving out empty parts, which replaceChildren would print as "null". */
export const fill = (node, ...children) => node.replaceChildren(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
export const nf = n => (n === null || n === undefined || Number.isNaN(n) ? "—" : Math.round(n).toLocaleString("en-US"));
export const heading = degrees => `${Math.round((degrees + 360) % 360) % 360}°`;
export const stat = (label, value) => h("div", { className: "stat" }, h("small", {}, label), h("b", {}, String(value || "—")));
export const empty = message => h("div", { className: "empty" }, message);

let toastTimer;
export function toast(message) {
  const node = $("toast");
  node.textContent = message; node.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (node.hidden = true), 3200);
}

/** A message worth keeping. The tablet shows it as a banner, keeps it in Notifications, and pops it up in Windows when another window is in front. */
export const notify = detail => document.dispatchEvent(new CustomEvent("efb-notify", { detail }));

export function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; }
}
export function readText(key) { try { return localStorage.getItem(key) || ""; } catch { return ""; } }
export function write(key, value) {
  try { localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value)); return true; }
  catch (error) {
    toast(error?.name === "QuotaExceededError" ? "Local storage is full, so this change was not saved." : "This browser is blocking local storage, so changes will not be saved.");
    return false;
  }
}

/**
 * One voice for the whole app. Callouts wait their turn; an urgent one, such as a runway
 * warning, cuts in. The volume is the one in Settings.
 */
export function say(text, { urgent = false } = {}) {
  if (!("speechSynthesis" in window)) return false;
  if (urgent) speechSynthesis.cancel();
  const words = new SpeechSynthesisUtterance(text), volume = Number(read("flightdeck.flight-quality-notifications.v1", {}).volume);
  words.volume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.8;
  words.rate = 1; words.lang = "en-US";
  speechSynthesis.speak(words);
  return true;
}

// Browsers only know a zone's short name in the languages of places that use it, so ask those.
const ZONES = { "Asia/Karachi": "PKT", "Asia/Dhaka": "BST", "Asia/Kathmandu": "NPT", "Asia/Katmandu": "NPT", "Asia/Colombo": "SLST", "Asia/Singapore": "SGT", "Asia/Kuala_Lumpur": "MYT", "Asia/Hong_Kong": "HKT", "Asia/Manila": "PHT", "Asia/Tokyo": "JST", "Asia/Seoul": "KST", "Asia/Shanghai": "CST", "Asia/Bangkok": "ICT", "Asia/Jakarta": "WIB", "Asia/Riyadh": "AST", "Asia/Qatar": "AST" };
/** Short name of this computer's time zone, such as IST, or UTC+5:30 where there is none. */
export function zoneName(date = new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (ZONES[timeZone]) return ZONES[timeZone];
  let name = "";
  for (const locale of ["en-IN", "en-US", "en-GB", "en-AU", "en-NZ", "en-ZA", "en-CA"]) {
    name = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" }).formatToParts(date).find(p => p.type === "timeZoneName")?.value || "";
    if (/^[A-Z]{2,5}$/.test(name)) return name;
  }
  return name.replace("GMT", "UTC") || "Local";
}

let mapLibrary = null;
/** Loads the 1 MB map library the first time a map is shown, not at startup. */
export function loadMapLibrary() {
  mapLibrary ??= new Promise((resolve, reject) => {
    if (window.maplibregl) return resolve(window.maplibregl);
    const script = h("script", { src: "vendor/maplibre-gl.js", onload: () => resolve(window.maplibregl), onerror: () => { mapLibrary = null; reject(new Error("The map library could not be loaded.")); } });
    document.head.append(h("link", { rel: "stylesheet", href: "vendor/maplibre-gl.css" }), script);
  });
  return mapLibrary;
}
let airportData = null;
/** ICAO: [lat, lon, name, time zone]. More than 1 MB, so it also waits until it is needed. */
export function loadAirports() {
  airportData ??= import("./data/airports.js").then(m => m.default).catch(error => { airportData = null; throw error; });
  return airportData;
}
