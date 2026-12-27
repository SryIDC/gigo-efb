// VATSIM's public data, fetched once and shared by the apps that need it.
let request = null;
const cache = new Map();
export const initFeed = api => { request = api; };
/** The parsed feed ("data" or "bookings"), at most `maxAge` milliseconds old. */
export function feed(name, maxAge = 45000) {
  const held = cache.get(name);
  if (held && Date.now() - held.at < maxAge) return held.promise;
  const entry = { at: Date.now(), promise: request("vatsim", { feed: name }).then(r => { if (r.status !== 200) throw new Error(r.body?.error || "VATSIM data unavailable"); return r.body; }) };
  entry.promise.catch(() => { if (cache.get(name) === entry) cache.delete(name); });
  cache.set(name, entry);
  return entry.promise;
}
