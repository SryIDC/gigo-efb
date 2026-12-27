// Search on the home screen: apps, airports and what you can open for them.
import { $, h, loadAirports } from "./ui.js";
import { APPS } from "./apps.js";
const WORDS = { atcahead: "controllers handoff frequencies bookings atis arrivals", descent: "top of descent tod vnav profile", divert: "alternate nearest airport emergency", sun: "sunrise sunset night daylight glare", debrief: "recorder flight data stabilised approach track", calculator: "e6b convert units holding mach wind density altitude cold ", overview: "briefing dispatch ofp", flight: "simbrief plan route", taxi: "airport moving map taxi ground stand gate", charts: "navigraph plates", weather: "metar taf wind", radar: "traffic vatsim live radar", checklists: "check", vpilot: "messages vpilot atc text", intelligence: "instruments pfd attitude navigation display", monitor: "landing takeoff touchdown", aircraft: "fuel weight payload load", performance: "v speeds", radio: "scratchpad notes clearance", events: "vatsim", logbook: "flights", gsx: "ground services gsx pushback", launchpad: "start msfs programs", sim: "simconnect in-game tablet", account: "profile sign out", settings: "preferences wallpaper voice" };
let airports = null, picked = 0, results = [];

function find(text) {
  const q = text.trim().toLowerCase(); if (!q) return [];
  const out = APPS.filter(a => a.name.toLowerCase().includes(q) || (WORDS[a.page] || "").includes(q)).sort((a, b) => b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)).slice(0, 5).map(app => ({ app, title: app.name, page: app.page }));
  if (airports && q.length > 1) {
    const code = q.toUpperCase(), hits = [];
    for (const [icao, a] of Object.entries(airports)) { const score = icao === code ? 0 : icao.startsWith(code) ? 1 : q.length > 2 && a[2].toLowerCase().startsWith(q) ? 2 : q.length > 2 && a[2].toLowerCase().includes(q) ? 3 : 9; if (score < 9) hits.push([score, icao, a[2]]); }
    hits.sort((a, b) => a[0] - b[0] || a[2].length - b[2].length);
    const show = (page, icao, name, what) => ({ app: APPS.find(x => x.page === page), title: `${icao} ${what}`, text: name, page, icao });
    for (const [score, icao, name] of hits.slice(0, 3)) { if (score === 0) out.unshift(show("weather", icao, name, "weather"), show("taxi", icao, name, "airport map")); else out.push(show("weather", icao, name, "weather"), show("taxi", icao, name, "airport map")); }
  }
  return out.slice(0, 8);
}
/** Opens the Weather or Airport Map app at an airport. */
export function openAirport(open, page, icao) {
  open(page); const field = $(page === "weather" ? "wxIcao" : "taxiAirport"); field.value = icao;
  if (page === "weather") $("wxForm").requestSubmit(); else field.dispatchEvent(new Event("change"));
}
export function initSearch(open) {
  const input = $("spotlightInput"), list = $("spotlightList"), box = $("spotlight");
  const close = () => { box.hidden = true; input.value = ""; list.replaceChildren(); };
  const go = r => { if (!r) return; close(); if (r.icao) openAirport(open, r.page, r.icao); else open(r.page); };
  const draw = () => {
    results = find(input.value); picked = Math.min(picked, Math.max(0, results.length - 1));
    list.replaceChildren(...results.map((r, i) => { const icon = h("span", { className: "app-icon" }); icon.innerHTML = r.app.icon(); return h("button", { type: "button", className: i === picked ? "on" : "", onclick: () => go(r) }, icon, h("span", {}, h("b", {}, r.title), r.text ? h("small", {}, r.text) : null)); }));
  };
  $("spotlightOpen").onclick = () => { box.hidden = false; picked = 0; input.focus(); if (!airports) loadAirports().then(a => { airports = a; draw(); }, () => {}); };
  input.oninput = () => { picked = 0; draw(); };
  input.onkeydown = event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); picked = (picked + (event.key === "ArrowDown" ? 1 : results.length - 1)) % (results.length || 1); draw(); } else if (event.key === "Enter") go(results[picked]); else if (event.key === "Escape") { event.stopPropagation(); close(); } };
  box.onclick = event => { if (event.target === box) close(); };
  return close;
}
