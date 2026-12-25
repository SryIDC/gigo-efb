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
