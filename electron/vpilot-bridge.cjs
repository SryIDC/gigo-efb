// Local receiver for the FLIGHTDECK vPilot plugin. It listens on this PC only, and
// every request needs the token, because any web page can reach 127.0.0.1.
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TYPES = new Set(["radio", "private", "broadcast", "selcal", "controller", "status"]);
const LIMIT = 500, MAX_BODY = 16000;
const POLL_MS = 20000;   // how long the plugin waits for a reply to send before asking again
const GONE_MS = 45000;   // the plugin reports every 15 seconds, so this long without it means vPilot is closed
const SEND_MS = 10000;
const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");

/** Keeps one token between launches, so the plugin only has to be set up once. */
function loadToken(file) {
  try {
    const saved = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{48}$/.test(saved)) return saved;
  } catch {}
  const token = crypto.randomBytes(24).toString("hex");
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, token, { mode: 0o600 }); } catch {}
  return token;
}

/** Writes endpoint and token where the plugin reads them, keeping any other lines. The plugin notices the change by itself. */
function writePluginConfig(file, { port, token }) {
  let lines = [];
  try { lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean); } catch {}
  const other = lines.filter(line => !/^\s*(endpoint|token)\s*=/i.test(line));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [`endpoint=http://127.0.0.1:${port}/message`, `token=${token}`, ...other].join("\r\n") + "\r\n");
}

function createVpilotBridge({ token = crypto.randomBytes(24).toString("hex"), port = 38741, configFile = "" } = {}) {
  let server = null, starting = null, lastSeen = null, network = null, configured = false, error = "";
  let messages = [], publish = () => {};
  let outbox = [], waitingPlugin = null, goneTimer = null;
  const sending = new Map(); // id to the reply that is on its way

  const status = () => ({ running: !!server, port: server?.address()?.port ?? port, lastSeen, network, plugin: !!goneTimer, configured, error, count: messages.length, token });
  const authorised = req => {
    const given = Buffer.from(String(req.headers["x-flightdeck-token"] || "")), wanted = Buffer.from(token);
    return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
  };
  const reply = (res, code, body) => {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };

  function keep(message) { messages = [message, ...messages].slice(0, LIMIT); publish({ type: "message", message }); }
  /** The plugin has just been in touch. */
  function seen() {
    const back = !goneTimer;
    clearTimeout(goneTimer); goneTimer = setTimeout(gone, GONE_MS); goneTimer.unref?.();
    if (back) publish({ type: "status", status: status() });
  }
  function gone() { clearTimeout(goneTimer); goneTimer = null; network = null; publish({ type: "status", status: status() }); }

  /** Hands the plugin whatever is waiting, or lets it wait. One line each, so it needs no JSON reader. */
  function deliver() {
    if (!waitingPlugin || !outbox.length) return;
    const { res, timer } = waitingPlugin;
    clearTimeout(timer); waitingPlugin = null;
    for (const item of outbox) item.handed = true;
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(outbox.map(m => [m.id, m.type, m.to, Buffer.from(m.text, "utf8").toString("base64")].join("\t")).join("\n"));
    outbox = [];
  }
  function poll(req, res) {
    seen();
    waitingPlugin?.finish();
    const finish = () => { clearTimeout(entry.timer); if (waitingPlugin === entry) waitingPlugin = null; if (!res.writableEnded) res.writeHead(200, { "Content-Type": "text/plain" }).end(); };
    const entry = { res, finish, timer: setTimeout(() => finish(), POLL_MS) };
    waitingPlugin = entry;
    res.on("close", () => { clearTimeout(entry.timer); if (waitingPlugin === entry) waitingPlugin = null; });
    deliver();
  }
  function sent(raw, res) {
    let d;
    try { d = JSON.parse(raw); } catch { return reply(res, 400, { error: "Invalid JSON" }); }
    sending.get(d?.id)?.finish(str(d.error, 300));
    reply(res, 202, { accepted: true });
  }
  /** Sends a reply as the pilot. Only ever called from a Send button, here or on the tablet in the game. */
  function send({ type, to, text } = {}) {
    const words = str(text, 1000).replace(/\s+/g, " ").trim(), recipient = str(to, 20).trim().toUpperCase();
    if (!words) return Promise.resolve({ error: "Type a message first." });
    if (words.length > 400) return Promise.resolve({ error: "Keep it under 400 characters." });
    if (type !== "radio" && !/^[A-Z0-9_-]{2,20}$/.test(recipient)) return Promise.resolve({ error: "Enter the callsign to send to." });
    if (!server || !goneTimer) return Promise.resolve({ error: "vPilot is not connected to this app." });
    if (!network?.connected) return Promise.resolve({ error: "vPilot is not connected to VATSIM." });
    return new Promise(resolve => {
      const item = { id: crypto.randomUUID(), type: type === "radio" ? "radio" : "private", to: type === "radio" ? "" : recipient, text: words, handed: false };
      const finish = error => {
        clearTimeout(timer); sending.delete(item.id); outbox = outbox.filter(m => m !== item);
        if (!error) keep({ id: item.id, type: item.type, time: new Date().toISOString(), from: network?.callsign || "Me", to: item.to, frequency: "", text: words, unread: false, mine: true });
        resolve(error ? { error } : { ok: true });
      };
      // Taken off the list on a timeout, so it cannot go out later when nobody expects it.
      const timer = setTimeout(() => finish(item.handed ? "vPilot did not confirm it. Check in vPilot before sending it again." : "vPilot did not pick it up, so it was not sent."), SEND_MS);
      sending.set(item.id, { finish });
      outbox.push(item); deliver();
    });
  }

  function receive(raw, res) {
    let d;
    try { d = JSON.parse(raw); } catch { return reply(res, 400, { error: "Invalid JSON" }); }
    seen();
    if (d?.type === "status") {
      // Old plugins only say it in words. Connection changes update the status chip; they are not messages to read.
      const next = { connected: typeof d.connected === "boolean" ? d.connected : !/disconnected/i.test(str(d.message, 100)), callsign: str(d.from, 100) };
      const changed = next.connected !== network?.connected || next.callsign !== network?.callsign;
      network = next;
      if (d.closing === true) gone(); else if (changed) publish({ type: "status", status: status() });
      return reply(res, 202, { accepted: true });
    }
    const text = str(d?.message || d?.text, 2000);
    if (!text) return reply(res, 400, { error: "message/text required" });
    const message = {
      id: crypto.randomUUID(), type: TYPES.has(d.type) ? d.type : "radio",
      time: str(d.timestamp, 50) || new Date().toISOString(),
      from: str(d.from || d.sender || d.callsign, 100), to: str(d.to, 100),
      frequency: str(d.frequency || d.freq, 20), text, unread: true
    };
    lastSeen = new Date().toISOString();
    keep(message);
    reply(res, 202, { accepted: true, id: message.id });
  }

  function handle(req, res) {
    if (!authorised(req)) { req.resume(); return reply(res, 401, { error: "Invalid bridge token" }); }
    if (req.method === "GET" && req.url === "/health") return reply(res, 200, { running: true, lastSeen, count: messages.length });
    if (req.method === "GET" && req.url === "/outbox") return poll(req, res);
    const accept = req.method === "POST" && { "/message": receive, "/sent": sent }[req.url];
    if (!accept) return reply(res, 404, { error: "GET /health, GET /outbox, POST /message, POST /sent" });
    const chunks = [];
    let size = 0;
    req.on("data", chunk => { size += chunk.length; if (size > MAX_BODY) req.destroy(); else chunks.push(chunk); });
    req.on("end", () => accept(Buffer.concat(chunks).toString("utf8"), res));
  }

  function start(callback) {
    if (callback) publish = callback;
    if (server) return Promise.resolve(status());
    if (starting) return starting;
    error = "";
    starting = new Promise(resolve => {
      const next = http.createServer(handle);
      next.once("error", e => {
        error = e.code === "EADDRINUSE" ? `Port ${port} is already in use. Close the other copy of this app and try again.` : e.message;
        resolve(status());
      });
      next.listen(port, "127.0.0.1", () => {
        server = next;
        next.on("error", e => { error = e.message; publish({ type: "status", status: status() }); });
        try { if (configFile) { writePluginConfig(configFile, { port, token }); configured = true; } }
        catch (e) { configured = false; error = "Could not write the plugin settings: " + e.message; }
        resolve(status());
      });
    }).finally(() => { starting = null; });
    return starting;
  }
  function stop() {
    for (const item of [...sending.values()]) item.finish("The bridge was stopped.");
    server?.close(); server?.closeAllConnections?.();
    server = null; network = null; clearTimeout(goneTimer); goneTimer = null;
    return status();
  }
  return {
    start, stop, status, send, list: () => messages,
    markRead() { messages = messages.map(m => ({ ...m, unread: false })); return messages; },
    clear() { messages = []; return messages; }
  };
}
module.exports = { createVpilotBridge, loadToken, writePluginConfig };
