const { app, BrowserWindow, shell, dialog, ipcMain } = require("electron");
const { autoUpdater } = require("electron-updater");
const path = require("node:path");
let latestBuildVersion = null;
function broadcastBuildInfo() { for (const win of BrowserWindow.getAllWindows()) win.webContents.send("flightdeck:build-info-updated", { version: app.getVersion(), latest: latestBuildVersion }); }
ipcMain.handle("flightdeck:build-info", () => ({ version: app.getVersion(), latest: latestBuildVersion }));
ipcMain.handle("flightdeck:update-check", async () => {
  if (!app.isPackaged) return { message: "Auto-updates are available in the installed packaged app." };
  try { const result = await autoUpdater.checkForUpdates(); return { message: result ? "Update check complete" : "Checking for updates…" }; }
  catch (error) { return { message: "Update check failed: " + error.message }; }
});
ipcMain.handle("flightdeck:update-download", () => app.isPackaged ? autoUpdater.downloadUpdate() : { message: "Not packaged" });
ipcMain.handle("flightdeck:update-install", () => { if (app.isPackaged) autoUpdater.quitAndInstall(); });

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: "#0d1117",
    title: "FLIGHTDECK EFB",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.cjs")
    }
  });

  win.loadFile(path.join(__dirname, "..", "index.html"));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });
}

function setupAutoUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = false;
  autoUpdater.on("update-available", async info => {
    latestBuildVersion = info.version;
    broadcastBuildInfo();
    const choice = await dialog.showMessageBox({ type: "info", buttons: ["Download update", "Later"], defaultId: 0, cancelId: 1, title: "FLIGHTDECK EFB update available", message: "Version " + info.version + " is available. Download and install it now?" });
    if (choice.response === 0) autoUpdater.downloadUpdate();
  });
  autoUpdater.on("update-downloaded", async info => {
    latestBuildVersion = info.version;
    const choice = await dialog.showMessageBox({ type: "info", buttons: ["Restart and install", "Later"], defaultId: 0, cancelId: 1, title: "FLIGHTDECK EFB update ready", message: "Version " + info.version + " downloaded. Restart to install?" });
    if (choice.response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on("update-not-available", info => { latestBuildVersion = info.version; broadcastBuildInfo(); });
  autoUpdater.on("error", err => console.warn("FLIGHTDECK updater:", err.message));
  autoUpdater.checkForUpdates();
}

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdates();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
