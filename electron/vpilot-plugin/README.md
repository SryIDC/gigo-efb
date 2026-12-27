# vPilot bridge plugin

Passes vPilot's messages to the desktop app, and sends the replies typed there.

## Install
1. In the desktop app, open **vPilot messages** and choose **Install plugin in vPilot**. If vPilot is not found, the app asks where `vPilot.exe` is.
2. Restart vPilot if it was open.

The app copies `FLIGHTDECK.vPilotBridge.dll` into vPilot's `Plugins` folder and writes the settings to `%AppData%\FLIGHTDECK\vpilot-bridge.ini`. There is nothing to copy or paste.

## What it passes on
Private messages, text radio, broadcasts, SELCAL alerts, and controllers coming online, going offline or changing frequency. While the app is closed, the last 200 are kept and delivered when it opens.

Replies are sent only when you press **Send** in the app. An empty "To" sends on the frequency your radio transmits on.

## If nothing arrives
- The status chip says **Waiting for vPilot**: restart vPilot. In vPilot, type `/dbgwin` to open its debug window and look for "Flight EFB bridge".
- **Repair** appears: another add-on left `RossCarlson.Vatsim.Vpilot.Plugins.dll` in the `Plugins` folder, which stops plugins from loading.
- Only one copy of the app can use port 38741.

## Build
`npm run plugin` builds it with the C# compiler that is part of Windows. Releases build it the same way, and `npm start` does so when the source has changed. `sdk-stub/` describes the part of vPilot's interface that is used, so vPilot itself is not needed and none of its files are included.

Everything stays on this PC: the plugin only talks to 127.0.0.1, and each request carries a token.
