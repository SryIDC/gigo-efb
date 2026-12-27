// Finds vPilot on this PC and copies the bridge plugin into it.
const fs = require("node:fs");
const path = require("node:path");

const PLUGIN = "FLIGHTDECK.vPilotBridge.dll";
// Some aircraft installers drop a copy of vPilot's own file in the Plugins folder. That stops plugins from loading.
const STRAY = ["RossCarlson.Vatsim.Vpilot.Plugins.dll", "RossCarlson.Vatsim.Vpilot.Plugins.xml"];
const same = (a, b) => { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; } };

function createVpilotInstaller({ source, chosen = () => "", env = process.env }) {
  function folder() {
    const picked = chosen();
    return [picked && path.dirname(picked), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "vPilot"), env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "vPilot"), env.ProgramFiles && path.join(env.ProgramFiles, "vPilot")]
      .filter(Boolean).find(dir => fs.existsSync(path.join(dir, "vPilot.exe"))) || "";
  }
  function status() {
    const dir = folder(), plugins = path.join(dir, "Plugins"), target = path.join(plugins, PLUGIN);
    const installed = !!dir && fs.existsSync(target);
    return { available: fs.existsSync(source), folder: dir, installed, current: installed && same(source, target), stray: dir ? STRAY.filter(name => fs.existsSync(path.join(plugins, name))) : [] };
  }
  function install({ moveStray = false } = {}) {
    const before = status();
    if (!before.available) return { ...before, error: "This copy of the app was built without the plugin. Use the installed Windows version, or run npm run plugin." };
    if (!before.folder) return { ...before, error: "vPilot was not found.", needsFolder: true };
    const plugins = path.join(before.folder, "Plugins");
    try {
      fs.mkdirSync(plugins, { recursive: true });
      if (moveStray) for (const name of before.stray) fs.renameSync(path.join(plugins, name), path.join(plugins, name + ".disabled"));
      // Read and write, because the source can be inside the app's own archive.
      if (!before.current) fs.writeFileSync(path.join(plugins, PLUGIN), fs.readFileSync(source));
    } catch (error) {
      const locked = ["EBUSY", "EPERM", "EACCES", "ETXTBSY"].includes(error.code);
      return { ...status(), error: locked ? "vPilot is using the file. Close vPilot and try again." : error.message };
    }
    return { ...status(), ok: true };
  }
  return { status, install };
}
module.exports = { createVpilotInstaller, PLUGIN };
