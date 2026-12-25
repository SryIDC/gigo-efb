const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("flightdeckBuildInfo", {
  get: () => ipcRenderer.invoke("flightdeck:build-info"),
  onUpdate: callback => ipcRenderer.on("flightdeck:build-info-updated", (_event, info) => callback(info)),
  checkForUpdates: () => ipcRenderer.invoke("flightdeck:update-check"),
  downloadUpdate: () => ipcRenderer.invoke("flightdeck:update-download"),
  installUpdate: () => ipcRenderer.invoke("flightdeck:update-install"),
  getSimPath: () => ipcRenderer.invoke("flightdeck:sim-path-get"),
  setSimPath: () => ipcRenderer.invoke("flightdeck:sim-path-set"),
  launchSim: () => ipcRenderer.invoke("flightdeck:sim-launch"),
  onOAuthCallback: callback => ipcRenderer.on("flightdeck:oauth-callback", (_event, url) => callback(url)),
  simConnectStatus: () => ipcRenderer.invoke("flightdeck:simconnect-status"),
  simConnectConnect: () => ipcRenderer.invoke("flightdeck:simconnect-connect"),
  simConnectDisconnect: () => ipcRenderer.invoke("flightdeck:simconnect-disconnect"),
  onSimConnectStatus: callback => ipcRenderer.on("flightdeck:simconnect-status", (_event, status) => callback(status)),
  simlinkStatus: () => ipcRenderer.invoke("flightdeck:simlink-status"),
  simlinkLaunch: () => ipcRenderer.invoke("flightdeck:simlink-launch")
});
