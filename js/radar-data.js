// Pure calculations on the VATSIM data feed, kept apart from the map so they can be tested.
const R_NM = 3440.065, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

export function distanceNm(a, b) {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Great-circle points as [lon, lat], with longitude kept continuous across the date line. */
export function greatCircle(a, b, steps = 64) {
  const d = distanceNm(a, b) / R_NM;
  if (!d) return [[a[1], a[0]], [b[1], b[0]]];
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(rad(a[0])) * Math.cos(rad(a[1])) + B * Math.cos(rad(b[0])) * Math.cos(rad(b[1]));
    const y = A * Math.cos(rad(a[0])) * Math.sin(rad(a[1])) + B * Math.cos(rad(b[0])) * Math.sin(rad(b[1]));
    const z = A * Math.sin(rad(a[0])) + B * Math.sin(rad(b[0]));
    let lon = deg(Math.atan2(y, x));
    if (out.length) lon += 360 * Math.round((out.at(-1)[0] - lon) / 360);
    out.push([lon, deg(Math.atan2(z, Math.hypot(x, y)))]);
  }
  return out;
}

/** "1855" and "0153" (HHMM, UTC) to departure and arrival times nearest to now. */
export function schedule(deptime, enroute, now = new Date()) {
  const m = String(deptime || "").padStart(4, "0").match(/^([01]\d|2[0-3])([0-5]\d)$/);
  if (!m || deptime === "0000") return { std: null, sta: null };
  let std = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), +m[1], +m[2]);
  if (std - now > 12 * 3600e3) std -= 86400e3;
  if (now - std > 12 * 3600e3) std += 86400e3;
  const e = String(enroute || "").padStart(4, "0").match(/^(\d{2})(\d{2})$/);
  const length = e ? (+e[1] * 60 + +e[2]) * 60e3 : 0;
  return { std: new Date(std), sta: length ? new Date(std + length) : null };
}

/** Distance flown, total and estimated landing time. */
export function progress(pilot, dep, arr, now = new Date()) {
  if (!dep || !arr) return null;
  const here = [pilot.latitude, pilot.longitude];
  const total = distanceNm(dep, arr), remaining = distanceNm(here, arr);
  const flown = Math.max(0, Math.min(total, total - remaining));
  const minutes = pilot.groundspeed >= 80 ? (remaining / pilot.groundspeed) * 60 : null;
  return { total, flown, remaining, fraction: total ? flown / total : 0, minutes, eta: minutes === null ? null : new Date(now.getTime() + minutes * 60e3) };
}

/** COM frequencies a pilot is tuned to, each with the controller heard on it, if any. */
export function frequencies(callsign, pilotPos, transceivers, controllers) {
  const byCallsign = new Map((transceivers || []).map(t => [t.callsign, t.transceivers || []]));
  const mhz = hz => (hz / 1e6).toFixed(3);
  const tuned = [...new Set((byCallsign.get(callsign) || []).map(t => mhz(t.frequency)))].slice(0, 2);
  return tuned.map(frequency => {
    const station = (controllers || []).find(c => c.facility > 0 && Number(c.frequency).toFixed(3) === frequency &&
      (byCallsign.get(c.callsign) || []).some(t => distanceNm(pilotPos, [t.latDeg, t.lonDeg]) <= Math.max(c.visual_range || 0, 250)));
    return { frequency, station: station?.callsign || null };
  });
}

export function registration(remarks) {
  const m = String(remarks || "").toUpperCase().match(/\bREG\/([A-Z0-9-]{3,8})\b/);
  return m ? m[1] : "";
}
