const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("flightdeckBuildInfo", {
  get: () => ipcRenderer.invoke("flightdeck:build-info"),
  onUpdate: callback => ipcRenderer.on("flightdeck:build-info-updated", (_event, info) => callback(info)),
  checkForUpdates: () => ipcRenderer.invoke("flightdeck:update-check"),
  downloadUpdate: () => ipcRenderer.invoke("flightdeck:update-download"),
  installUpdate: () => ipcRenderer.invoke("flightdeck:update-install"),
  simbrief: params => ipcRenderer.invoke("flightdeck:simbrief", params),
  weather: params => ipcRenderer.invoke("flightdeck:weather", params),
  vatsim: params => ipcRenderer.invoke("flightdeck:vatsim", params),
  launchSim: edition => ipcRenderer.invoke("flightdeck:sim-launch", edition),
  getAppPath: key => ipcRenderer.invoke("flightdeck:app-path", key),
  chooseApp: key => ipcRenderer.invoke("flightdeck:app-choose", key),
  launchApp: key => ipcRenderer.invoke("flightdeck:app-launch", key),
  openSite: key => ipcRenderer.invoke("flightdeck:open-site", key),
  onOAuthCallback: callback => ipcRenderer.on("flightdeck:oauth-callback", (_event, url) => callback(url))
});
