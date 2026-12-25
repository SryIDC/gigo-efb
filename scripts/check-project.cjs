const fs = require("node:fs");
const path = require("node:path");
const required = ["index.html", "modules.html", "auth.html", "auth.js", "auth-config.js", "electron/main.cjs", "electron/preload.cjs"];
const missing = required.filter(file => !fs.existsSync(path.join(process.cwd(), file)));
if (missing.length) {
  console.error("Missing required app files:", missing.join(", "));
  process.exit(1);
}
const htmlFiles = ["index.html", "modules.html", "auth.html"];
for (const file of htmlFiles) {
  const source = fs.readFileSync(file, "utf8");
  if (!source.toLowerCase().includes("<!doctype html")) throw new Error(file + " is missing a doctype");
  if (!source.includes("</html>")) throw new Error(file + " is missing closing html tag");
}
for (const file of ["electron/main.cjs", "electron/preload.cjs"]) {
  const source = fs.readFileSync(file, "utf8");
  // Parse without executing Electron imports.
  new (require("node:vm").Script)(source, { filename: file });
}
const config = fs.readFileSync("auth-config.js", "utf8");
if (!config.includes("YOUR_PROJECT_ID") || !config.includes("YOUR_SUPABASE")) {
  console.log("Supabase config appears customized; never commit service-role credentials.");
} else {
  console.log("Supabase credentials are placeholders; OAuth/login need project setup.");
}
console.log("Project sanity checks passed.");
