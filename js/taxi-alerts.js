// Runway and taxi callouts, worked out from the same geometry as the map. Simulation only.
import { ahead, onRunway, runwayFrame, turnAngle, distanceM, pointOnLine } from "./geo.js";

const KT = 0.514444;
const spoken = name => String(name).split("/")[0].replace(/L$/, " left").replace(/R$/, " right").replace(/C$/, " center").replace(/\d/g, d => ` ${"zero one two three four five six seven eight niner".split(" ")[d]}`).trim();
/** The name of the end you are taking off from when lined up on this heading. */
export function runwayInUse(runway, heading) {
  const forward = Math.abs(turnAngle(runway.heading, heading)) < 90;
  return runway.ends[forward ? 0 : 1] || runway.name;
}
/** Metres of runway left ahead of the aircraft. */
export function runwayRemaining(runway, position, heading) {
  const { along } = runwayFrame(runway, position);
  return runway.length / 2 - (Math.abs(turnAngle(runway.heading, heading)) < 90 ? along : -along);
}

export function createTaxiAlerts() {
  let active = new Map(), lastSpeed = 0, slowest = 40;
  /**
   * Returns the alerts for this moment, most serious first: { id, level, text, say, fresh }.
   * `fresh` is true once per event, for sound and pop-ups.
   */
  function update(d, { graph, progress = null, traffic = [] }) {
    const now = new Map(), add = (id, level, text, say) => now.set(id, { id, level, text, say });
    if (d?.onGround && graph) {
      const at = [d.longitude, d.latitude], speed = Math.max(0, d.groundSpeedKt) * KT;
      const on = graph.runways.find(r => onRunway(r, at));
      if (on) {
        const lined = [0, 180].some(x => Math.abs(turnAngle(on.heading + x, d.headingTrue)) < 20), end = runwayInUse(on, d.headingTrue);
        if (lined) add(`on:${on.name}`, "info", `On runway ${end} · ${Math.round(runwayRemaining(on, at, d.headingTrue) / 10) * 10} m remaining`, `On runway ${spoken(end)}`);
        else add(`on:${on.name}`, "info", `On runway ${on.name}`, `On runway ${spoken(end)}`);
        // Lining up on a runway other than the cleared one is the mistake worth catching.
        const stop = progress?.stop;
        if (lined && d.groundSpeedKt > 30 && d.groundSpeedKt > lastSpeed && stop?.runway && !on.ends.some(e => String(stop.token).split("/").includes(e))) add("wrong", "warning", `Check runway: cleared to ${stop.token}, on ${end}`, "Check runway");
      } else if (d.groundSpeedKt > 2) {
        // The place to stop comes from the route, so it is announced by distance to it, not to the runway.
        const stop = progress && !progress.done && progress.offM < 40 ? progress.stop : null, warnM = Math.max(60, speed * 8);
        const held = r => !!stop?.runway && r.ends.some(e => String(stop.token).split("/").includes(e));
        if (stop && progress.stopM < warnM) add("hold", "warning", `Hold short ${stop.runway ? "runway " : ""}${stop.token}`, `Hold short, ${stop.runway ? `runway ${spoken(stop.token)}` : spoken(stop.token)}`);
        // Look along the nose as far as eight seconds, but at least the length of an airliner.
        const reach = Math.min(220, Math.max(70, speed * 8));
        for (const r of graph.runways) {
          let hitM = null;
          for (let m = 5; m <= reach && hitM === null; m += 5) if (onRunway(r, ahead(at, d.headingTrue, m))) hitM = m;
          if (hitM === null || (held(r) && now.has("hold"))) continue;
          add(`near:${r.name}`, "caution", `Approaching runway ${r.name}`, `Approaching runway ${spoken(r.name)}`);
        }
      }
      // Speeding up well past taxi speed, away from any runway. Leaving a runway fast and slowing down is normal.
      slowest = graph.runways.some(r => onRunway(r, at, 40)) ? Infinity : d.groundSpeedKt <= 40 ? 40 : Math.min(slowest, d.groundSpeedKt);
      if (d.groundSpeedKt >= slowest + 4) add("taxiway", "warning", "Caution: you are on a taxiway", "Caution, taxiway");
      if (progress && !progress.done && !on && progress.offM > 40 && progress.offM < 400 && progress.alongM > 20 && d.groundSpeedKt > 3) add("off", "caution", `Off the cleared route by ${Math.round(progress.offM)} m`, "Check taxi route");
      for (const t of traffic) {
        if (!t.onGround || d.groundSpeedKt < 2) continue;
        const spot = pointOnLine([at, ahead(at, d.headingTrue, 160)], [t.longitude, t.latitude]);
        const clear = ((d.wingspanM || 36) + (t.wingspanM || 36)) / 2 + 5;
        const gap = distanceM(at, [t.longitude, t.latitude]);
        if (spot.alongM > 15 && spot.offM < clear && gap < Math.max(100, speed * 12)) { add(`traffic:${t.id}`, "caution", `Traffic ahead${t.callsign ? ` · ${t.callsign}` : ""} · ${Math.round(gap)} m`, "Traffic ahead"); break; }
      }
      lastSpeed = d.groundSpeedKt;
    } else { lastSpeed = 0; slowest = 40; }
    const rank = { warning: 0, caution: 1, info: 2 };
    const list = [...now.values()].map(a => ({ ...a, fresh: !active.has(a.id) || rank[a.level] < rank[active.get(a.id).level] })).sort((a, b) => rank[a.level] - rank[b.level]);
    active = now;
    return list;
  }
  return { update, reset() { active = new Map(); lastSpeed = 0; slowest = 40; } };
}
