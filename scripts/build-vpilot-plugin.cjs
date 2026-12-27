// Builds the vPilot plugin with the C# compiler that is part of Windows, so nothing has to be
// installed. The result goes into the desktop app, which copies it into vPilot when asked.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const NAME = "FLIGHTDECK.vPilotBridge.dll", SDK = "RossCarlson.Vatsim.Vpilot.Plugins.dll";
const root = path.join(__dirname, "..", "electron", "vpilot-plugin"), out = path.join(root, "bin", NAME);
const source = path.join(root, "FlightDeckPlugin.cs"), stub = path.join(root, "sdk-stub", "VpilotPluginApi.cs");
const required = process.argv.includes("--required");

function compiler() {
  const windows = process.env.WINDIR || "C:\\Windows";
  const found = ["Framework64", "Framework"].map(dir => path.join(windows, "Microsoft.NET", dir, "v4.0.30319", "csc.exe")).find(file => fs.existsSync(file));
  if (found) return found;
  return spawnSync("mcs", ["--version"]).status === 0 ? "mcs" : "";
}
const newest = Math.max(...[source, stub].map(file => fs.statSync(file).mtimeMs));
if (!required && fs.existsSync(out) && fs.statSync(out).mtimeMs > newest) process.exit(0);

const csc = compiler();
if (!csc) {
  const message = "No C# compiler found, so the vPilot plugin was not built.";
  if (required) throw new Error(message);
  console.warn(message + " The rest of the app works without it.");
  process.exit(0);
}
const work = fs.mkdtempSync(path.join(os.tmpdir(), "vpilot-plugin-"));
try {
  const options = ["-nologo", "-target:library", "-optimize+", "-langversion:5"];
  const run = args => execFileSync(csc, args, { stdio: "inherit" });
  run([...options, "-out:" + path.join(work, SDK), stub]);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  run([...options, "-out:" + out, "-reference:" + path.join(work, SDK), source]);
  console.log("vPilot plugin built: " + path.relative(process.cwd(), out));
} catch (error) {
  if (required) throw error;
  console.warn("The vPilot plugin could not be built: " + error.message);
} finally { fs.rmSync(work, { recursive: true, force: true }); }
