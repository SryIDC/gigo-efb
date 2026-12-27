// Where and how the wheels met the runway. Needs samples many times a second, which the in-game tablet has.
import { onRunway, runwayFrame, turnAngle } from "./geo.js";

const AIRBORNE_MS = 4000, PEAK_MS = 1200;
const round = (v, step) => (Number.isFinite(v) ? Math.round(v / step) * step : null);

/** The runway touched, metres past its threshold, and metres off the centreline (right is positive). */
export function runwayTouch(runways, at, heading) {
  const r = (runways || []).find(x => onRunway(x, at, 15));
  if (!r) return null;
  const forward = Math.abs(turnAngle(r.heading, heading)) < 90, { along, across } = runwayFrame(r, at);
  // A displaced threshold is where a landing is measured from.
  const past = r.length / 2 + (forward ? along : -along) - (r.thresholds?.[forward ? 0 : 1] || 0);
  return { runway: r.ends[forward ? 0 : 1] || r.name, pastThresholdM: Math.round(past), offCentreM: round(forward ? across : -across, .1), remainingM: Math.round(r.length / 2 - (forward ? along : -along)) };
}

export function createTouchdownWatcher(onTouch) {
  let airSince = 0, touch = null, before = null;
  return {
    sample(d, runways, now = Date.now()) {
      if (!d) { airSince = 0; touch = before = null; return; }
      if (!d.onGround) {
        airSince = airSince || now; before = { pitch: d.pitch, bank: d.bank };
      } else {
        if (airSince && now - airSince >= AIRBORNE_MS && before) {
          const crab = turnAngle(d.trackTrue ?? d.headingTrue, d.headingTrue);
          touch = { time: now, latitude: d.latitude, longitude: d.longitude, pitch: round(before.pitch, .1), bank: round(before.bank, .1), crab: round(crab, .1), ias: round(d.indicatedAirspeedKt, 1), gs: round(d.groundSpeedKt, 1), windDir: round(d.windDir, 1), windKt: round(d.windKt, 1), peakG: d.gForce ?? null, ...runwayTouch(runways, [d.longitude, d.latitude], d.headingTrue) };
        }
        airSince = 0;
      }
      if (touch) {
        // The load comes on over the next moments, as the struts compress.
        if (Number.isFinite(d.gForce)) touch.peakG = Math.max(touch.peakG ?? d.gForce, d.gForce);
        if (now - touch.time >= PEAK_MS) { const done = { ...touch, peakG: round(touch.peakG, .01) }; touch = null; onTouch(done); }
      }
    }
  };
}
