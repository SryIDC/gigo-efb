# FLIGHTDECK vPilot plugin (initial integration package)

This is the vPilot-side C# plugin that forwards real vPilot IBroker events to FLIGHTDECK's local Electron receiver.

## Events currently relayed
- network connect/disconnect
- incoming private messages
- incoming text radio messages (frequency supplied by vPilot event)
- broadcast messages and SELCAL alerts
- controller added/removed/frequency changed notices

## Build
vPilot plugins run inside vPilot's .NET Framework host. Install Visual Studio Build Tools / .NET Framework 4.8 targeting pack.
Set environment variable VPILOT_PLUGIN_SDK to the path of the SDK assembly from your installed vPilot, e.g. RossCarlson.Vatsim.Vpilot.Plugins.dll.
From this directory run: dotnet build -c Release

Do not redistribute vPilot's SDK DLL. Build against your locally installed copy.

## Install
1. Start FLIGHTDECK desktop, open vPilot inbox and Start bridge. Copy the generated token.
2. Edit %AppData%\FLIGHTDECK\vpilot-bridge.ini and set token= to the copied token. Keep endpoint at http://127.0.0.1:38741/message.
3. Copy bin\Release\FLIGHTDECK.vPilotBridge.dll into vPilot's Plugins folder (create it if needed).
4. Restart vPilot, connect to VATSIM, then check FLIGHTDECK inbox and vPilot plugin debug messages.

## Limitations
This relay sends data only; it does not yet provide bidirectional send commands, full live COM1/COM2 ownship state, or a packaged one-click installer. Radio message event frequencies are provided by vPilot; controller frequency changes are relayed as status cards. Validate exact frequency unit against your vPilot SDK version before flight use.
