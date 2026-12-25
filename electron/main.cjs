const { app, BrowserWindow, shell, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { autoUpdater } = require("electron-updater");
const path = require("node:path");
const fs = require("node:fs");

const OAUTH_PROTOCOL = "flightdeck";
let mainWindow = null;
let pendingOAuthUrl = null;
let latestBuildVersion = null;
const simPathFile = path.join(app.getPath("userData"), "msfs-path.json");

function readSimPath() {
  try { return JSON.parse(fs.readFileSync(simPathFile, "utf8")).path || ""; }
  catch { return ""; }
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
    mainWindow.webContents.once("did-finish-load", () => {
      if (pendingOAuthUrl) mainWindow.webContents.send("flightdeck:oauth-callback", pendingOAuthUrl);
    });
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

ipcMain.handle("flightdeck:sim-path-get", () => readSimPath());
ipcMain.handle("flightdeck:sim-path-set", async () => {
  const result = await dialog.showOpenDialog({ title: "Locate Microsoft Flight Simulator 2024", properties: ["openFile"], filters: [{ name: "Applications", extensions: ["exe"] }] });
  if (result.canceled || !result.filePaths[0]) return { cancelled: true };
  const selected = result.filePaths[0];
  if (!/FlightSimulator\.exe$/i.test(path.basename(selected))) return { error: "Select the MSFS 2024 FlightSimulator.exe file." };
  fs.writeFileSync(simPathFile, JSON.stringify({ path: selected }), "utf8");
  return { path: selected };
});
ipcMain.handle("flightdeck:sim-launch", () => {
  const exe = readSimPath();
  if (!exe) return { error: "Connect the MSFS 2024 executable path in Settings first." };
  try { spawn(exe, [], { detached: true, stdio: "ignore" }).unref(); return { ok: true }; }
  catch (error) { return { error: error.message }; }
});
function broadcastBuildInfo() {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send("flightdeck:build-info-updated", { version: app.getVersion(), latest: latestBuildVersion });
}
ipcMain.handle("flightdeck:build-info", () => ({ version: app.getVersion(), latest: latestBuildVersion }));
ipcMain.handle("flightdeck:update-check", async () => {
  if (!app.isPackaged) return { message: "Auto-updates are available in the installed packaged app." };
  try { const result = await autoUpdater.checkForUpdates(); return { message: result ? "Update check complete" : "Checking for updates…" }; }
  catch (error) { return { message: "Update check failed: " + error.message }; }
});
ipcMain.handle("flightdeck:update-download", () => app.isPackaged ? autoUpdater.downloadUpdate() : { message: "Not packaged" });
ipcMain.handle("flightdeck:update-install", () => { if (app.isPackaged) autoUpdater.quitAndInstall(); });


// MSFS SimConnect telemetry bridge (MSFS 2020/2024 compatible protocol).
let simConnectHandle = null;
let simConnectStatus = { connected: false, state: "disconnected", message: "MSFS not connected", data: null };
let simConnectOpen = null;
function publishSimConnectStatus() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("flightdeck:simconnect-status", simConnectStatus);
  }
}
function disconnectSimConnect(message = "Disconnected") {
  try { simConnectHandle?.close?.(); } catch {}
  simConnectHandle = null;
  simConnectOpen = null;
  simConnectStatus = { connected: false, state: "disconnected", message, data: simConnectStatus.data };
  publishSimConnectStatus();
}
ipcMain.handle("flightdeck:simconnect-status", () => simConnectStatus);
ipcMain.handle("flightdeck:simconnect-connect", async () => {
  if (simConnectHandle && simConnectStatus.connected) return simConnectStatus;
  simConnectStatus = { connected: false, state: "connecting", message: "Connecting to Microsoft Flight Simulator…", data: simConnectStatus.data };
  publishSimConnectStatus();
  try {
    const { open, Protocol, SimConnectDataType, SimConnectConstants, SimConnectPeriod } = await import("node-simconnect");
    const proto = Protocol.SunRise ?? Protocol.KittyHawk ?? Protocol.FSX_SP2;
    const session = await open("FLIGHTDECK EFB", proto);
    simConnectOpen = session;
    simConnectHandle = session.handle;
    const h = session.handle;
    const def = 6100, req = 6101;
    const fields = [
      ["PLANE LATITUDE", "degrees", SimConnectDataType.FLOAT64],
      ["PLANE LONGITUDE", "degrees", SimConnectDataType.FLOAT64],
      ["PLANE ALTITUDE", "feet", SimConnectDataType.FLOAT64],
      ["PLANE HEADING DEGREES TRUE", "degrees", SimConnectDataType.FLOAT64],
      ["GROUND VELOCITY", "knots", SimConnectDataType.FLOAT64],
      ["AIRSPEED INDICATED", "knots", SimConnectDataType.FLOAT64],
      ["VERTICAL SPEED", "feet per minute", SimConnectDataType.FLOAT64],
      ["SIM ON GROUND", "bool", SimConnectDataType.INT32],
      ["ATC ID", "", SimConnectDataType.STRING32]
    ];
    fields.forEach(([name, units, type], i) => h.addToDataDefinition(def, name, units, type, 0, i));
    h.requestDataOnSimObject(req, def, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);
    h.on("simObjectData", packet => {
      if (packet.requestID !== req) return;
      try {
        const b = packet.data;
        const data = {
          latitude: b.readFloat64(), longitude: b.readFloat64(), altitudeFt: b.readFloat64(),
          headingTrue: b.readFloat64(), groundSpeedKt: b.readFloat64(), indicatedAirspeedKt: b.readFloat64(),
          verticalSpeedFpm: b.readFloat64(), onGround: !!b.readInt32(), callsign: b.readString(32).replace(/\\0/g, "").trim(),
          updatedAt: new Date().toISOString()
        };
        simConnectStatus = { connected: true, state: "connected", message: "Connected to MSFS SimConnect", data };
        publishSimConnectStatus();
      } catch (e) { console.error("SimConnect telemetry parse error", e); }
    });
    h.on("quit", () => disconnectSimConnect("MSFS closed the SimConnect session"));
    h.on("close", () => disconnectSimConnect("SimConnect connection closed"));
    h.on("exception", e => { simConnectStatus.message = "SimConnect exception: " + (e?.message || "unknown"); publishSimConnectStatus(); });
    simConnectStatus = { connected: true, state: "connected", message: "SimConnect session opened; waiting for telemetry", data: simConnectStatus.data };
    publishSimConnectStatus();
    return simConnectStatus;
  } catch (error) {
    simConnectStatus = { connected: false, state: "error", message: error.message || "Unable to connect. Start MSFS 2024 and try again.", data: simConnectStatus.data };
    publishSimConnectStatus();
    return simConnectStatus;
  }
});
ipcMain.handle("flightdeck:simconnect-disconnect", () => { disconnectSimConnect("Disconnected by user"); return simConnectStatus; });

// Navigraph Simlink is an independently installed subscription app. FLIGHTDECK can
// start it and report whether its Windows process is running; Charts owns its live map.
const simlinkCandidates = [
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Navigraph", "Simlink", "Simlink.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Programs", "Navigraph Simlink", "Simlink.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Navigraph", "Simlink", "Simlink.exe")
];
ipcMain.handle("flightdeck:simlink-status", async () => {
  try {
    const { stdout } = await new Promise((resolve, reject) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-Command", "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'Simlink' } | Select-Object -ExpandProperty ProcessName"], { windowsHide: true });
      let stdout = ""; child.stdout.on("data", d => stdout += d); child.on("error", reject); child.on("close", code => resolve({ stdout, code }));
    });
    return { running: !!stdout.trim(), process: stdout.trim(), executable: simlinkCandidates.find(fs.existsSync) || null };
  } catch { return { running: false, process: "", executable: simlinkCandidates.find(fs.existsSync) || null }; }
});
ipcMain.handle("flightdeck:simlink-launch", async () => {
  const exe = simlinkCandidates.find(fs.existsSync);
  if (!exe) return { ok: false, error: "Navigraph Simlink was not found. Install it from Navigraph and sign in with your Unlimited subscription." };
  try { spawn(exe, [], { detached: true, stdio: "ignore" }).unref(); return { ok: true, executable: exe }; }
  catch (error) { return { ok: false, error: error.message }; }
});

function createWindow(openAuth = false) {
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 900, minHeight: 620,
    backgroundColor: "#0d1117", title: "FLIGHTDECK EFB", autoHideMenuBar: true,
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
    const choice = await dialog.showMessageBox({ type: "info", buttons: ["Download update", "Later"], defaultId: 0, cancelId: 1, title: "FLIGHTDECK EFB update available", message: "Version " + info.version + " is available. Download and install it now?" });
    if (choice.response === 0) autoUpdater.downloadUpdate();
  });
  autoUpdater.on("update-downloaded", async info => {
    latestBuildVersion = info.version;
    const choice = await dialog.showMessageBox({ type: "info", buttons: ["Restart and install", "Later"], defaultId: 0, cancelId: 1, title: "FLIGHTDECK EFB update ready", message: "Version " + info.version + " downloaded. Restart to install it now?" });
    if (choice.response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on("update-not-available", info => { latestBuildVersion = info.version; broadcastBuildInfo(); });
  autoUpdater.on("error", err => console.warn("FLIGHTDECK updater:", err.message));
  autoUpdater.checkForUpdates();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.whenReady().then(() => {
    createWindow(Boolean(pendingOAuthUrl));
    setupAutoUpdates();
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
