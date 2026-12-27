// When to go down and how steeply. Plain geometry over the ground, so wind is in the ground speed. No page code in here.
const FT_PER_NM = 6076.12, SLOW_NM = 5; // 300 to 250 kt at 10,000 ft takes about 1 NM for each 10 kt
export const pathFtPerNm = angle => Math.tan(angle * Math.PI / 180) * FT_PER_NM;
export const fpmFor = (angle, groundSpeedKt) => pathFtPerNm(angle) * groundSpeedKt / 60;

const slows = target => target < 10000;
/** Height the path calls for at a distance from the airport. Level at 10,000 ft while slowing to 250 kt. */
export function pathAltitude({ targetFt, targetNm, angle }, distanceNm) {
  const k = pathFtPerNm(angle), x = distanceNm - targetNm;
  if (x <= 0) return targetFt;
  const to10 = (10000 - targetFt) / k;
  return !slows(targetFt) || x <= to10 ? targetFt + x * k : x <= to10 + SLOW_NM ? 10000 : targetFt + (x - SLOW_NM) * k;
}
/** Distance from the airport at which to leave an altitude. */
export function topOfDescent({ targetFt, targetNm, angle }, altitudeFt) {
  const lose = altitudeFt - targetFt;
  return lose <= 0 ? targetNm : targetNm + lose / pathFtPerNm(angle) + (slows(targetFt) && altitudeFt > 10000 ? SLOW_NM : 0);
}
/** Live guidance from where the aircraft is now. */
export function descentGuidance(plan, { altitudeFt, groundSpeedKt, distanceNm }) {
  const todNm = topOfDescent(plan, altitudeFt), toTarget = distanceNm - plan.targetNm, moving = groundSpeedKt > 40;
  return {
    todNm, toTodNm: distanceNm - todNm, minutesToTod: moving ? (distanceNm - todNm) / groundSpeedKt * 60 : null,
    pathFt: pathAltitude(plan, distanceNm), aboveFt: altitudeFt - pathAltitude(plan, distanceNm),
    pathFpm: moving ? fpmFor(plan.angle, groundSpeedKt) : null,
    requiredFpm: moving && toTarget > 0 && altitudeFt > plan.targetFt ? (altitudeFt - plan.targetFt) / (toTarget / groundSpeedKt * 60) : null
  };
}
