// Local receiver for the FLIGHTDECK vPilot plugin. It listens on this PC only, and
// every request needs the token, because any web page can reach 127.0.0.1.
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TYPES = new Set(["radio", "private", "broadcast", "selcal", "controller", "status"]);
const LIMIT = 500, MAX_BODY = 16000;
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

/** Writes endpoint and token where the plugin reads them, keeping any other lines. */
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

  const status = () => ({ running: !!server, port: server?.address()?.port ?? port, lastSeen, network, configured, error, count: messages.length, token });
  const authorised = req => {
    const given = Buffer.from(String(req.headers["x-flightdeck-token"] || "")), wanted = Buffer.from(token);
    return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
  };
  const reply = (res, code, body) => {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };

  function receive(raw, res) {
    let d;
    try { d = JSON.parse(raw); } catch { return reply(res, 400, { error: "Invalid JSON" }); }
    const text = str(d?.message || d?.text, 2000);
    if (!text) return reply(res, 400, { error: "message/text required" });
    const message = {
      id: crypto.randomUUID(), type: TYPES.has(d.type) ? d.type : "radio",
      time: str(d.timestamp, 50) || new Date().toISOString(),
      from: str(d.from || d.sender || d.callsign, 100), to: str(d.to, 100),
      frequency: str(d.frequency || d.freq, 20), text, unread: true
    };
    lastSeen = new Date().toISOString();
    if (message.type === "status") {
      // Connection changes update the status chip; they are not messages to read.
      network = { connected: !/disconnected/i.test(text), callsign: message.from };
      publish({ type: "status", status: status() });
    } else {
      messages = [message, ...messages].slice(0, LIMIT);
      publish({ type: "message", message });
    }
    reply(res, 202, { accepted: true, id: message.id });
  }

  function handle(req, res) {
    if (!authorised(req)) { req.resume(); return reply(res, 401, { error: "Invalid bridge token" }); }
    if (req.method === "GET" && req.url === "/health") return reply(res, 200, { running: true, lastSeen, count: messages.length });
    if (req.method !== "POST" || req.url !== "/message") return reply(res, 404, { error: "GET /health, POST /message" });
    const chunks = [];
    let size = 0;
    req.on("data", chunk => { size += chunk.length; if (size > MAX_BODY) req.destroy(); else chunks.push(chunk); });
    req.on("end", () => receive(Buffer.concat(chunks).toString("utf8"), res));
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
    server?.close(); server?.closeAllConnections?.();
    server = null; network = null;
    return status();
  }
  return {
    start, stop, status, list: () => messages,
    markRead() { messages = messages.map(m => ({ ...m, unread: false })); return messages; },
    clear() { messages = []; return messages; }
  };
}
module.exports = { createVpilotBridge, loadToken, writePluginConfig };
