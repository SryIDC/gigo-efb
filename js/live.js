// Fast aircraft data, several times a second. Runs only while something on screen needs it.
const desktop = window.flightdeckBuildInfo, users = new Set(), listeners = new Set();
const apply = () => desktop?.simLive?.(users.size > 0 && !document.hidden);
/** Each user switches its own need on and off. */
export function needLive(user, on) { const before = users.size > 0; if (on) users.add(user); else users.delete(user); if (users.size > 0 !== before) apply(); }
export const onLiveData = listener => { listeners.add(listener); };
desktop?.onSimLive?.(update => { for (const listener of listeners) listener(update); });
document.addEventListener("visibilitychange", apply);
