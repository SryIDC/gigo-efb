// The link between the tablet inside MSFS 2024 and this app. Listens on this PC only.
// The game side holds a WebSocket open; everything on it is one JSON message: { t: type, … }.
const http = require("node:http");
const crypto = require("node:crypto");
/** Loaded on start, so that the app itself runs without it. */
const webSocketServer = () => require("ws").WebSocketServer;

const MAX_MESSAGE = 256 * 1024;
const PING_MS = 4000, SILENT_MS = 40000; // a loading screen can keep the game from answering for a while
const STALE_MS = 12000; // aircraft data older than this is no longer shown as live
const num = (v, min, max) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);
/** What the aircraft data may hold: [lowest, highest]. Anything else is dropped before the app sees it. */
const LIVE = {
  latitude: [-90, 90], longitude: [-180, 180], altitudeFt: [-3000, 150000], indicatedAltitudeFt: [-3000, 150000], pressureAltitudeFt: [-3000, 150000], altitudeAglFt: [-1000, 150000],
  headingTrue: [-360, 360], headingMag: [-360, 360], trackTrue: [-360, 360], pitch: [-180, 180], bank: [-180, 180], groundSpeedKt: [-50, 5000], indicatedAirspeedKt: [-50, 2000], trueAirspeedKt: [-50, 5000], mach: [0, 10],
  verticalSpeedFpm: [-60000, 60000], gForce: [-20, 20], touchdownFps: [-200, 200], wingspanM: [0, 200], engineCount: [0, 12],
  windDir: [-360, 360], windKt: [0, 400], oatC: [-120, 80], qnhHpa: [800, 1100], seaLevelHpa: [800, 1100], gear: [0, 1], flaps: [0, 20], spoilers: [0, 100],
  apAltitudeFt: [0, 100000], apHeading: [-360, 360], apSpeedKt: [0, 2000], com1: [0, 200], com1Standby: [0, 200], com2: [0, 200], squawk: [0, 7777],
  fuelKg: [0, 500000], fuelCapacityKg: [0, 500000], weightKg: [0, 1000000], emptyKg: [0, 1000000], maxTakeoffKg: [0, 1000000], cgPercent: [-100, 200]
};
const FLAGS = ["onGround", "apMaster", "parkingBrake", "gearMoving"];
function cleanLive(d) {
  if (!d || num(d.latitude, -90, 90) === null || num(d.longitude, -180, 180) === null) return null;
  const out = {};
  for (const [key, [min, max]] of Object.entries(LIVE)) if (d[key] !== undefined) out[key] = num(d[key], min, max);
  for (const key of FLAGS) if (d[key] !== undefined) out[key] = !!d[key];
  for (const key of ["callsign", "aircraftTitle"]) if (d[key] !== undefined) out[key] = String(d[key]).slice(0, 120);
  if (Array.isArray(d.n1)) out.n1 = d.n1.slice(0, 4).map(v => num(v, 0, 200));
  return out;
}

function createGameBridge({ token = crypto.randomBytes(24).toString("hex"), port = 38742, version = "", actions = {}, publish = () => {}, load = webSocketServer, pingMs = PING_MS, silentMs = SILENT_MS, staleMs = STALE_MS } = {}) {
  let server = null, sockets = null, starting = null, error = "", clients = new Set(), known = null, liveAt = 0;
  const state = new Map(); // what the game side shows: sent whole when it connects, then as it changes

  const status = () => ({ running: !!server, port: server?.address()?.port ?? port, connected: clients.size > 0, version: known?.version || "", current: !known || known.version === version, error });
  const sameToken = given => { const a = Buffer.from(String(given || "")), b = Buffer.from(token); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  /** Any web page can try to open this address, but only a page says it comes from http(s). The game does not. */
  function allowed(req) {
    if (/^https?:/i.test(req.headers.origin || "")) return false;
    let given = null;
    try { given = new URL(req.url, "http://localhost").searchParams.get("token"); } catch { return false; }
    return given ? sameToken(given) : /^coui:/i.test(req.headers.origin || "");
  }
  const send = (socket, message) => { if (socket.readyState === 1) socket.send(JSON.stringify(message)); };

  async function receive(socket, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== "object") return;
    socket.heard = Date.now();
    if (m.t === "hello") {
      known = { version: String(m.version || "").slice(0, 20) };
      send(socket, { t: "welcome", version, state: Object.fromEntries(state) });
      publish({ type: "status", status: status() });
    } else if (m.t === "live") { const data = cleanLive(m.d); if (data) { liveAt = Date.now(); publish({ type: "live", data }); } }
    else if (m.t === "away") { liveAt = 0; publish({ type: "live", data: null }); }
    else if (m.t === "traffic") publish({ type: "traffic", traffic: (Array.isArray(m.list) ? m.list : []).slice(0, 300).flatMap(a => { const d = cleanLive(a); return d ? [{ ...d, id: String(a.id).slice(0, 40) }] : []; }) });
    else if (m.t === "event" && typeof m.name === "string") publish({ type: "event", name: m.name.slice(0, 30), data: m.data });
    else if (m.t === "ask" && typeof m.name === "string") {
      const answer = { t: "answer", id: m.id };
      try {
        const action = Object.prototype.hasOwnProperty.call(actions, m.name) ? actions[m.name] : null;
        if (!action) throw new Error("This version of the desktop app does not know that request.");
        answer.data = await action(m.args || {});
      } catch (e) { answer.error = e.message; }
      send(socket, answer);
    }
  }
  function connect(socket) {
    clients.add(socket); socket.heard = Date.now();
    socket.on("message", data => { receive(socket, data.toString("utf8")); });
    socket.on("pong", () => { socket.heard = Date.now(); });
    socket.on("error", () => {});
    socket.on("close", () => {
      clients.delete(socket);
      if (!clients.size) { known = null; liveAt = 0; publish({ type: "live", data: null }); }
      publish({ type: "status", status: status() });
    });
  }

  function start() {
    if (server) return Promise.resolve(status());
    if (starting) return starting;
    error = "";
    let WebSocketServer;
    try { WebSocketServer = load(); }
    catch { error = "The link to the in-game tablet is off: a package is missing. Close the app and run npm install. Everything else works."; return Promise.resolve(status()); }
    starting = new Promise(resolve => {
      const next = http.createServer((req, res) => { res.writeHead(404); res.end(); });
      const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
      next.on("upgrade", (req, socket, head) => {
        if (!allowed(req)) { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
        wss.handleUpgrade(req, socket, head, connect);
      });
      next.once("error", e => { error = e.code === "EADDRINUSE" ? `Port ${port} is already in use. Close the other copy of this app and try again.` : e.message; resolve(status()); });
      next.listen(port, "127.0.0.1", () => {
        server = next; sockets = wss;
        // The tablet's page stands still while the game does not draw it, so silence alone does not mean that
        // it is gone. The game's network code answers a ping by itself; only a crashed game does not.
        next.timer = setInterval(() => {
          const now = Date.now();
          for (const c of clients) if (now - c.heard > silentMs) c.terminate(); else if (c.readyState === 1) c.ping();
          if (liveAt && now - liveAt > staleMs) { liveAt = 0; publish({ type: "live", data: null }); }
        }, pingMs); next.timer.unref?.();
        resolve(status());
      });
    }).finally(() => { starting = null; });
    return starting;
  }
  function stop() {
    if (server) { clearInterval(server.timer); for (const c of clients) c.terminate(); sockets.close(); server.close(); server.closeAllConnections?.(); server = sockets = null; }
    return status();
  }
  return {
    start, stop, status, token,
    /** Keeps a value for the game side and sends it when it changed. */
    set(key, value) {
      const next = value ?? null;
      if (JSON.stringify(state.get(key) ?? null) === JSON.stringify(next)) return;
      state.set(key, next);
      for (const c of clients) send(c, { t: "set", key, value: next });
    }
  };
}
module.exports = { createGameBridge, cleanLive };
