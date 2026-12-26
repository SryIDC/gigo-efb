const { app, BrowserWindow, shell, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { autoUpdater } = require("electron-updater");
const path = require("node:path");
const fs = require("node:fs");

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

const COMPANIONS = { chaseplane: "ChasePlane", vpilot: "vPilot" };
ipcMain.handle("flightdeck:app-path", (_event, key) => readAppPaths()[key] || "");
ipcMain.handle("flightdeck:app-choose", async (_event, key) => {
  if (!COMPANIONS[key]) return { error: "Unknown program." };
  const result = await dialog.showOpenDialog({ title: "Choose " + COMPANIONS[key], properties: ["openFile"], filters: [{ name: "Programs and shortcuts", extensions: ["exe", "lnk"] }] });
  if (result.canceled || !result.filePaths[0]) return { cancelled: true };
  fs.writeFileSync(appPathFile, JSON.stringify({ ...readAppPaths(), [key]: result.filePaths[0] }), "utf8");
  return { ok: true };
});
ipcMain.handle("flightdeck:app-launch", async (_event, key) => {
  const file = COMPANIONS[key] && readAppPaths()[key];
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
