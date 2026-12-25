const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("flightdeckBuildInfo", {
  get: () => ipcRenderer.invoke("flightdeck:build-info"),
  onUpdate: callback => ipcRenderer.on("flightdeck:build-info-updated", (_event, info) => callback(info)),
  checkForUpdates: () => ipcRenderer.invoke("flightdeck:update-check"),
  downloadUpdate: () => ipcRenderer.invoke("flightdeck:update-download"),
  installUpdate: () => ipcRenderer.invoke("flightdeck:update-install"),\n  getSimPath: () => ipcRenderer.invoke("flightdeck:sim-path-get"),\n  setSimPath: () => ipcRenderer.invoke("flightdeck:sim-path-set"),\n  launchSim: () => ipcRenderer.invoke("flightdeck:sim-launch")
});
