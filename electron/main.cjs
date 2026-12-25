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
  if (!/^FlightSimulator(2024)?\.exe$/i.test(path.basename(selected))) return { error: "Select FlightSimulator2024.exe." };
  fs.writeFileSync(simPathFile, JSON.stringify({ path: selected }), "utf8");
  return { path: selected };
});
ipcMain.handle("flightdeck:sim-launch", () => {
  const exe = readSimPath();
  if (!exe) return { error: "Connect the MSFS 2024 executable on the Launchpad first." };
  return new Promise(resolve => {
    try {
      const child = spawn(exe, [], { detached: true, stdio: "ignore" });
      child.once("error", error => resolve({ error: error.message }));
      child.once("spawn", () => { child.unref(); resolve({ ok: true }); });
    } catch (error) { resolve({ error: error.message }); }
  });
});
// The desktop app has no /api server, so these requests run in the main process.
const upstream = () => import("../lib/upstream.mjs");
ipcMain.handle("flightdeck:simbrief", async (_event, params) => (await upstream()).simbrief(params || {}));
ipcMain.handle("flightdeck:weather", async (_event, params) => (await upstream()).weather(params || {}));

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
  // Only local app pages may load in the window, which holds the preload bridge.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith("file://")) return;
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
