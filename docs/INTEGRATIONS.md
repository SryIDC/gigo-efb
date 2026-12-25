# Integration notes

## Principle
The EFB should use documented interfaces and local services wherever possible. Each provider integration must be implemented and tested independently behind a small adapter.

## Planned adapter contracts
- **Flight plan provider:** route, waypoint list, aircraft/flight metadata, OFP import status.
- **Simulator bridge:** connection state, aircraft identity, position, altitude, heading, speed, phase of flight.
- **Charts provider:** chart search/selection and simulator-position synchronization; live Navigraph data depends on account access and provider support.
- **Weather provider:** METAR/TAF and forecast retrieval with source/time labels.
- **Ground handling:** GSX status/commands only through supported integration points.
- **Radio assistant:** vPilot audio/transcript intake with call-sign attribution, confidence display, and user confirmation before any action.

## Privacy & reliability
- Do not store access tokens in the UI or repository.
- Show source, timestamp, and stale-data status for every live feed.
- Radio transcription must be clearly labeled as assistive and imperfect; never transmit or execute ATC instructions automatically.
- Keep simulator connection and provider errors visible to the pilot.
