# FLIGHTDECK Tools update

Added `modules.html` as a local-first flight tools workspace.

Working UI features:
- Editable flight plan, route summary, flight JSON export, local history save/load
- SimBrief integration: user-triggered latest OFP fetch through Cloudflare Pages Function using username/alias or Pilot ID, JSON v2; summary, fuel/weight/time/weather panels, route/navlog display when data is present, JSON export, local import history, and dispatch link prefilled from flight-plan fields
- METAR basic group decoder (wind, visibility, cloud layers, temp/dew point, QNH)
- Generic runway trend estimator, clearly marked non-aircraft-specific and non-operational
- Generic/A320/B737 study checklist prompts, custom items, local save and export
- ATC transcript note logger, callsign/controller fields and heuristic keyword flagging (not automatic speech transcription)
- Pilot/aircraft/home airport profile stored locally
- Integration status page and provider links

Still needs separate integrations:
- MSFS 2024 telemetry: Windows SimConnect desktop bridge and simulator SDK
- Navigraph Charts/SimLink: provider-supported SDK/API, licensing and authorization
- SimBrief: the fetch endpoint is live when hosted on Cloudflare Pages; it uses the public latest-OFP fetch API only after a user clicks Import. SimBrief Dispatch itself opens on SimBrief so the user can log in and generate/confirm the plan. No SimBrief password or token is collected or stored.
- Live METAR/TAF: weather provider and API key/configuration
- GSX telemetry/control: documented supported local interface
- vPilot audio transcription: user-authorized local audio capture and speech-to-text engine
- Aircraft-specific performance: trusted aircraft datasets and validated calculations

All data persists in browser localStorage on the current device. Cloud sync requires database tables, Row Level Security, and backend auth. These tools are for MSFS simulation only, not real-world flight operations, navigation, dispatch, or aircraft performance decisions.
