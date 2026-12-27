// Everything read from the simulator, straight from its own variables.
const M = Math.PI;
const read = (name, unit) => { try { return window.SimVar.GetSimVarValue(name, unit); } catch (e) { return null; } };
const num = (name, unit) => { const v = read(name, unit); return typeof v === "number" && isFinite(v) ? v : null; };
const neg = v => (v === null ? null : -v);
/** Read on every frame that needs them. */
export function readFast() {
  const latitude = num("PLANE LATITUDE", "degrees"), longitude = num("PLANE LONGITUDE", "degrees");
  // The menus report the middle of the Atlantic.
  if (latitude === null || longitude === null || (Math.abs(latitude) < .01 && Math.abs(longitude) < .01)) return null;
  return {
    latitude, longitude, headingTrue: num("PLANE HEADING DEGREES TRUE", "degrees"), headingMag: num("PLANE HEADING DEGREES MAGNETIC", "degrees"), trackTrue: num("GPS GROUND TRUE TRACK", "degrees"),
    // The simulator counts nose down and left wing down as positive.
    pitch: neg(num("PLANE PITCH DEGREES", "degrees")), bank: neg(num("PLANE BANK DEGREES", "degrees")),
    altitudeFt: num("PLANE ALTITUDE", "feet"), indicatedAltitudeFt: num("INDICATED ALTITUDE", "feet"), altitudeAglFt: num("PLANE ALT ABOVE GROUND", "feet"),
    groundSpeedKt: num("GROUND VELOCITY", "knots"), indicatedAirspeedKt: num("AIRSPEED INDICATED", "knots"), verticalSpeedFpm: num("VERTICAL SPEED", "feet per minute"), gForce: num("G FORCE", "GForce"), onGround: !!read("SIM ON GROUND", "bool")
  };
}
/** Read once a second. */
export function readSlow() {
  const engines = Math.min(4, num("NUMBER OF ENGINES", "number") || 0), n1 = [];
  for (let i = 1; i <= engines; i++) n1.push(num(`TURB ENG N1:${i}`, "percent"));
  return {
    pressureAltitudeFt: num("PRESSURE ALTITUDE", "feet"), trueAirspeedKt: num("AIRSPEED TRUE", "knots"), mach: num("AIRSPEED MACH", "mach"), touchdownFps: num("PLANE TOUCHDOWN NORMAL VELOCITY", "feet per second"), wingspanM: num("WING SPAN", "meters"),
    windDir: num("AMBIENT WIND DIRECTION", "degrees"), windKt: num("AMBIENT WIND VELOCITY", "knots"), oatC: num("AMBIENT TEMPERATURE", "celsius"), qnhHpa: num("KOHLSMAN SETTING MB:1", "millibars"), seaLevelHpa: num("SEA LEVEL PRESSURE", "millibars"),
    gear: num("GEAR HANDLE POSITION", "bool"), flaps: num("FLAPS HANDLE INDEX", "number"), spoilers: num("SPOILERS HANDLE POSITION", "percent"), parkingBrake: !!read("BRAKE PARKING POSITION", "bool"),
    apMaster: !!read("AUTOPILOT MASTER", "bool"), apAltitudeFt: num("AUTOPILOT ALTITUDE LOCK VAR", "feet"), apHeading: num("AUTOPILOT HEADING LOCK DIR", "degrees"), apSpeedKt: num("AUTOPILOT AIRSPEED HOLD VAR", "knots"),
    com1: num("COM ACTIVE FREQUENCY:1", "MHz"), com1Standby: num("COM STANDBY FREQUENCY:1", "MHz"), com2: num("COM ACTIVE FREQUENCY:2", "MHz"), squawk: num("TRANSPONDER CODE:1", "number"),
    fuelKg: num("FUEL TOTAL QUANTITY WEIGHT", "kilograms"), weightKg: num("TOTAL WEIGHT", "kilograms"), emptyKg: num("EMPTY WEIGHT", "kilograms"), maxTakeoffKg: num("MAX GROSS WEIGHT", "kilograms"), cgPercent: num("CG PERCENT", "percent"),
    fuelCapacityKg: capacity(), engineCount: engines, n1, callsign: String(read("ATC ID", "string") || "").trim(), aircraftTitle: String(read("TITLE", "string") || "").trim()
  };
}
function capacity() { const gallons = num("FUEL TOTAL CAPACITY", "gallons"), each = num("FUEL WEIGHT PER GALLON", "kilograms"); return gallons !== null && each ? gallons * each : null; }
/** Simulator time of day in hours, for the wallpaper and the clock. */
export const times = () => ({ local: num("E:LOCAL TIME", "seconds"), zulu: num("E:ZULU TIME", "seconds") });

let listener = null, last = new Map();
/** Aircraft around you: AI, multiplayer and live traffic, as the simulator shows them. */
export async function readTraffic(own) {
  if (typeof window.RegisterViewListener !== "function") return [];
  if (!listener) { listener = await new Promise(done => { const l = window.RegisterViewListener("JS_LISTENER_AIR_TRAFFIC", () => done(l)); setTimeout(() => done(null), 3000); }); if (!listener) return []; }
  const data = (await Promise.race([listener.call("GET_AIR_TRAFFIC"), new Promise(done => setTimeout(() => done([]), 1000))])) || [], now = Date.now(), seen = new Map(), out = [];
  for (const a of data) {
    if (typeof a.lat !== "number" || typeof a.lon !== "number") continue;
    const altitudeFt = a.alt / .3048, before = last.get(a.uId);
    let groundSpeedKt = 0;
    if (before && now > before.at) { const n = (a.lat - before.lat) * 60, e = (a.lon - before.lon) * 60 * Math.cos(a.lat * M / 180); groundSpeedKt = Math.hypot(n, e) / ((now - before.at) / 3600000); }
    seen.set(a.uId, { lat: a.lat, lon: a.lon, at: now });
    const nm = Math.hypot((a.lat - own.latitude) * 60, (a.lon - own.longitude) * 60 * Math.cos(own.latitude * M / 180));
    if (nm < .01 || nm > 120) continue; // the first is your own aircraft
    out.push({ id: String(a.uId), callsign: String(a.name || "").trim(), latitude: a.lat, longitude: a.lon, altitudeFt, headingTrue: a.heading || 0, groundSpeedKt: Math.min(groundSpeedKt, 700), onGround: groundSpeedKt < 45 && Math.abs(altitudeFt - (own.altitudeFt - (own.altitudeAglFt || 0))) < 250, nm });
  }
  last = seen;
  return out.sort((a, b) => a.nm - b.nm).slice(0, 80);
}

const call = (...args) => (window.Coherent && window.Coherent.call ? window.Coherent.call(...args) : Promise.reject(new Error("Not in the game.")));
/** The weather the simulator is flying you through, as a report. */
export async function simMetar(icao) { const m = await call("GET_METAR_BY_IDENT", icao); return m && m.icao ? m.metarString || "" : ""; }

let planner = null;
/** The flight plan loaded in the simulator's own planner: [{ ident, lat, lon }] where positions are known. */
export async function simRoute() {
  if (!planner) planner = await new Promise((done, fail) => { const l = window.RegisterViewListener("JS_LISTENER_PLANNEDROUTE", () => done(l)); setTimeout(() => fail(new Error("The game's flight planner did not answer.")), 4000); });
  const r = await planner.call("GET_EFB_ROUTE"); if (!r) return null;
  const ident = i => (i && i.ident ? String(i.ident).trim() : "");
  const fixes = (r.enroute || []).map(leg => ({ ident: ident(leg.fixIcao) || String(leg.name || "").trim(), lat: leg.hasLatLon ? leg.lat : null, lon: leg.hasLatLon ? leg.lon : null }));
  return { from: ident(r.departureAirport), to: ident(r.destinationAirport), fixes };
}
export const store = {
  get(key, fallback) { try { const v = window.GetStoredData ? window.GetStoredData(`FLIGHT_EFB_${key}`) : window.localStorage.getItem(`FLIGHT_EFB_${key}`); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } },
  set(key, value) { try { const v = JSON.stringify(value); if (window.SetStoredData) window.SetStoredData(`FLIGHT_EFB_${key}`, v); else window.localStorage.setItem(`FLIGHT_EFB_${key}`, v); } catch (e) { /* kept for this flight only */ } }
};
