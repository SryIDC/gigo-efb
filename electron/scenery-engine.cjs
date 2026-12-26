# Gigo EFB — Simulator Scenery Engine

This module adds an original, local-first airport-data extraction and cache pipeline.
It does not bundle SOQA code, WASM, or proprietary simulator assets.

## Data strategy

1. **SimConnect facility API (native, preferred):** request airport facility lists and taxiway/runway/parking facility records from MSFS. This is the authoritative source for route graph nodes and edges when the SDK provides them.
2. **Scenery package inventory:** identify the user's Official and Community packages, record package metadata and airport ICAO candidates, and avoid copying protected assets.
3. **Airport scenery parser/export adapter:** a separate adapter can later ingest user-authorized SDK exports or permitted BGL-derived data into the normalized schema. Raw BGL parsing is not implemented in this first module.
4. **Cache & normalization:** store JSON per ICAO under Electron userData, version the schema, report source/coverage and never silently fabricate missing taxiways.
5. **Fallback:** existing OSM data remains explicitly labeled fallback, not simulator-extracted geometry.

## Normalized schema

- airport: ICAO, name, source, simulator version, extracted timestamp
- runways: identifiers, endpoints, heading, length, width, elevation
- taxiway nodes: stable ID, lat/lon, source facility ID, node type
- taxiway edges: from/to, name/designator, surface, source ID, geometry
- parking: stand name/type, lat/lon, heading
- scenery objects: category, transform, optional bounding geometry, source package
- coverage: which layers were present, warnings, completeness score

## Current implementation scope

The first deliverable is a safe engine foundation: package discovery, normalized airport data validation, local cache, import/export JSON, status reporting, and a SimConnect facility adapter interface. Actual MSFS facility enumeration depends on the native SimConnect SDK bindings and must be validated in a live simulator session. BGL parsing and extracting rendered markings are future adapter work; do not claim those are already extracted.

## Setup

Run the EFB on Windows with MSFS 2024 installed. The engine can inventory Community/Official packages when the simulator package roots are found. It stores generated cache files in Electron's app userData directory.

## Safety / licensing

Use the data for flight simulation only. Do not redistribute simulator scenery files, proprietary assets, or SOQA components. Verify extracted taxi routes against current charts and ATC instructions; this is not a real-world navigation product.
