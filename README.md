# Flight EFB

A personal, modern Electronic Flight Bag-style workspace for Microsoft Flight Simulator 2024. It looks and works like a cockpit tablet: a home screen with apps, a home button, a status bar, notifications and a control centre. All artwork is original. A second version runs on the tablet inside the MSFS 2024 cockpit and shares its data with the desktop app.

## Run
- **Windows desktop app:** `npm install && npm start`
- **Web (Cloudflare Worker):** `npx wrangler dev`
- **Tests:** `npm test`
- **Refresh the runway data** (OurAirports, public domain): `node scripts/build-runways.mjs`
- **vPilot plugin on its own:** `npm run plugin` (`npm start` and `npm run dist` build it too)
- **In-game version on its own:** `npm run ingame` writes the Community folder package to `ingame/package/` (`npm start` and `npm run dist` build it too)

Opening `index.html` straight from disk no longer works: browsers block JavaScript modules on `file://`.

## Using the tablet
- **Home button:** once for the home screen, twice for recent apps. In small windows, or with the frame off, it is the bar at the bottom.
- **Gestures:** swipe up from the bottom edge for the home screen, or swipe up and hold for recent apps. Swipe down from the top edge for notifications or the control centre.
- **Two apps at once:** the three dots at the top of an app open a second app beside it. Drag the divider to resize, or to the edge to close one.
- **Search:** the button above the dock finds apps, and weather or the airport map for any airport.
- **Status bar:** simulator link, notifications, control centre (internet, simulator, vPilot, voices, brightness, volume, night filter, full screen, lock) and Settings.
- **Settings → Appearance:** accent colour, wallpaper (follows the time of day), tablet frame, which clock comes first.

## Features
- SimBrief import by Pilot ID or username: route, fuel, weights, times, navigation log and route plot
- Performance: imports the SimBrief plan and works out takeoff and landing for any analysed runway: speeds, flaps, thrust, stopping and landing margins, mass limits and density altitude (needs a plan made with Runway Analysis). Live VATSIM METARs can replace the plan's weather
- ATC Ahead: the VATSIM controllers along your route in order, from who is online now and who has booked for the time you get there, with ATIS and how busy the arrival is
- Descent: top of descent for the path you choose, live height against it, and a reminder 10 NM before
- Diversion: nearest airports with enough paved runway, their weather and the wind on the best runway
- Sun & Light: day, twilight and night along the flight, sunrise and sunset, and which runways point at a low sun
- Debrief: records every flight by itself (block and air time, track, fuel), checks the approach at 1,000 and 500 ft, exports to Google Earth and CSV, and fills in the logbook
- Calculator: wind triangle, Mach and true airspeed, holding entry, cold temperature, density altitude, time and fuel, units
- Fuel & Load: in flight, fuel against the plan and what will be left at the destination
- METAR (VATSIM) and TAF (aviationweather.gov) for departure, arrival and alternate, with flight category
- Live VATSIM radar (MapLibre with OpenFreeMap tiles) with a flight detail panel
- Checklists matched to the flight's aircraft (condensed simulator versions, not manufacturer documents)
- Navigraph Charts and VATSIM Radar in their own windows; MSFS 2024, ChasePlane and vPilot launchers (desktop)
- Airport moving map: taxiways, holding points and stands read from the scenery installed in your simulator (OpenStreetMap without it), drawn to scale, with your aircraft and nearby traffic
- Taxi guidance: type, paste or load a clearance from vPilot; turns, holding points and runway crossings with distances, metres off the centreline, spoken runway alerts, a neon route line and metres to go at the stand
- Controller zones: name and frequency, on screen or spoken, when you enter the airspace of an online VATSIM controller (off until switched on in Settings)
- Landing and takeoff monitor: touchdown rate, bounces, quality score and spoken results, plus go-around detection
- Messages: vPilot text radio, private messages, broadcasts and SELCAL, with replies (desktop; the app installs its [plugin](electron/vpilot-plugin/README.md) into vPilot)
- VATSIM events with reminders and optional Discord posts
- Pre-flight readiness, ATC scratchpad, logbook, GSX remote panel
- Desktop: MSFS SimConnect telemetry with your aircraft on the radar, and Navigraph Simlink launch/status
- VATSIM Connect sign-in

## Simulator link (desktop)
Start MSFS, open **Sim Link** and choose **Connect to MSFS**. The connection is read only and local. Simlink is Navigraph's own app; moving-map position in Navigraph Charts needs an eligible subscription.

## In-game tablet (MSFS 2024)
1. In the desktop app, open **Sim Link** and choose **Install in MSFS 2024**. It finds the Community folder from the simulator's own settings, or asks for it.
2. Restart MSFS, open the tablet in the cockpit and choose **Flight EFB**.

| Works in the game alone | Needs the desktop app running |
| --- | --- |
| Flight instruments, route map with terrain and weather radar, traffic, fuel and load, landings, the game's own weather | Taxi layouts and guidance, SimBrief flight, vPilot messages, real-world weather, events, checklists shared both ways |

The in-game tablet is optional: the desktop app and the website are complete without it.

The two talk over a local link (`ws://127.0.0.1:38742`) that only this PC can reach. The installer gives the in-game app a private key for it, and web pages are refused. The game sends the aircraft's position and attitude 10 times a second, so the desktop app also works when SimConnect is not connected. **Remove from MSFS** deletes only this package.

## VATSIM sign-in setup
Traffic on the radar is public and needs no sign-in. To enable **Connect VATSIM ID**:
1. Register an OAuth client with [VATSIM Connect](https://vatsim.dev/services/connect/).
2. Set its redirect URL to `https://gigo-efb.iniyan-at2k7.workers.dev/api/vatsim/oauth/callback`.
3. Add the Worker secrets `VATSIM_CONNECT_CLIENT_ID` and `VATSIM_CONNECT_CLIENT_SECRET` (`npx wrangler secret put NAME`).

The session is a signed cookie, so no database is needed. Never ship the client secret in the desktop app.

Data: VATSIM data feed, OpenFreeMap / OpenStreetMap, [mwgg/Airports](https://github.com/mwgg/Airports), [OpenFlights](https://openflights.org/data) airlines, Planespotters.net photos. Controller boundaries: [VAT-Spy Data Project](https://github.com/vatsimnetwork/vatspy-data-project) and [SimAware TRACON Project](https://github.com/vatsimnetwork/simaware-tracon-project), CC BY-SA 4.0. Typeface: Inter, SIL Open Font License.

## Layout
- `index.html`, `app.css`, `js/app.js`: the apps and their contents. Each `section.page` is one app
- `js/tablet.js`, `tablet.css`: the tablet around them. `js/apps.js`: app names and icons. `js/wallpaper.js`: the sky
- `js/taxi.js`: moving map page. `js/taxi-route.js`: clearances and routing. `js/taxi-alerts.js`: callouts
- `js/sim-airport.js`, `electron/sim-facilities.cjs`: the simulator's airport layout. `js/geo.js`: WGS84 geometry
- `js/flight-monitor.js`: takeoff, landing and go-around detection
- `js/vpilot.js`, `electron/vpilot-bridge.cjs`: vPilot messages, and the local link behind them. `electron/vpilot-install.cjs`, `electron/vpilot-plugin/`: the plugin and its installer
- `js/atc-zones.js`, `js/atc-callouts.js`: which controller you are with, and the callouts
- `js/live.js`: one fast aircraft feed for every page. `js/instruments.js`, `js/cockpit.js`: flight and navigation displays, fuel and load. `js/touchdown.js`: where and how the wheels met the runway
- `js/search.js`: home screen search. `js/game-link.js`: what the desktop app shares with the in-game version
- `ingame/src/`: the in-game version, written for the game's older browser and built by `scripts/build-ingame.cjs`. `electron/game-bridge.cjs`, `electron/game-install.cjs`: the link to it and its installer
- `js/ui.js`: helpers shared by the pages. The map library and airport list load from here when first needed
- `lib/upstream.mjs`: SimBrief, weather, events and VATSIM requests, used by `worker.js`, `functions/` and Electron

Data is stored in `localStorage` on the current device. It is not encrypted or synced, apart from your account profile and SimBrief Pilot ID.

## Safety
This is a flight-simulation companion prototype only. It is not certified for real-world aviation or operational navigation. Demo route/weather values are illustrative and not live.

