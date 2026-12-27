// Builds js/data/runways.js from OurAirports (public domain): paved runways of 3,500 ft or more.
// Run: node scripts/build-runways.mjs [folder with airports.csv and runways.csv]
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Reads CSV with quoted fields into objects. */
export function parseCsv(text) {
  const rows = []; let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += c; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const names = rows.shift();
  return rows.filter(r => r.length === names.length).map(r => Object.fromEntries(names.map((n, i) => [n, r[i]])));
}
const number = v => (v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const rad = Math.PI / 180;
function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
export function compile(airportsCsv, runwaysCsv) {
  const airports = new Map(), out = {};
  for (const a of parseCsv(airportsCsv)) {
    const code = [a.icao_code, a.gps_code, a.ident].find(c => /^[A-Z][A-Z0-9]{3}$/.test(c));
    if (code && /^(large|medium|small)_airport$/.test(a.type)) airports.set(a.ident, { code, size: a.type[0].toUpperCase(), lat: number(a.latitude_deg), lon: number(a.longitude_deg), elevation: number(a.elevation_ft) });
  }
  const turn = (a, b) => Math.abs((a - b + 540) % 360 - 180);
  const pad = ident => (/^\d[LRC]?$/.test(ident) ? `0${ident}` : ident);
  for (const raw of parseCsv(runwaysCsv)) {
    const r = { ...raw, le_ident: pad(raw.le_ident), he_ident: pad(raw.he_ident) };
    const a = airports.get(r.airport_ident), length = number(r.length_ft);
    if (!a || r.closed === "1" || !(length >= 3500) || !/^\d{2}[LRC]?$/.test(r.le_ident) || !/^\d{2}[LRC]?$/.test(r.he_ident)) continue;
    if (!/ASP|CON|PEM|BIT|TAR|PAV/i.test(r.surface) && !(a.size !== "S" && !r.surface)) continue;
    const at = [r.le_latitude_deg, r.le_longitude_deg, r.he_latitude_deg, r.he_longitude_deg].map(number), placed = at.every(v => v !== null);
    // The true heading from the two ends is exact. The published one is next, the painted number last.
    let heading = placed ? bearing(...at) : number(r.le_heading_degT);
    // Ends entered the wrong way round, or a wrong heading, show up against the painted number. 40 degrees allows for variation.
    const painted = Number(r.le_ident.slice(0, 2)) * 10, far = Math.abs(a.lat) > 65 ? 90 : 40;
    const sound = heading !== null && turn(heading, painted) <= far;
    if (!sound) heading = null;
    const row = [r.le_ident, r.he_ident, length, number(r.width_ft) || 0, heading === null ? null : Math.round(heading * 10) / 10, number(r.le_displaced_threshold_ft) || 0, number(r.he_displaced_threshold_ft) || 0];
    if (placed && sound) row.push(...at.map(v => Math.round(v * 1e5) / 1e5));
    (out[a.code] ??= [Math.round(a.lat * 1e4) / 1e4, Math.round(a.lon * 1e4) / 1e4, a.elevation, a.size, []])[4].push(row);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const folder = process.argv[2], source = "https://davidmegginson.github.io/ourairports-data/";
  const load = async name => (folder ? readFileSync(`${folder}/${name}`, "utf8") : (await fetch(source + name)).text());
  const [airports, runways] = await Promise.all([load("airports.csv"), load("runways.csv")]), data = compile(airports, runways);
  if (Object.keys(data).length < 5000) throw new Error("The download looks incomplete; js/data/runways.js was not changed.");
  writeFileSync("js/data/runways.js", `// From ourairports.com (public domain), built by scripts/build-runways.mjs. ICAO: [lat, lon, elevation ft, size, runways].\n// Runway: [end 1, end 2, length ft, width ft, true heading of end 1, displaced ft 1, displaced ft 2, lat 1, lon 1, lat 2, lon 2]\nexport default ${JSON.stringify(data)};\n`);
  console.log(`${Object.keys(data).length} airports written.`);
}
