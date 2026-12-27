// Finds takeoffs, landings, bounces and go-arounds in the simulator's one-second samples.
// No page code in here, so all of it can be tested.
const AIRBORNE_CONFIRM_MS = 5000;   // off the ground this long is a takeoff, less is a bounce
const LANDING_SETTLE_MS = 5000;     // on the ground this long finishes a landing
const GO_AROUND_BELOW_FT = 3000;

function between(points, x) {
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x1, y1] = points[i];
    if (x <= x1) return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return points.at(-1)[1];
}
export const qualityLabel = score => (score >= 90 ? "Butter" : score >= 75 ? "Smooth" : score >= 55 ? "Firm" : "Rough");
/** 0 to 100 from the touchdown rate, less 8 for each bounce. A home-made scale, not an airline limit. */
export function scoreLanding({ fpm, bounces = 0 }) {
  const score = Math.max(0, Math.round(between([[60, 100], [120, 90], [200, 78], [300, 62], [400, 45], [600, 20], [900, 0]], Math.abs(fpm)) - 8 * bounces));
  return { score, label: qualityLabel(score) };
}
/** 0 to 100 from how straight the roll was and whether the aircraft settled back onto the runway. */
export function scoreTakeoff({ headingDeviation = 0, settles = 0 }) {
  const score = Math.max(0, Math.round(100 - 5 * Math.max(0, headingDeviation - 1) - 20 * settles));
  return { score, label: qualityLabel(score) };
}

const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const values = d => ({ ias: d.indicatedAirspeedKt, gs: d.groundSpeedKt, vs: d.verticalSpeedFpm, altitude: d.altitudeFt, heading: d.headingTrue });

export function createFlightMonitor({ onTakeoff = () => {}, onLanding = () => {}, onGoAround = () => {} } = {}) {
  let last, lastAt, airSince, groundSince, takeoff, landing, roll, settles, approach;
  function reset() { last = null; lastAt = 0; airSince = groundSince = 0; takeoff = landing = approach = null; roll = []; settles = 0; }
  reset();

  function finishLanding(touchAndGo) {
    const { rates, measured, bounces, ...rest } = landing;
    const fpm = Math.max(...rates);
    landing = null;
    onLanding({ ...rest, vs: -Math.round(fpm), measured, bounces, touchAndGo, ...scoreLanding({ fpm, bounces }) });
  }
  function touch(previous, d) {
    // The simulator's own touchdown rate, when it reports a new one, beats the last airborne sample.
    const fresh = Number.isFinite(d.touchdownFps) && d.touchdownFps !== previous.touchdownFps && d.touchdownFps !== 0;
    if (fresh) { if (!landing.measured) landing.rates = []; landing.measured = true; landing.rates.push(Math.abs(d.touchdownFps) * 60); }
    else if (!landing.measured && !previous.onGround) landing.rates.push(Math.abs(previous.verticalSpeedFpm));
  }

  function goAround(d, now) {
    const agl = Number.isFinite(d.altitudeAglFt) ? d.altitudeAglFt : null;
    if (d.onGround || (agl !== null && agl > GO_AROUND_BELOW_FT + 1500)) { approach = null; return; }
    if (d.verticalSpeedFpm < -300 && (agl === null ? d.altitudeFt < 6000 : agl < GO_AROUND_BELOW_FT)) {
      approach ??= { descending: 0, climbing: 0, lowest: d.altitudeFt };
      approach.descending++; approach.climbing = 0;
    }
    if (!approach) return;
    approach.lowest = Math.min(approach.lowest, d.altitudeFt);
    approach.climbing = d.verticalSpeedFpm > 300 ? approach.climbing + 1 : 0;
    if (approach.descending >= 5 && approach.climbing >= 5 && d.altitudeFt - approach.lowest >= 200) {
      const event = { time: now, altitudeFt: Math.round(approach.lowest), verticalSpeedFpm: Math.round(d.verticalSpeedFpm) };
      approach = null;
      onGoAround(event);
    }
  }

  return {
    reset,
    get approachArmed() { return (approach?.descending || 0) >= 5; },
    sample(d, now = Date.now()) {
      // MSFS reports 0,0 in its menus. A long gap or a jump means a new flight was loaded.
      if (!d || (Math.abs(d.latitude) < 0.01 && Math.abs(d.longitude) < 0.01)) return reset();
      const jumped = last && Math.hypot(d.latitude - last.latitude, (d.longitude - last.longitude + 540) % 360 - 180) * 60 > 2 + (now - lastAt) / 3600;
      if (last && (jumped || now - lastAt > 30000)) reset();
      const previous = last;
      if (!previous) { if (d.onGround) groundSince = now; else airSince = now - AIRBORNE_CONFIRM_MS; }
      else if (previous.onGround && !d.onGround) {
        airSince = now;
        if (!landing && d.groundSpeedKt > 25) takeoff = { ...values(d), time: now };
      } else if (!previous.onGround && d.onGround) {
        groundSince = now;
        if (landing) { landing.bounces++; touch(previous, d); }
        else if (takeoff) { settles++; takeoff = null; }
        else if (now - airSince >= AIRBORNE_CONFIRM_MS) {
          landing = { ...values(previous), altitude: d.altitudeFt, heading: d.headingTrue, time: now, rates: [], measured: false, bounces: 0 };
          touch(previous, d);
        }
      } else if (d.onGround) {
        if (landing) touch(previous, d);
        if (d.groundSpeedKt > 40 && !landing) roll.push(d.headingTrue); else if (d.groundSpeedKt < 30) { roll = []; settles = 0; }
      }
      if (landing && d.onGround && now - groundSince >= LANDING_SETTLE_MS) finishLanding(false);
      if (!d.onGround && now - airSince >= AIRBORNE_CONFIRM_MS) {
        if (landing) { finishLanding(true); takeoff ??= { ...values(d), time: airSince }; }
        if (takeoff) {
          const middle = roll[Math.floor(roll.length / 2)];
          const headingDeviation = roll.length ? Math.max(...roll.map(x => turn(x, middle))) : 0;
          const done = { ...takeoff, headingDeviation, settles, ...scoreTakeoff({ headingDeviation, settles }) };
          takeoff = null; roll = []; settles = 0;
          onTakeoff(done);
        }
      }
      goAround(d, now);
      last = d; lastAt = now;
    }
  };
}
