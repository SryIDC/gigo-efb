// Which online VATSIM controllers cover a position, and what they are called on the radio.
// Boundaries and names: VAT-Spy Data Project and SimAware TRACON Project (CC BY-SA 4.0).
// No page code in here.
import { distanceM } from "./geo.js";

const NM = 1852;
const FSS = 1, DEL = 2, GND = 3, TWR = 4, APP = 5, CTR = 6;
const ROLE = { DEL: "Delivery", GND: "Ground", TWR: "Tower", APP: "Approach", DEP: "Departure", FSS: "Radio" };
const SPOKEN_ALREADY = /\b(control|cent(?:er|re)|radar|radio|information|info|approach|departure|director|tower|ground|delivery|apron|oceanic)$/i;
const DIGIT = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "niner"];

/** Reads VATSpy.dat: country suffixes, airports, centres and groups of centres. */
export function parseVatspy(text) {
  const out = { countries: new Map(), airports: new Map(), firs: [], uirs: new Map() };
  let section = "";
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";")) continue;
    if (line.startsWith("[")) { section = line.slice(1, -1); continue; }
    const f = line.split("|").map(s => s.trim());
    if (section === "Countries") { if (f[1] && !out.countries.has(f[1])) out.countries.set(f[1], f[2] || ""); }
    else if (section === "Airports") {
      const airport = { icao: f[0], name: f[1], at: [Number(f[3]), Number(f[2])] };
      if (!out.airports.has(f[0]) && f[6] !== "1") out.airports.set(f[0], airport);
      // Many controllers log on with the three-letter code: JFK_TWR.
      if (f[4] && !out.airports.has(f[4])) out.airports.set(f[4], airport);
    } else if (section === "FIRs") out.firs.push({ icao: f[0], name: f[1], prefix: f[2] || f[0], boundary: f[3] || f[0] });
    else if (section === "UIRs") out.uirs.set(f[0], { name: f[1], firs: (f[2] || "").split(",").filter(Boolean) });
  }
  return out;
}
/** "Delhi-Indira Gandhi Intl" to "Delhi", the way it is said on the radio. */
const placeName = name => String(name).split(/\s*[-/(]/)[0].replace(/\s+(?:Intl|International|Regional|Municipal|Airport|Airfield)\b.*$/i, "").trim() || name;
/** "Oceanic Sector - Mumbai" to "Mumbai", "New York (West)" to "New York". */
const centreName = name => String(name).split(" - ").at(-1).replace(/\s*\([^)]*\)|\s+\d{3}\.\d+\*?/g, "").trim();

/** "125.900" to "one two five decimal niner". */
export function sayFrequency(frequency) {
  const [whole, part = ""] = String(frequency).split("."), digits = s => [...s].map(c => DIGIT[c] ?? "").join(" ");
  return `${digits(whole)} decimal ${digits(part.replace(/0+$/, "") || "0")}`;
}

function inRing(ring, [x, y]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function inside(geometry, at) {
  const polygons = geometry?.type === "Polygon" ? [geometry.coordinates] : geometry?.type === "MultiPolygon" ? geometry.coordinates : [];
  return polygons.some(rings => rings.length && inRing(rings[0], at) && !rings.slice(1).some(hole => inRing(hole, at)));
}

/**
 * `boundaries` is Boundaries.geojson. `approach(prefix)` returns the approach area with that
 * callsign prefix as a GeoJSON feature, or null, and may be a promise the first time.
 */
export function createAtcZones({ vatspy, boundaries, approach = () => null }) {
  const shapes = new Map();
  for (const f of boundaries.features || []) { const id = f.properties?.id; if (!shapes.has(id)) shapes.set(id, []); shapes.get(id).push(f.geometry); }
  const covers = (id, at) => (shapes.get(id) || []).some(g => inside(g, at));
  /** The most exact centre entry for a callsign: LON_S_CTR is LON_S before LON. */
  function centre(parts) {
    for (let n = parts.length - 1; n > 0; n--) {
      const prefix = parts.slice(0, n).join("_"), fir = vatspy.firs.find(f => f.prefix === prefix) || (n === 1 ? vatspy.firs.find(f => f.icao === prefix) : null);
      if (fir) return fir;
    }
    return null;
  }
  /** Who a controller is and where: { name, covers(at) }, or null when it cannot be placed. */
  async function station(c) {
    const parts = String(c.callsign).toUpperCase().split("_"), suffix = parts.at(-1), facility = c.facility;
    if (facility === CTR || facility === FSS) {
      const uir = vatspy.uirs.get(parts.slice(0, -1).join("_")) || vatspy.uirs.get(parts[0]), fir = uir ? null : centre(parts);
      if (!uir && !fir) return null;
      const base = uir ? uir.name : centreName(fir.name);
      const role = facility === FSS ? ROLE.FSS : vatspy.countries.get((fir?.icao || parts[0]).slice(0, 2)) || "Center";
      const areas = uir ? uir.firs.flatMap(id => [id, ...vatspy.firs.filter(f => f.icao === id || f.prefix === id).map(f => f.boundary)]) : [fir.boundary, ...(shapes.has(fir.boundary) ? [] : [fir.icao])];
      return { name: SPOKEN_ALREADY.test(base) ? base : `${base} ${role}`, covers: d => areas.some(id => covers(id, d.at)) };
    }
    const airport = vatspy.airports.get(parts[0]);
    if (facility === APP) {
      const area = await approach(parts[0]);
      const name = area?.properties?.name && suffix !== "DEP" ? area.properties.name.split("/")[0].trim() : airport ? `${placeName(airport.name)} ${ROLE[suffix] || "Approach"}` : area?.properties?.name;
      if (!name) return null;
      // Without a published area, 40 miles is a usual size.
      return { name, covers: d => d.altitudeFt < 24500 && (area ? inside(area.geometry, d.at) : distanceM(airport.at, d.at) < 40 * NM) };
    }
    if (!airport) return null;
    const low = d => d.onGround || (d.altitudeAglFt ?? d.altitudeFt) < 3500;
    return { name: `${placeName(airport.name)} ${ROLE[suffix] || { [DEL]: "Delivery", [GND]: "Ground", [TWR]: "Tower" }[facility] || ""}`.trim(),
      covers: facility === TWR ? d => low(d) && distanceM(airport.at, d.at) < 10 * NM : d => d.onGround && distanceM(airport.at, d.at) < 4 * NM };
  }
  // Working out a station means searching thousands of names, and the answer never changes.
  const stations = new Map();
  const known = c => { const key = `${c.callsign}|${c.facility}`; if (!stations.has(key)) stations.set(key, station(c)); return stations.get(key); };
  /** Everyone covering this position, the one to talk to first. */
  async function at(d, controllers) {
    const found = [];
    for (const c of controllers) {
      // 199.998 is what a controller shows before opening a position.
      if (!(c.facility >= FSS) || Number(c.frequency) >= 137 || /_(ATIS|OBS|SUP|MNR)$/i.test(c.callsign)) continue;
      const s = await known(c);
      if (s?.covers(d)) found.push({ callsign: c.callsign, facility: c.facility, frequency: Number(c.frequency).toFixed(3), name: s.name });
    }
    // Parked: delivery. Moving on the ground: ground. In the air: tower near the runway, then approach, then centre.
    const order = d.onGround ? (d.groundSpeedKt > 2 ? [GND, TWR, DEL, APP, CTR, FSS] : [DEL, GND, TWR, APP, CTR, FSS]) : [TWR, APP, CTR, FSS];
    const climbing = d.verticalSpeedFpm > 300, side = c => (/_DEP$/i.test(c.callsign) === climbing ? 0 : 1);
    return found.filter(c => order.includes(c.facility)).sort((a, b) => order.indexOf(a.facility) - order.indexOf(b.facility) || side(a) - side(b) || b.callsign.length - a.callsign.length);
  }
  return { at };
}

/** Decides when to speak: once on entering, not again when brushing along a boundary. */
export function createZoneWatcher({ again = 15 * 60000 } = {}) {
  const spoken = new Map();
  let pending = "", current = "";
  return {
    reset() { spoken.clear(); pending = current = ""; },
    /** Returns the station to announce now, or null. */
    update(first, now = Date.now()) {
      const id = first ? `${first.callsign}|${first.frequency}` : "";
      if (id === current) { pending = ""; if (id) spoken.set(id, now); return null; }
      if (id !== pending) { pending = id; return null; } // seen twice running before it counts
      current = id; pending = "";
      const recent = now - (spoken.get(id) ?? -Infinity) < again;
      if (id) spoken.set(id, now);
      return first && !recent ? first : null;
    }
  };
}
