// Records a whole flight from the one-second samples: times, track, and how the approach was flown.
// No page code in here, so all of it can be tested.
import { distanceNm } from "./radar-data.js";

export const COLUMNS = ["t", "lat", "lon", "alt", "agl", "ias", "gs", "vs", "fuel", "gear", "flaps"];
const MOVING_KT = 3, STOPPED_MS = 60000, AIR_MS = 5000, LOST_MS = 30 * 60000, MAX_POINTS = 6000;
const round = (v, step) => (Number.isFinite(v) ? Number((Math.round(v / step) * step).toFixed(5)) : null);
const point = (d, now) => [now, round(d.latitude, 1e-5), round(d.longitude, 1e-5), round(d.indicatedAltitudeFt ?? d.altitudeFt, 1), round(d.altitudeAglFt, 1), round(d.indicatedAirspeedKt, 1), round(d.groundSpeedKt, 1), round(d.verticalSpeedFpm, 10), round(d.fuelKg, 1), round(d.gear, 1), round(d.flaps, 1)];
export const asObject = p => Object.fromEntries(COLUMNS.map((c, i) => [c, p[i]]));

/** Keeps every second point of the cruise when a long flight fills up. Low flight stays complete. */
function thin(points) { let odd = false; return points.filter(p => (p[4] ?? 99999) < 5000 || (odd = !odd)); }

export function createRecorder({ onFinish = () => {}, onSave = () => {}, resume = null } = {}) {
  let f = resume?.outAt ? resume : null, last = null, lastAt = 0, stillSince = 0, changedAt = 0, savedAt = 0;
  const finish = (complete, now) => {
    const done = f; f = null; stillSince = 0;
    if (done?.offAt) { done.inAt ??= now; done.complete = complete; onFinish(summarise(done)); }
    onSave(null);
  };
  return {
    get flight() { return f; },
    /** Ends the recording now. */
    stop(now = Date.now()) { if (f) finish(!!f.onAt, now); },
    sample(d, now = Date.now()) {
      if (!d || (Math.abs(d.latitude) < .01 && Math.abs(d.longitude) < .01)) return;
      const previous = last ?? (f?.points.length ? { latitude: f.points.at(-1)[1], longitude: f.points.at(-1)[2], onGround: !f.airborne } : null), before = last ? lastAt : f?.points.at(-1)?.[0] ?? 0;
      if (f && previous) {
        const moved = distanceNm([previous.latitude, previous.longitude], [d.latitude, d.longitude]), gap = now - before;
        // A jump means another flight was loaded, or slew. Time compression up to 4x still passes.
        if (gap > LOST_MS || moved > 2 + Math.max(d.groundSpeedKt, 60) * 4 * gap / 3600000) finish(!!f.onAt, before);
      }
      last = d; lastAt = now;
      if (!f) {
        if (d.groundSpeedKt <= MOVING_KT) return;
        f = { id: now, outAt: now, offAt: null, onAt: null, inAt: null, landings: 0, distanceNm: 0, startFuelKg: round(d.fuelKg, 1), airborne: !d.onGround, points: [], aircraft: d.aircraftTitle || "", callsign: d.callsign || "", startedInAir: !d.onGround };
        if (!d.onGround) f.offAt = now;
      }
      const airborne = !d.onGround;
      if (airborne !== f.airborne) {
        changedAt ||= now;
        // A bounce is not a takeoff, and the wheels must stay down for a landing.
        if (now - changedAt >= AIR_MS) { f.airborne = airborne; if (airborne) f.offAt ??= changedAt; else { f.onAt = changedAt; f.landings++; f.landingIndex = f.points.findIndex(p => p[0] >= changedAt); if (f.landingIndex < 0) f.landingIndex = f.points.length; } changedAt = 0; }
      } else changedAt = 0;
      const p = f.points.at(-1), every = d.onGround ? 5000 : (d.altitudeAglFt ?? 99999) < 3500 ? 1000 : 10000;
      if (!p || now - p[0] >= every - 100) {
        if (p) f.distanceNm += distanceNm([p[1], p[2]], [d.latitude, d.longitude]);
        f.points.push(point(d, now));
        if (f.points.length > MAX_POINTS) { const landed = f.landingIndex != null ? f.points[f.landingIndex]?.[0] : null; f.points = thin(f.points); if (landed) f.landingIndex = f.points.findIndex(q => q[0] >= landed); }
      }
      if (d.onGround && d.groundSpeedKt < 1) stillSince ||= now; else stillSince = 0;
      if (f.onAt && stillSince && now - stillSince >= STOPPED_MS) { f.inAt = stillSince; return finish(true, now); }
      if (!f.offAt && stillSince && now - stillSince >= 30 * 60000) { f = null; onSave(null); return; }
      if (now - savedAt >= 30000) { savedAt = now; onSave(f); }
    }
  };
}

const spread = list => Math.max(...list) - Math.min(...list);
/**
 * The last approach against the usual stabilised-approach criteria at 1,000 and 500 ft above the ground:
 * sinking no faster than 1,000 fpm, speed within 15 kt of the final speed, gear down and flaps set.
 */
export function analyseApproach(points, landingIndex = points.length) {
  const all = points.slice(0, landingIndex).map(asObject);
  let start = all.length - 1;
  while (start > 0 && (all[start].agl ?? 0) < 3000) start--;
  const approach = all.slice(start).filter(p => p.agl !== null);
  if (approach.length < 8) return null;
  const final = approach.filter(p => p.agl <= 300 && p.agl > 30), speed = final.length ? final.reduce((s, p) => s + p.ias, 0) / final.length : approach.at(-1).ias;
  const settled = approach.at(-1).flaps, gates = [];
  for (const height of [1000, 500]) {
    let i = approach.length - 1; while (i >= 0 && approach[i].agl < height) i--; // the last time through it
    if (i < 0 || i === approach.length - 1) continue;
    const below = approach.slice(i + 1).filter(p => p.agl > 50); if (!below.length) continue;
    const at = below[0], sink = Math.min(...below.map(p => p.vs)), climb = Math.max(...below.map(p => p.vs)), reasons = [];
    if (sink < -1000) reasons.push(`Sink rate reached ${Math.abs(sink)} fpm`);
    if (climb > 200) reasons.push("Climbed on the approach");
    const off = Math.max(...below.map(p => Math.abs(p.ias - speed))); if (off > 15) reasons.push(`Speed was up to ${Math.round(off)} kt from the final speed`);
    if (at.gear !== null && at.gear < .5) reasons.push("Gear was not down");
    if (at.flaps !== null && at.flaps !== settled) reasons.push("Flaps were still moving");
    gates.push({ height, ias: at.ias, vs: at.vs, stable: !reasons.length, reasons });
  }
  // Slope of height against distance to go, by least squares, between 1,000 and 100 ft.
  const line = approach.filter(p => p.agl <= 1000 && p.agl >= 100); let x = 0, angle = null; const xs = [], ys = [];
  line.forEach((p, i) => { if (i) x += distanceNm([line[i - 1].lat, line[i - 1].lon], [p.lat, p.lon]) * 6076.12; xs.push(x); ys.push(p.alt); });
  if (line.length > 5 && spread(xs) > 3000) { const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length; angle = -Math.atan(xs.reduce((s, v, i) => s + (v - mx) * (ys[i] - my), 0) / xs.reduce((s, v) => s + (v - mx) ** 2, 0)) * 180 / Math.PI; }
  return { gates, angle, finalSpeedKt: Math.round(speed), stable: gates.length > 0 && gates.every(g => g.stable) };
}
export function summarise(f) {
  const end = f.points.at(-1), last = f.landingIndex ?? f.points.length, fuel = Number.isFinite(f.startFuelKg) && end?.[8] != null ? f.startFuelKg - end[8] : null;
  return { ...f, maxAltitudeFt: Math.max(...f.points.map(p => p[3] ?? 0)), fuelUsedKg: fuel !== null && fuel >= 0 ? fuel : null, blockSec: Math.round((f.inAt - f.outAt) / 1000), airSec: f.offAt ? Math.round(((f.onAt ?? f.inAt) - f.offAt) / 1000) : null,
    from: f.points[0] ? [f.points[0][1], f.points[0][2]] : null, to: f.onAt && end ? [end[1], end[2]] : null, approach: f.onAt ? analyseApproach(f.points, last) : null };
}

const iso = t => new Date(t).toISOString(), clean = s => String(s).replace(/[<>&"']/g, " ");
export function toCsv(points) { return ["time_utc," + COLUMNS.slice(1).join(","), ...points.map(p => [iso(p[0]), ...p.slice(1).map(v => v ?? "")].join(","))].join("\n"); }
export function toKml(points, name) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${clean(name)}</name><Placemark><name>${clean(name)}</name><Style><LineStyle><color>ffff933b</color><width>3</width></LineStyle><PolyStyle><color>40ff933b</color></PolyStyle></Style><LineString><extrude>1</extrude><altitudeMode>absolute</altitudeMode><coordinates>${points.map(p => `${p[2]},${p[1]},${Math.round((p[3] ?? 0) * .3048)}`).join(" ")}</coordinates></LineString></Placemark></Document></kml>`;
}
