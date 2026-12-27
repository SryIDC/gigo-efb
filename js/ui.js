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
