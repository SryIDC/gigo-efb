// Builds the add-on for MSFS 2024's tablet into ingame/package. The app copies that folder into the
// simulator's Community folder. No SDK is needed: the framework it uses is already in the game.
const fs = require("node:fs");
const path = require("node:path");
const required = process.argv.includes("--required");
const { layoutFor, walk, APP_DIR } = require("../electron/game-install.cjs");

const root = path.join(__dirname, ".."), from = path.join(root, "ingame"), out = path.join(from, "package"), app = path.join(out, APP_DIR);
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
async function build() {
  const esbuild = require("esbuild");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(app, "assets"), { recursive: true });
  // The helpers that esbuild writes first need this one, before the other additions in polyfill.js run.
  const banner = { js: "if(!Object.getOwnPropertyDescriptors)Object.getOwnPropertyDescriptors=function(o){var d={};Object.getOwnPropertyNames(o).concat(Object.getOwnPropertySymbols(o)).forEach(function(k){d[k]=Object.getOwnPropertyDescriptor(o,k);});return d;};" };
  await esbuild.build({ banner, entryPoints: [path.join(from, "src", "main.js")], outfile: path.join(app, "FlightEFB.js"), bundle: true, format: "iife", target: "es2015", charset: "utf8", legalComments: "none", define: { __VERSION__: JSON.stringify(version) }, logLevel: "warning" });
  fs.copyFileSync(path.join(from, "src", "style.css"), path.join(app, "FlightEFB.css"));
  for (const f of fs.readdirSync(path.join(from, "assets"))) fs.copyFileSync(path.join(from, "assets", f), path.join(app, "assets", f));
  for (const weight of [400, 600, 700]) fs.copyFileSync(path.join(root, "node_modules/@fontsource/inter/files", `inter-latin-${weight}-normal.woff2`), path.join(app, "assets", `inter-${weight}.woff2`));
  // The desktop app replaces this with the port and key of this PC.
  fs.writeFileSync(path.join(app, "link.js"), "window.FLIGHT_EFB_LINK = { port: 38742, token: \"\" };\n");
  fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ dependencies: [], content_type: "MISC", title: "Flight EFB tablet", manufacturer: "", creator: "SryIDC", package_version: version, minimum_game_version: "1.0.0", release_notes: { neutral: { LastUpdate: "", OlderHistory: "" } } }, null, 2));
  const files = walk(out).map(file => ({ path: file, size: fs.statSync(path.join(out, file)).size }));
  fs.writeFileSync(path.join(out, "layout.json"), layoutFor(files));
  console.log(`In-game version ${version}: ${files.length} files, ${Math.round(files.reduce((n, f) => n + f.size, 0) / 1024)} KB`);
}
build().catch(error => {
  if (required) { console.error(error.message); process.exit(1); }
  console.warn(`The in-game version was not built: ${error.message.split("\n")[0]}\nRun npm install to add it. The rest of the app works without it.`);
});
