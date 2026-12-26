const fs = require("node:fs");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const required = ["index.html", "app.css", "js/app.js", "js/metar.js", "js/ofp.js", "lib/upstream.mjs", "vendor/maplibre-gl.js", "vendor/supabase.js", "radar.html", "electron/sim.cjs", "auth.html", "auth.js", "auth-config.js", "account-settings.html", "account-settings.js", "electron/main.cjs", "electron/preload.cjs"];
const missing = required.filter(file => !fs.existsSync(file));
if (missing.length) throw new Error("Missing required app files: " + missing.join(", "));

// Parse every script without running it, so a syntax error fails the build.
for (const file of ["electron/main.cjs", "electron/preload.cjs", "electron/sim.cjs"]) new vm.Script(fs.readFileSync(file, "utf8"), { filename: file });
for (const file of ["js/app.js", "js/metar.js", "js/ofp.js", "js/radar.js", "js/radar-data.js", "js/checklists.js", "lib/upstream.mjs", "lib/vatsim-auth.mjs", "worker.js", "auth.js", "account-settings.js", "auth-config.js"]) {
  execFileSync(process.execPath, ["--input-type=module", "--check"], { input: fs.readFileSync(file), stdio: ["pipe", "inherit", "inherit"] });
}
console.log("Project sanity checks passed.");
