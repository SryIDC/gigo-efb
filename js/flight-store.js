// Recorded flights, kept in this browser's own database because tracks are too big for local storage.
export const DATABASE = "flightdeck-flights";
const KEEP = 200;
let opened = null;
function open() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore("flights", { keyPath: "id" }); request.result.createObjectStore("tracks", { keyPath: "id" }); request.result.createObjectStore("current", { keyPath: "id" }); };
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opened = null; }; resolve(request.result); };
    request.onerror = () => { opened = null; reject(request.error); };
  });
  return opened;
}
async function run(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => { const t = db.transaction(stores, mode), r = work(...stores.map(s => t.objectStore(s))); t.oncomplete = () => resolve(r?.result); t.onerror = t.onabort = () => reject(t.error); });
}
export const listFlights = async () => (await run(["flights"], "readonly", s => s.getAll())).sort((a, b) => b.id - a.id);
export const loadTrack = async id => (await run(["tracks"], "readonly", s => s.get(id)))?.points || [];
export async function saveFlight({ points, ...flight }) {
  await run(["flights", "tracks"], "readwrite", (f, t) => { f.put(flight); t.put({ id: flight.id, points }); });
  for (const old of (await listFlights()).slice(KEEP)) await deleteFlight(old.id);
}
export const deleteFlight = id => run(["flights", "tracks"], "readwrite", (f, t) => { f.delete(id); t.delete(id); });
/** The flight being recorded, so closing the app does not lose it. Null clears it. */
export const saveCurrent = flight => run(["current"], "readwrite", s => { if (flight) s.put({ id: 1, flight }); else s.clear(); });
export const loadCurrent = async () => (await run(["current"], "readonly", s => s.get(1)))?.flight || null;
export const deleteAll = () => new Promise(resolve => { opened?.then(db => db.close()); opened = null; const r = indexedDB.deleteDatabase(DATABASE); r.onsuccess = r.onerror = r.onblocked = () => resolve(); });
