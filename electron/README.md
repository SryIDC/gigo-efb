# FLIGHTDECK EFB Desktop

This repository now includes a lightweight Electron desktop wrapper so the EFB can run as a standalone Windows application.

## Build locally
Install Node.js 22 or later, then from the repository folder run:

```bash
npm install
npm start
npm run dist
```

Electron Builder produces:
- NSIS setup installer (installable app, desktop/start menu shortcuts)
- Portable Windows executable

Outputs are placed in `dist/`.

## Build through GitHub Actions
Push changes to `main` or manually start the **Build FLIGHTDECK Windows App** workflow from the Actions tab. When it finishes, open the workflow run and download the `FLIGHTDECK-EFB-Windows` artifact ZIP. Extract it to access the EXE files. Artifacts are temporary and retained for 14 days.

## Desktop security and capabilities
The desktop wrapper uses Electron's context isolation, sandbox, and disabled Node integration. Web links are handed to the system browser. It can start MSFS and programs you choose, reads your aircraft through SimConnect (read only), and receives vPilot messages on 127.0.0.1 with a token.

This is a simulator companion prototype, not a real-world aviation EFB.

## Automatic updates

Packaged Windows builds use `electron-updater` and check GitHub Releases at app startup. When an update is available, the app asks before downloading; once downloaded, it offers restart/install. The `Build and publish FLIGHTDECK auto-updates` workflow builds a Windows NSIS installer and publishes update metadata/assets to the repository Releases using the workflow's `GITHUB_TOKEN`. Repository pushes that touch app files trigger this workflow. The portable EXE is not the recommended auto-update distribution; install using the NSIS setup build. Verify the first release workflow succeeds and publishes the `latest.yml` plus installer before expecting installed clients to update.
