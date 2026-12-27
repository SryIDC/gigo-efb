// Puts the in-game version into MSFS 2024's Community folder. It is a normal add-on: a folder of
// files with a list of them (layout.json). Nothing of the simulator itself is changed.
const fs = require("node:fs");
const path = require("node:path");

const PACKAGE = "flight-efb-tablet";
const APP_DIR = "html_ui/efb_ui/efb_apps/FlightEFB";
const LINK = `${APP_DIR}/link.js`; // written here, because it holds this PC's port and token

/** Every file under a folder, as paths with forward slashes. Works inside the app's own archive too. */
function walk(dir, under = "") {
  return fs.readdirSync(path.join(dir, under), { withFileTypes: true }).flatMap(e => {
    const name = under ? `${under}/${e.name}` : e.name;
    return e.isDirectory() ? walk(dir, name) : [name];
  }).sort();
}
/** Windows file time: 100-nanosecond steps since 1601. */
const fileTime = ms => Number((BigInt(Math.round(ms)) + 11644473600000n) * 10000n);
const linkFile = ({ port, token }) => `window.FLIGHT_EFB_LINK = ${JSON.stringify({ port, token })};\n`;
function layoutFor(files, now = Date.now()) {
  return JSON.stringify({ content: files.filter(f => !/^(layout|manifest)\.json$/.test(f.path)).map(f => ({ path: f.path, size: f.size, date: fileTime(now) })) }, null, 2);
}

function createGameInstaller({ source, link, chosen = () => "", env = process.env }) {
  function communities() {
    const homes = [
      env.APPDATA && [path.join(env.APPDATA, "Microsoft Flight Simulator 2024"), "Steam"],
      env.LOCALAPPDATA && [path.join(env.LOCALAPPDATA, "Packages", "Microsoft.Limitless_8wekyb3d8bbwe", "LocalCache"), "Microsoft Store"]
    ].filter(Boolean);
    const found = [];
    for (const [home, edition] of homes) {
      let packages = path.join(home, "Packages");
      // The simulator's own settings file says where its packages are, which can be another drive.
      try { packages = /^\s*InstalledPackagesPath\s+"([^"]+)"/m.exec(fs.readFileSync(path.join(home, "UserCfg.opt"), "utf8"))?.[1] || packages; } catch { /* that edition is not installed */ }
      const folder = path.join(packages, "Community");
      if (fs.existsSync(folder)) found.push({ folder, edition });
    }
    const picked = chosen();
    if (picked && fs.existsSync(picked)) found.unshift({ folder: picked, edition: "chosen folder" });
    return found.filter((f, i) => found.findIndex(g => g.folder.toLowerCase() === f.folder.toLowerCase()) === i);
  }
  const files = () => { try { return walk(source); } catch { return []; } };
  const same = (a, b) => { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; } };
  function current(target) {
    let saved = "";
    try { saved = fs.readFileSync(path.join(target, LINK), "utf8"); } catch { return false; }
    return saved === linkFile(link()) && files().every(f => f === "layout.json" || f === LINK || same(path.join(source, f), path.join(target, f)));
  }
  function status() {
    const targets = communities().map(c => { const target = path.join(c.folder, PACKAGE), installed = fs.existsSync(path.join(target, "manifest.json")); return { ...c, installed, current: installed && current(target) }; });
    return { available: files().includes("manifest.json"), targets, installed: targets.some(t => t.installed), current: targets.length > 0 && targets.every(t => t.current) };
  }
  function install() {
    const before = status();
    if (!before.available) return { ...before, error: "This copy of the app was built without the in-game version. Use the installed Windows version, or run npm run ingame." };
    if (!before.targets.length) return { ...before, error: "The MSFS 2024 Community folder was not found.", needsFolder: true };
    try {
      for (const { folder, current: done } of before.targets) {
        if (done) continue;
        const target = path.join(folder, PACKAGE), list = files().filter(f => f !== "layout.json");
        // Only this add-on's own folder is replaced, so files of an older version do not stay behind.
        fs.rmSync(target, { recursive: true, force: true });
        const written = [];
        const put = (file, data) => { const to = path.join(target, file); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, data); written.push({ path: file, size: Buffer.byteLength(data) }); };
        for (const f of list) if (f !== LINK) put(f, fs.readFileSync(path.join(source, f)));
        put(LINK, linkFile(link()));
        fs.writeFileSync(path.join(target, "layout.json"), layoutFor(written));
      }
    } catch (error) {
      return { ...status(), error: ["EBUSY", "EPERM", "EACCES"].includes(error.code) ? "MSFS is using the files. Close the simulator and try again." : error.message };
    }
    return { ...status(), ok: true };
  }
  function remove() {
    try { for (const { folder } of communities()) fs.rmSync(path.join(folder, PACKAGE), { recursive: true, force: true }); }
    catch (error) { return { ...status(), error: ["EBUSY", "EPERM", "EACCES"].includes(error.code) ? "MSFS is using the files. Close the simulator and try again." : error.message }; }
    return { ...status(), ok: true };
  }
  return { status, install, remove };
}
module.exports = { createGameInstaller, layoutFor, walk, PACKAGE, APP_DIR };
