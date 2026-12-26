const fs = require("node:fs");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const required = ["index.html", "app.css", "js/app.js", "js/metar.js", "js/ofp.js", "lib/upstream.mjs", "vendor/maplibre-gl.js", "vendor/supabase.js", "radar.html", "electron/sim.cjs", "auth.html", "auth.js", "auth-config.js", "account-settings.html", "account-settings.js", "electron/main.cjs", "electron/preload.cjs"];
const missing = required.filter(file => !fs.existsSync(file));
if (missing.length) throw new Error("Missing required app files: " + missing.join(", "));

// Parse every project JavaScript file before launch/build, including future modules.
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return ["node_modules", ".git", "dist"].includes(entry.name) ? [] : walk(file);
    return /\.(?:js|mjs|cjs)$/.test(entry.name) && !file.startsWith("./vendor/") ? [file] : [];
  });
}
const scripts = walk(".");
for (const file of scripts) {
  const source = fs.readFileSync(file, "utf8");
  if (file.endsWith(".cjs")) new vm.Script(source, { filename: file });
  else execFileSync(process.execPath, ["--input-type=module", "--check"], { input: source, stdio: ["pipe", "inherit", "inherit"] });
}
// Check inline JavaScript embedded in app HTML pages too (these scripts are otherwise missed by file walking).
for (const htmlFile of ["index.html", "radar.html", "auth.html", "account-settings.html"]) {
  const html = fs.readFileSync(htmlFile, "utf8");
  const scriptTag = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  // Structural validation: navigation targets, duplicate IDs and local asset references.
  if (htmlFile === "index.html") {
    const pageIds = new Set([...html.matchAll(/<section\\b[^>]*\\bid=["']page-([^"']+)["']/gi)].map(m => m[1]));
    const navTargets = [...html.matchAll(/<button\\b[^>]*\\bdata-page=["']([^"']+)["']/gi)].map(m => m[1]);
    const missingPages = [...new Set(navTargets.filter(target => !pageIds.has(target)))];
    if (missingPages.length) throw new Error(`index.html: navigation points to missing pages: ${missingPages.join(", ")}`);
    const ids = [...html.matchAll(/\\bid=["']([^"']+)["']/gi)].map(m => m[1]);
    const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (duplicates.length) throw new Error(`index.html: duplicate HTML IDs: ${[...new Set(duplicates)].join(", ")}`);
  }
  const localAssets = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].map(m => m[1]).filter(url => !/^(?:https?:|data:|#|mailto:|javascript:)/i.test(url));
  const missingAssets = localAssets.filter(url => !fs.existsSync(url.split(/[?#]/)[0]));
  if (missingAssets.length) throw new Error(`${htmlFile}: missing referenced assets: ${[...new Set(missingAssets)].join(", ")}`);
  let match;
  let scriptIndex = 0;
  while ((match = scriptTag.exec(html))) {
    const attrs = match[1];
    const source = match[2].trim();
    if (!source || /\bsrc\s*=/i.test(attrs)) continue;
    const filename = `${htmlFile}:inline-script-${++scriptIndex}`;
    if (/\btype\s*=\s*["']module["']/i.test(attrs)) {
      execFileSync(process.execPath, ["--input-type=module", "--check"], { input: source, stdio: ["pipe", "inherit", "inherit"] });
    } else {
      new vm.Script(source, { filename });
    }
  }
}
console.log("Project JavaScript and inline HTML syntax checks passed.");
