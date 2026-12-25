# FLIGHTDECK EFB

A personal, modern Electronic Flight Bag-style workspace for Microsoft Flight Simulator 2024. The visual direction is inspired by professional aviation EFB workflows (including EFBX-like ergonomics), with an original interface and styling.

## Run locally
Open `index.html` in a modern browser. No build tooling is required for this foundation prototype.

## Current foundation
- Responsive dark cockpit-inspired dashboard
- Sample VABB → VOMM flight overview
- Route-map placeholder
- Demo destination weather card
- Interactive pre-flight checklist
- Module navigation and integration status placeholders
- UTC clock and toast feedback

## Planned modules
- SimBrief OFP import and flight-plan parsing
- Navigraph Charts / SimLink chart and simulator position integration
- MSFS 2024 local bridge for aircraft, position, and simulator state
- GSX workflow/status integration where supported
- Aircraft-specific checklists and phase-aware flows
- Performance calculations with aircraft-specific data and validation
- Weather briefing and METAR/TAF decoding
- VATSIM/vPilot connection and radio transcript workflow, subject to supported access and audio/privacy controls

## Architecture direction
Keep the browser UI separate from a local desktop bridge. Never put API secrets in frontend JavaScript or commit credentials. Use provider-supported APIs/SDKs and document each integration's permissions and limits.

## Safety
This is a flight-simulation companion prototype only. It is not certified for real-world aviation or operational navigation. Demo route/weather values are illustrative and not live.

## Roadmap
1. Dashboard foundation (current)
2. Flight setup + SimBrief import
3. Local MSFS data bridge
4. Charts workspace + SimLink
5. Weather, performance, aircraft checklists
6. GSX and VATSIM/vPilot workflows
7. Desktop packaging, tests, and release pipeline

## Local settings and performance
The UI includes a Settings page with accent theme, compact layout, reduced motion, UTC/local clock preference, local checklist autosave, JSON export/import, and reset controls.

Preferences and checklist state use browser `localStorage` on the current device/profile. They are not encrypted, synced to GitHub, or shared across browsers. Do not store API keys, passwords, or sensitive tokens there.

The foundation intentionally uses vanilla HTML/CSS/JS, no frontend framework, no remote assets, and no polling except a low-frequency 30-second clock refresh. Future live feeds should be event-driven, throttled, and isolated from UI rendering to keep CPU/memory use low.

## UI refresh (0.2)
- Reworked into a centered, max-width responsive workspace with consistent spacing, typography, cards, and clearer information hierarchy.
- Added a Sim Launchpad panel and dedicated launchpad view for MSFS 2024, vPilot/VATSIM, SimBrief, Navigraph Charts, GSX, and Fenix.
- Browser links open supported web services. Direct launching of installed Windows applications requires a trusted desktop companion/launcher bridge; a normal browser cannot safely execute local EXE files.
- Improved compact/mobile navigation, checklist progress visualization, accessible focus states, and lightweight styling without external libraries.
