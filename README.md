# Flight EFB

A personal, modern Electronic Flight Bag-style workspace for Microsoft Flight Simulator 2024. The visual direction is inspired by professional aviation EFB workflows (including EFBX-like ergonomics), with an original interface and styling.

## Run
- **Windows desktop app:** `npm install && npm start`
- **Web (Cloudflare Worker):** `npx wrangler dev`
- **Tests:** `npm test`

Opening `index.html` straight from disk no longer works: browsers block JavaScript modules on `file://`.

## Features
- SimBrief import by Pilot ID or username: route, fuel, weights, times, navigation log and route plot
- METAR (VATSIM) and TAF (aviationweather.gov) for departure, arrival and alternate, with flight category
- Live VATSIM radar (MapLibre with OpenFreeMap tiles) with a flight detail panel
- Checklists matched to the flight's aircraft (condensed simulator versions, not manufacturer documents)
- Navigraph Charts and VATSIM Radar in their own windows; MSFS 2024, ChasePlane and vPilot launchers (desktop)
- Airport moving map: taxiways, holding points and stands read from the scenery installed in your simulator (OpenStreetMap without it), drawn to scale, with your aircraft and nearby traffic
- Taxi guidance: type, paste or load a clearance from vPilot; turns, holding points and runway crossings with distances, metres off the centreline, and spoken runway alerts
- Landing and takeoff monitor: touchdown rate, bounces, quality score and spoken results, plus go-around detection
- vPilot inbox: text radio, private messages, broadcasts and SELCAL (desktop, needs the [plugin](electron/vpilot-plugin/README.md))
- VATSIM events with reminders and optional Discord posts
- Pre-flight readiness, ATC scratchpad, logbook, GSX remote panel
- Desktop: MSFS SimConnect telemetry with your aircraft on the radar, and Navigraph Simlink launch/status
- VATSIM Connect sign-in

## Simulator link (desktop)
Start MSFS, open **Simulator link** and choose **Connect to MSFS**. The connection is read only and local. Simlink is Navigraph's own app; moving-map position in Navigraph Charts needs an eligible subscription.

## VATSIM sign-in setup
Traffic on the radar is public and needs no sign-in. To enable **Connect VATSIM ID**:
1. Register an OAuth client with [VATSIM Connect](https://vatsim.dev/services/connect/).
2. Set its redirect URL to `https://gigo-efb.iniyan-at2k7.workers.dev/api/vatsim/oauth/callback`.
3. Add the Worker secrets `VATSIM_CONNECT_CLIENT_ID` and `VATSIM_CONNECT_CLIENT_SECRET` (`npx wrangler secret put NAME`).

The session is a signed cookie, so no database is needed. Never ship the client secret in the desktop app.

Data: VATSIM data feed, OpenFreeMap / OpenStreetMap, [mwgg/Airports](https://github.com/mwgg/Airports), [OpenFlights](https://openflights.org/data) airlines, Planespotters.net photos.

## Layout
- `index.html`, `app.css`, `js/app.js`: the app
- `js/taxi.js`: moving map page. `js/taxi-route.js`: clearances and routing. `js/taxi-alerts.js`: callouts
- `js/sim-airport.js`, `electron/sim-facilities.cjs`: the simulator's airport layout. `js/geo.js`: WGS84 geometry
- `js/flight-monitor.js`: takeoff, landing and go-around detection
- `js/vpilot.js`, `electron/vpilot-bridge.cjs`: vPilot inbox, and the local receiver behind it
- `js/ui.js`: helpers shared by the pages. The map library and airport list load from here when first needed
- `lib/upstream.mjs`: SimBrief, weather, events and VATSIM requests, used by `worker.js`, `functions/` and Electron

Data is stored in `localStorage` on the current device. It is not encrypted or synced, apart from your account profile and SimBrief Pilot ID.

## Safety
This is a flight-simulation companion prototype only. It is not certified for real-world aviation or operational navigation. Demo route/weather values are illustrative and not live.

