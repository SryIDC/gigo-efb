// VATGlasses sector adapter. Uses community sector geometry + live VATSIM controller data.
// VATGlasses data is CC BY-NC-SA; retain attribution in the UI when enabled.
const DEFAULT_DATA_REPO = "https://api.github.com/repos/vatglasses-project/vatglasses-data/git/trees/main?recursive=1";

export async function loadVatGlassesDataset(url = DEFAULT_DATA_REPO) {
  if (!/^https:\/\//i.test(url)) throw new Error("Enter a valid HTTPS VATGlasses data URL.");
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error("VATGlasses data request failed (HTTP " + response.status + ").");
  const data = await response.json();
  if (data.airspace && data.positions) return normalizeDataset(data);
  if (!Array.isArray(data.tree)) throw new Error("Expected a VATGlasses region bundle or repository tree.");
  const files = data.tree.filter(item => item.type === "blob" && /\/airspace\.json$|\/positions\.json$|\/ownership\/default\.json$/.test(item.path));
  const dirs = new Map();
  for (const file of files) {
    const dir = file.path.split("/").slice(0, -1).join("/");
    const entry = dirs.get(dir) || {};
    entry[file.path.split("/").at(-1)] = "https://raw.githubusercontent.com/vatglasses-project/vatglasses-data/main/" + file.path;
    dirs.set(dir, entry);
  }
  const datasets = [];
  for (const [region, entry] of dirs) {
    if (!entry["airspace.json"] || !entry["positions.json"]) continue;
    try {
      const [airspace, positions, ownership] = await Promise.all([
        fetch(entry["airspace.json"], { cache: "force-cache" }).then(r => r.ok ? r.json() : null),
        fetch(entry["positions.json"], { cache: "force-cache" }).then(r => r.ok ? r.json() : null),
        entry["default.json"] ? fetch(entry["default.json"], { cache: "force-cache" }).then(r => r.ok ? r.json() : null) : Promise.resolve(null)
      ]);
      if (airspace && positions) datasets.push(normalizeDataset({ ...airspace, ...positions, ownership: ownership || {} }, region));
    } catch { /* one broken region must not prevent other regions rendering */ }
  }
  if (!datasets.length) throw new Error("No valid VATGlasses regional datasets were found.");
  return { datasets, source: "VATGlasses community dataset" };
}

function normalizeDataset(data, region = "custom") {
  return { ...data, airspace: data.airspace || {}, positions: data.positions || {}, groups: data.groups || {}, ownership: data.ownership || {}, region };
}
function coordinate(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return NaN;
  const text = value.trim(), sign = text.startsWith("-") ? -1 : 1, digits = text.replace(/[^0-9]/g, "");
  if (digits.length < 6) return Number(text);
  const degreeDigits = digits.length - 4, degrees = Number(digits.slice(0, degreeDigits));
  const minutes = Number(digits.slice(degreeDigits, degreeDigits + 2)), seconds = Number(digits.slice(-2));
  if (minutes >= 60 || seconds >= 60) return NaN;
  return sign * (degrees + minutes / 60 + seconds / 3600);
}
const callsignParts = call => {
  const bits = String(call || "").toUpperCase().split("_");
  return { prefix: bits[0], suffix: bits.at(-1), middle: bits.slice(1, -1).join("_") };
};
function positionMatches(position, controller) {
  const p = callsignParts(controller.callsign), prefixes = Array.isArray(position.pre) ? position.pre : [];
  if (!prefixes.some(prefix => String(prefix).toUpperCase() === p.prefix) || String(position.type || "").toUpperCase() !== p.suffix) return false;
  const expected = String(position.frequency || "").replace(/[^\d.]/g, "");
  const actual = String(controller.frequency || "").replace(/[^\d.]/g, "");
  return !expected || !actual || expected === actual || Number(expected).toFixed(3) === Number(actual).toFixed(3);
}
function onlineOwner(ownerList, dataset, controllers) {
  const ids = Array.isArray(ownerList) ? ownerList : ownerList ? [ownerList] : [];
  for (const rawId of ids) {
    const id = String(rawId), [region, key] = id.includes("/") ? id.split("/", 2) : [dataset.region, id];
    if (region !== dataset.region) continue; // cross-region references are resolved by matching all loaded datasets in feature builder
    const position = dataset.positions[key];
    if (!position) continue;
    const controller = controllers.find(c => positionMatches(position, c));
    if (controller) return { controller, position };
  }
  return null;
}
function ownerListFor(sector, key, dataset) {
  if (Array.isArray(sector.owner)) return sector.owner;
  const ownership = dataset.ownership?.default || dataset.ownership || {};
  const airspace = ownership.airspace || ownership.sectors || ownership;
  const assigned = airspace[key];
  if (Array.isArray(assigned)) return assigned;
  if (typeof assigned === "string") return [assigned];
  if (assigned?.owner) return Array.isArray(assigned.owner) ? assigned.owner : [assigned.owner];
  if (assigned?.position) return [assigned.position];
  return [];
}
export function buildOnlineSectorFeatures(input, controllers, transceivers = [], flightLevel = 250) {
  const datasets = input?.datasets || [input];
  const features = [];
  for (const dataset of datasets) {
    if (!dataset?.airspace || !dataset?.positions) continue;
    for (const [key, sector] of Object.entries(dataset.airspace)) {
      const owner = onlineOwner(ownerListFor(sector, key, dataset), dataset, controllers);
      if (!owner) continue; // only paint sector polygons when a live controller owns them
      for (const block of Array.isArray(sector.sectors) ? sector.sectors : []) {
        const min = Number(block.min ?? 0), max = Number(block.max ?? 99999);
        if (flightLevel * 100 < min || flightLevel * 100 > max) continue;
        const ring = (block.points || []).map(pair => [coordinate(pair[1]), coordinate(pair[0])]).filter(pair => pair.every(Number.isFinite));
        if (ring.length < 3) continue;
        if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) ring.push([...ring[0]]);
        const group = dataset.groups?.[sector.group] || {}, position = owner.position, controller = owner.controller;
        const radio = transceivers.find(t => t.callsign === controller.callsign)?.transceivers?.[0];
        features.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: {
          sector: sector.id || key, region: dataset.region, owner: controller.name || controller.callsign,
          callsign: controller.callsign, frequency: controller.frequency || position.frequency || radio?.frequency || "",
          rating: controller.rating ?? "", server: controller.server || "", logon: controller.logon_time || controller.start || "",
          minFL: Math.floor(min / 100), maxFL: Math.floor(max / 100), colour: group.colour || "#70d4e4"
        }});
      }
    }
  }
  return features;
}
