const { app, BrowserWindow, shell, dialog, ipcMain, session } = require("electron");
const { spawn } = require("node:child_process");
const { autoUpdater } = require("electron-updater");
const path = require("node:path");
const { createSimBridge } = require("./sim.cjs");
const { createVpilotBridge, loadToken } = require("./vpilot-bridge.cjs");
const { createGameBridge } = require("./game-bridge.cjs");
const { createGameInstaller } = require("./game-install.cjs");
const { createVpilotInstaller, PLUGIN: VPILOT_PLUGIN } = require("./vpilot-install.cjs");
const fs = require("node:fs");
const { fileURLToPath } = require("node:url");

const OAUTH_PROTOCOL = "flightdeck";
let mainWindow = null;
let pendingOAuthUrl = null;
let latestBuildVersion = null;
const appPathFile = path.join(app.getPath("userData"), "app-paths.json");

function readAppPaths() {
  try { return JSON.parse(fs.readFileSync(appPathFile, "utf8")); }
  catch { return {}; }
}

function handleOAuthUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.startsWith(OAUTH_PROTOCOL + "://")) return;
  pendingOAuthUrl = rawUrl;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow(true);
    return;
  }
  if (!mainWindow.webContents.getURL().includes("auth.html")) {
    mainWindow.loadFile(path.join(__dirname, "..", "auth.html"));
  } else {
    mainWindow.webContents.send("flightdeck:oauth-callback", rawUrl);
    pendingOAuthUrl = null;
  }
}

if (process.defaultApp) {
  if (process.argv.length >= 2) app.setAsDefaultProtocolClient(OAUTH_PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(OAUTH_PROTOCOL);
}

const initialOAuthUrl = process.argv.find(arg => arg.startsWith(OAUTH_PROTOCOL + "://"));
if (initialOAuthUrl) pendingOAuthUrl = initialOAuthUrl;

app.on("open-url", (event, url) => {
  event.preventDefault();
  handleOAuthUrl(url);
});

app.on("second-instance", (_event, commandLine) => {
  const url = commandLine.find(arg => arg.startsWith(OAUTH_PROTOCOL + "://"));
  if (url) handleOAuthUrl(url);
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// Store and Xbox installs block direct access to FlightSimulator2024.exe, so the
// simulator is started through Windows or Steam instead of by file path.
ipcMain.handle("flightdeck:sim-launch", async (_event, edition) => {
  if (process.platform !== "win32") return { error: "MSFS 2024 can only be started on Windows." };
  try {
    if (edition === "steam") await shell.openExternal("steam://rungameid/2537590");
    else spawn("explorer.exe", ["shell:AppsFolder\\Microsoft.Limitless_8wekyb3d8bbwe!App"], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    return { ok: true };
  } catch (error) { return { error: error.message }; }
});

const COMPANIONS = { chaseplane: "ChasePlane", vpilot: "vPilot", simlink: "Navigraph Simlink" };
function companionPath(key) {
  if (!COMPANIONS[key]) return "";
  const chosen = readAppPaths()[key];
  if (chosen || key !== "simlink") return chosen || "";
  return [
    [process.env.ProgramFiles, "Navigraph", "Simlink"],
    [process.env.LOCALAPPDATA, "Programs", "Navigraph Simlink"],
    [process.env.LOCALAPPDATA, "Navigraph", "Simlink"]
  ].filter(([root]) => root).map(parts => path.join(...parts, "Simlink.exe")).find(file => fs.existsSync(file)) || "";
}
ipcMain.handle("flightdeck:app-path", (_event, key) => companionPath(key));
ipcMain.handle("flightdeck:app-choose", async (_event, key) => {
  if (!COMPANIONS[key]) return { error: "Unknown program." };
  const result = await dialog.showOpenDialog({ title: "Choose " + COMPANIONS[key], properties: ["openFile"], filters: [{ name: "Programs and shortcuts", extensions: ["exe", "lnk"] }] });
  if (result.canceled || !result.filePaths[0]) return { cancelled: true };
  fs.writeFileSync(appPathFile, JSON.stringify({ ...readAppPaths(), [key]: result.filePaths[0] }), "utf8");
  return { ok: true };
});
ipcMain.handle("flightdeck:custom-app-choose", async () => {
  const result = await dialog.showOpenDialog({ title: "Choose custom app", properties: ["openFile"], filters: [{ name: "Apps and shortcuts", extensions: ["exe", "lnk", "bat", "cmd"] }] });
  return result.canceled ? { cancelled: true } : { path: result.filePaths[0] };
});
ipcMain.handle("flightdeck:custom-app-launch", async (_event, file) => {
  if (typeof file !== "string" || !path.isAbsolute(file) || !fs.existsSync(file)) return { error: "Choose a valid app path first." };
  if (!/\.(exe|lnk|bat|cmd)$/i.test(file)) return { error: "Only executable files and Windows shortcuts can be launched." };
  const error = await shell.openPath(file); return error ? { error } : { ok: true };
});
ipcMain.handle("flightdeck:app-launch", async (_event, key) => {
  const file = companionPath(key);
  if (!file) return { error: "Choose the program first." };
  const error = await shell.openPath(file);
  return error ? { error } : { ok: true };
});

// Third-party sites get their own window with no access to the app bridge.
const SITES = { navigraph: "https://charts.navigraph.com/", vatsimradar: "https://vatsim-radar.com/" };
const siteWindows = {};
ipcMain.handle("flightdeck:open-site", (_event, key) => {
  if (!SITES[key]) return { error: "Unknown site." };
  if (siteWindows[key] && !siteWindows[key].isDestroyed()) { siteWindows[key].focus(); return { ok: true }; }
  const win = new BrowserWindow({ width: 1280, height: 860, autoHideMenuBar: true, backgroundColor: "#0d1117",
    webPreferences: { partition: "persist:" + key, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  siteWindows[key] = win;
  win.loadURL(SITES[key]);
  return { ok: true };
});

// The desktop app has no /api server, so these requests run in the main process.
const upstream = () => import("../lib/upstream.mjs");
ipcMain.handle("flightdeck:simbrief", async (_event, params) => (await upstream()).simbrief(params || {}));
ipcMain.handle("flightdeck:weather", async (_event, params) => (await upstream()).weather(params || {}));
ipcMain.handle("flightdeck:vatsim", async (_event, params) => (await upstream()).vatsim(params || {}));
ipcMain.handle("flightdeck:events", async () => (await upstream()).events());

function broadcastBuildInfo() {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send("flightdeck:build-info-updated", { version: app.getVersion(), latest: latestBuildVersion });
}
ipcMain.handle("flightdeck:build-info", () => ({ version: app.getVersion(), latest: latestBuildVersion }));
async function osmSurface(query) {
  if (typeof query !== "string" || query.length > 12000 || !query.includes("[out:json]")) throw new Error("Invalid airport surface query");
  const response = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      "Accept": "application/json",
      "User-Agent": "Gigo-EFB/0.2 (+https://github.com/SryIDC/gigo-efb)"
    },
    body: new URLSearchParams({ data: query }),
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error("Overpass HTTP " + response.status + (detail ? ": " + detail.replace(/\s+/g, " ") : ""));
  }
  return response.json();
}
ipcMain.handle("flightdeck:osm-surface", (_event, query) => osmSurface(query));
ipcMain.handle("flightdeck:update-check", async () => {
  if (!app.isPackaged) return { message: "Auto-updates are available in the installed packaged app." };
  try { const result = await autoUpdater.checkForUpdates(); return { message: result ? "Update check complete" : "Checking for updates…" }; }
  catch (error) { return { message: "Update check failed: " + error.message }; }
});
ipcMain.handle("flightdeck:update-download", () => app.isPackaged ? autoUpdater.downloadUpdate() : { message: "Not packaged" });
ipcMain.handle("flightdeck:update-install", () => { if (app.isPackaged) autoUpdater.quitAndInstall(); });


// MSFS SimConnect telemetry for the user's own aircraft.
const sendToApp = (channel, payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload); };
// Two sources for the same aircraft: SimConnect, and the tablet inside the game. SimConnect leads when both
// are there, and the game adds what SimConnect was not asked for. Either one alone is enough.
let gameData = null, gameSentAt = 0, wantLive = false;
const GAME_STATUS_MS = 1000;
function mergedStatus(sim) {
  if (sim.connected) return { ...sim, source: gameData ? "both" : "simconnect", data: sim.data && gameData ? { ...gameData, ...Object.fromEntries(Object.entries(sim.data).filter(([, v]) => v !== null)) } : sim.data };
  return gameData ? { connected: true, state: "connected", source: "game", message: "Connected through the tablet in the game.", data: gameData } : sim;
}
const simBridge = createSimBridge(status => {
  sendToApp("flightdeck:simconnect-status", mergedStatus(status));
  // MSFS was closed or restarted: keep looking for it until the user disconnects.
  if (!status.connected && status.state !== "connecting") scheduleSimConnectRetry();
}, undefined, live => sendToApp("flightdeck:sim-live", live));
const vpilotBridge = createVpilotBridge({
  token: loadToken(path.join(app.getPath("userData"), "vpilot-token")),
  configFile: path.join(app.getPath("appData"), "FLIGHTDECK", "vpilot-bridge.ini")
});
ipcMain.handle("flightdeck:vpilot-start", () => vpilotBridge.start(payload => { sendToApp("flightdeck:vpilot-event", payload); shareMessages(); }));
const vpilotInstaller = createVpilotInstaller({
  source: path.join(__dirname, "vpilot-plugin", "bin", VPILOT_PLUGIN),
  chosen: () => {
    const file = companionPath("vpilot");
    try { return /\.lnk$/i.test(file) ? shell.readShortcutLink(file).target : file; } catch { return ""; }
  }
});
ipcMain.handle("flightdeck:vpilot-plugin", () => vpilotInstaller.status());
ipcMain.handle("flightdeck:vpilot-install", async () => {
  let state = vpilotInstaller.status();
  if (state.available && !state.folder) {
    const picked = await dialog.showOpenDialog({ title: "Where is vPilot.exe?", properties: ["openFile"], filters: [{ name: "vPilot", extensions: ["exe"] }] });
    if (picked.canceled || !picked.filePaths[0]) return { ...state, cancelled: true };
    fs.writeFileSync(appPathFile, JSON.stringify({ ...readAppPaths(), vpilot: picked.filePaths[0] }), "utf8");
    state = vpilotInstaller.status();
  }
  let moveStray = false;
  if (state.stray.length) {
    const answer = await dialog.showMessageBox({ type: "question", buttons: ["Turn them off", "Leave them"], defaultId: 0, cancelId: 1, title: "vPilot plugins", message: "vPilot's Plugins folder holds a copy of vPilot's own file, usually left there by an aircraft installer. It stops plugins from loading.", detail: state.stray.join("\n") + "\n\nTurning them off adds .disabled to their names. Nothing is deleted." });
    moveStray = answer.response === 0;
  }
  return vpilotInstaller.install({ moveStray });
});
ipcMain.handle("flightdeck:vpilot-send", (_event, message) => vpilotBridge.send(message));
ipcMain.handle("flightdeck:vpilot-read", () => { const list = vpilotBridge.markRead(); shareMessages(); return list; });
ipcMain.handle("flightdeck:vpilot-clear", () => { const list = vpilotBridge.clear(); shareMessages(); return list; });
ipcMain.handle("flightdeck:vpilot-status", () => vpilotBridge.status());
ipcMain.handle("flightdeck:vpilot-messages", () => vpilotBridge.list());
ipcMain.handle("flightdeck:vpilot-stop", () => vpilotBridge.stop());
ipcMain.handle("flightdeck:simconnect-status", () => mergedStatus(simBridge.status()));

// Auto-connect at EFB launch and retry while MSFS is closed, starting or loading.
// Disconnecting by hand switches this off until the next manual connect.
let simAutoConnect = true;
let simRetryTimer = null;
function scheduleSimConnectRetry(delay = 12000) {
  if (!simAutoConnect || simRetryTimer) return;
  simRetryTimer = setTimeout(() => {
    simRetryTimer = null;
    if (simAutoConnect && !simBridge.status().connected) simBridge.connect();
  }, delay);
}
function setSimAutoConnect(enabled) {
  simAutoConnect = enabled;
  clearTimeout(simRetryTimer); simRetryTimer = null;
}
ipcMain.handle("flightdeck:simconnect-connect", () => { setSimAutoConnect(true); return simBridge.connect().then(mergedStatus); });
ipcMain.handle("flightdeck:simconnect-disconnect", () => { setSimAutoConnect(false); return mergedStatus(simBridge.disconnect()); });
ipcMain.handle("flightdeck:simconnect-auto", (_event, enabled) => {
  setSimAutoConnect(enabled !== false);
  if (simAutoConnect && !simBridge.status().connected) scheduleSimConnectRetry(1000);
  return { enabled: simAutoConnect };
});

// Navigraph Simlink is a separate app; only report whether its process is running.
ipcMain.handle("flightdeck:simlink-status", () => new Promise(resolve => {
  if (process.platform !== "win32") return resolve({ running: false });
  const child = spawn("tasklist.exe", ["/fo", "csv", "/nh"], { windowsHide: true });
  let out = "";
  child.stdout.on("data", d => (out += d));
  child.on("error", () => resolve({ running: false }));
  child.on("close", () => resolve({ running: /^"[^"]*simlink[^"]*"/im.test(out) }));
}));

// VATSIM sign-in happens on the web deployment, in its own window and cookie jar.
const VATSIM_ORIGIN = "https://gigo-efb.iniyan-at2k7.workers.dev";
const vatsimSession = () => session.fromPartition("persist:vatsim");
async function vatsimAccount() {
  try {
    const res = await vatsimSession().fetch(VATSIM_ORIGIN + "/api/vatsim/oauth/me", { credentials: "include", cache: "no-store" });
    return await res.json();
  } catch { return { configured: false, connected: false }; }
}
ipcMain.handle("flightdeck:vatsim-account", vatsimAccount);
ipcMain.handle("flightdeck:vatsim-login", () => new Promise(resolve => {
  const win = new BrowserWindow({ width: 520, height: 760, autoHideMenuBar: true, backgroundColor: "#0d1117",
    webPreferences: { partition: "persist:vatsim", contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.on("did-navigate", (_event, url, code) => {
    if (code === 200 && url.startsWith(VATSIM_ORIGIN + "/api/vatsim/oauth/callback")) win.close();
  });
  win.on("closed", () => resolve(vatsimAccount()));
  win.loadURL(VATSIM_ORIGIN + "/api/vatsim/oauth/start").catch(() => {});
}));
ipcMain.handle("flightdeck:vatsim-logout", async () => {
  try { await vatsimSession().fetch(VATSIM_ORIGIN + "/api/vatsim/oauth/logout", { method: "POST", credentials: "include" }); } catch {}
  await vatsimSession().clearStorageData();
  return vatsimAccount();
});


// Local scenery package inventory and normalized airport cache (no raw asset redistribution).
const { createSceneryEngine } = require("./scenery-engine.cjs");
const sceneryEngine = createSceneryEngine({ userDataPath: app.getPath("userData"), facilityProvider: async icao => {
  const layout = await simBridge.airport(icao);
  return layout && { name: layout.name, layout };
} });
// Always read again while the simulator is running, because scenery can change. The saved copy is for planning offline.
async function simAirport(icao) {
  try {
    if (simBridge.status().connected) {
      const result = await sceneryEngine.extract(icao);
      return result.ok ? { source: "simulator", layout: result.airport.layout } : { error: "The simulator has no layout for " + icao + "." };
    }
    const saved = sceneryEngine.load(icao);
    return saved?.layout ? { source: "saved", savedAt: saved.extractedAt, layout: saved.layout } : { error: "The simulator is not connected." };
  } catch (error) { return { error: error.message }; }
}
ipcMain.handle("flightdeck:sim-airport", (_event, icao) => simAirport(icao));
ipcMain.handle("flightdeck:sim-live", (_event, enabled) => { wantLive = enabled === true; return simBridge.setLive(wantLive); });

// ---------- the tablet inside MSFS 2024 ----------
let airportList = null;
const airports = () => (airportList ??= import("../js/data/airports.js").then(m => m.default));
const icaoOf = v => { const code = String(v || "").trim().toUpperCase(); if (!/^[A-Z0-9]{3,4}$/.test(code)) throw new Error("Enter an airport ICAO code."); return code; };
const gameBridge = createGameBridge({
  token: loadToken(path.join(app.getPath("userData"), "game-token")), version: app.getVersion(),
  actions: {
    /** Nearest airport with a published position, for opening the map by itself. */
    async near({ lat, lon, withinKm }) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("No position.");
      const across = Math.cos(lat * Math.PI / 180) * 111.32, limit = Math.min(60, Math.max(3, Number(withinKm) || 7));
      let best = null;
      for (const [icao, a] of Object.entries(await airports())) { const km = Math.hypot((a[0] - lat) * 111.32, (a[1] - lon) * across); if (km < limit && (!best || km < best.km)) best = { icao, name: a[2], km }; }
      return best;
    },
    async place({ icao }) { const a = (await airports())[icaoOf(icao)]; if (!a) throw new Error("Unknown airport."); return { lat: a[0], lon: a[1], name: a[2] }; },
    /** The layout from the simulator's scenery, and the mapped surface for aprons and real names. */
    async airport({ icao }) {
      const code = icaoOf(icao), known = (await airports())[code], sim = await simAirport(code);
      const centre = sim.layout ? [sim.layout.lat, sim.layout.lon] : known;
      let elements = null;
      if (centre) { const { surfaceQuery } = await import("../js/taxi-route.js"); elements = await osmSurface(surfaceQuery([centre[1], centre[0]])).then(r => r.elements, () => null); }
      if (!sim.layout && !elements) throw new Error(`No map of ${code} right now. Connect the simulator in Sim Link on the PC, or check its internet connection.`);
      return { icao: code, name: sim.layout?.name || known?.[2] || "", layout: sim.layout || null, source: sim.source || "osm", elements };
    },
    async weather({ icao }) { const { weather } = await upstream(), result = await weather({ icao: icaoOf(icao) }); if (result.status !== 200) throw new Error(result.body?.error || "Weather unavailable."); return result.body; },
    async events() { const { events } = await upstream(), result = await events(); if (result.status !== 200) throw new Error("Events unavailable."); return (result.body.events || []).slice(0, 30); },
    send: message => vpilotBridge.send(message),
    /** Changes to the flight, checklists and clearance are made by the desktop app, which then sends the new state back. */
    async do({ name, args }) {
      if (!["check", "clearance", "import", "markRead"].includes(name)) throw new Error("Unknown request.");
      if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents.getURL().includes("index.html")) throw new Error("Open Flight EFB on the PC and sign in first.");
      sendToApp("flightdeck:game-event", { type: "do", name, args });
      return true;
    }
  },
  publish(event) {
    if (event.type === "live") {
      const had = !!gameData;
      gameData = event.data;
      if (!gameData && !had) return;
      const own = simBridge.status().connected;
      if (gameData && wantLive && !own) sendToApp("flightdeck:sim-live", { type: "position", position: gameData });
      // The pages expect one full sample a second.
      if (!own && (!gameData || Date.now() - gameSentAt >= GAME_STATUS_MS)) { gameSentAt = Date.now(); sendToApp("flightdeck:simconnect-status", mergedStatus(simBridge.status())); }
    } else if (event.type === "traffic") { if (wantLive && !simBridge.status().connected) sendToApp("flightdeck:sim-live", event); }
    else sendToApp("flightdeck:game-event", event);
  }
});
const gameInstaller = createGameInstaller({
  source: path.join(__dirname, "..", "ingame", "package"),
  link: () => ({ port: gameBridge.status().port, token: gameBridge.token }),
  chosen: () => readAppPaths().msfsCommunity || ""
});
const gameStatus = extra => ({ ...gameBridge.status(), install: gameInstaller.status(), ...extra });
ipcMain.handle("flightdeck:game-status", () => gameStatus());
ipcMain.handle("flightdeck:game-remove", () => { const { error, ok } = gameInstaller.remove(); return gameStatus({ error, ok }); });
ipcMain.handle("flightdeck:game-install", async () => {
  let done = gameInstaller.install();
  if (done.needsFolder) {
    const picked = await dialog.showOpenDialog(mainWindow, { title: "Find the MSFS 2024 Community folder", properties: ["openDirectory"] });
    if (picked.canceled) return gameStatus({ error: done.error });
    if (path.basename(picked.filePaths[0]).toLowerCase() !== "community") return gameStatus({ error: "Choose the folder named Community inside the simulator's Packages folder." });
    fs.writeFileSync(appPathFile, JSON.stringify({ ...readAppPaths(), msfsCommunity: picked.filePaths[0] }), "utf8");
    done = gameInstaller.install();
  }
  return gameStatus({ error: done.error, ok: done.ok });
});
const GAME_KEYS = new Set(["flight", "checks", "clearance", "controller", "prefs", "landing"]);
ipcMain.on("flightdeck:game-set", (_event, key, value) => { if (GAME_KEYS.has(key)) gameBridge.set(key, value); });
/** vPilot messages reach the game directly. */
function shareMessages() { const { running, plugin, network } = vpilotBridge.status(); gameBridge.set("messages", { online: !!(running && plugin && network?.connected), callsign: network?.callsign || "", list: vpilotBridge.list().slice(0, 40) }); }
ipcMain.handle("flightdeck:scenery-inventory", () => sceneryEngine.inventory());
ipcMain.handle("flightdeck:scenery-cache-load", (_event, icao) => sceneryEngine.load(icao));
ipcMain.handle("flightdeck:scenery-cache-import", async () => {
  const result = await dialog.showOpenDialog({ title: "Import airport data JSON", properties: ["openFile"], filters: [{ name: "Airport JSON", extensions: ["json"] }] });
  if (result.canceled || !result.filePaths[0]) return { cancelled: true };
  return { ok: true, airport: sceneryEngine.importAirport(result.filePaths[0]) };
});
ipcMain.handle("flightdeck:scenery-cache-export", async (_event, icao) => {
  const result = await dialog.showSaveDialog({ title: "Export airport data", defaultPath: String(icao || "airport").toUpperCase() + ".json", filters: [{ name: "Airport JSON", extensions: ["json"] }] });
  if (result.canceled || !result.filePath) return { cancelled: true };
  return { ok: true, path: sceneryEngine.exportAirport(icao, result.filePath) };
});
ipcMain.handle("flightdeck:scenery-extract", (_event, icao) => sceneryEngine.extract(icao));

const APP_ROOT = path.join(__dirname, "..");
/** True only for this app's own pages, not for any other file on the PC. */
function isAppPage(url) {
  try { return url.startsWith("file:") && !path.relative(APP_ROOT, fileURLToPath(url)).startsWith("..") && !path.isAbsolute(path.relative(APP_ROOT, fileURLToPath(url))); }
  catch { return false; }
}
function createWindow(openAuth = false) {
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 900, minHeight: 620,
    backgroundColor: "#0c0e10", title: "Flight EFB", autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      preload: path.join(__dirname, "preload.cjs")
    }
  });
  mainWindow.loadFile(path.join(__dirname, "..", openAuth ? "auth.html" : "index.html"));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) shell.openExternal(url);
    return { action: "deny" };
  });
  // Only local app pages may load in the window, which holds the preload bridge.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isAppPage(url)) return;
    event.preventDefault();
    if (url.startsWith("https://")) shell.openExternal(url);
  });
  mainWindow.webContents.on("did-finish-load", () => {
    if (pendingOAuthUrl && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("flightdeck:oauth-callback", pendingOAuthUrl);
      pendingOAuthUrl = null;
    }
  });
  mainWindow.on("closed", () => { mainWindow = null; });
}

function setupAutoUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = false;
  autoUpdater.on("update-available", async info => {
    latestBuildVersion = info.version; broadcastBuildInfo();
    const choice = await dialog.showMessageBox({ type: "info", buttons: ["Download update", "Later"], defaultId: 0, cancelId: 1, title: "Flight EFB update available", message: "Version " + info.version + " is available. Download and install it now?" });
    if (choice.response === 0) autoUpdater.downloadUpdate().catch(error => dialog.showErrorBox("Update download failed", error.message));
  });
  autoUpdater.on("update-downloaded", async info => {
    latestBuildVersion = info.version;
    const choice = await dialog.showMessageBox({ type: "info", buttons: ["Restart and install", "Later"], defaultId: 0, cancelId: 1, title: "Flight EFB update ready", message: "Version " + info.version + " downloaded. Restart to install it now?" });
    if (choice.response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on("update-not-available", info => { latestBuildVersion = info.version; broadcastBuildInfo(); });
  autoUpdater.on("error", err => console.warn("Flight EFB updater:", err.message));
  autoUpdater.checkForUpdates().catch(() => {}); // reported by the "error" handler above
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.whenReady().then(() => {
    createWindow(Boolean(pendingOAuthUrl));
    setupAutoUpdates();
    scheduleSimConnectRetry(2500);
    // Optional: the app is complete without the tablet in the game.
    gameBridge.start().then(s => { if (s.error) console.warn("In-game tablet link:", s.error); }, e => console.warn("In-game tablet link:", e.message));
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on("will-quit", () => { setSimAutoConnect(false); simBridge.disconnect(); vpilotBridge.stop(); gameBridge.stop(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
