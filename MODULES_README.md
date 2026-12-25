# FLIGHTDECK Tools update

Added `modules.html` as a local-first flight tools workspace.

Working UI features:
- Editable flight plan, route summary, flight JSON export, local history save/load
- SimBrief OFP text/file import with heuristic field extraction (not live API)
- METAR basic group decoder (wind, visibility, cloud layers, temp/dew point, QNH)
- Generic runway trend estimator, clearly marked non-aircraft-specific and non-operational
- Generic/A320/B737 study checklist prompts, custom items, local save and export
- ATC transcript note logger, callsign/controller fields and heuristic keyword flagging (not automatic speech transcription)
- Pilot/aircraft/home airport profile stored locally
- Integration status page and provider links

Still needs separate integrations:
- MSFS 2024 telemetry: Windows SimConnect desktop bridge and simulator SDK
- Navigraph Charts/SimLink: provider-supported SDK/API, licensing and authorization
- SimBrief live account import: API endpoint/user ID and consent; current import is local OFP text/file
- Live METAR/TAF: weather provider and API key/configuration
- GSX telemetry/control: documented supported local interface
- vPilot audio transcription: user-authorized local audio capture and speech-to-text engine
- Aircraft-specific performance: trusted aircraft datasets and validated calculations

All data persists in browser localStorage on the current device. Cloud sync requires database tables, Row Level Security, and backend auth. These tools are for MSFS simulation only, not real-world flight operations, navigation, dispatch, or aircraft performance decisions.
