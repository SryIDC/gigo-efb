// VATGlasses-compatible sector data adapter. Load a region bundle supplied/hosted with permission.
// Expected bundle: { airspace, groups, positions, ownership } from the documented VG JSON format.
export async function loadVatGlassesDataset(url) {
  if (!url || !/^https?:\/\//i.test(url)) throw new Error("Enter a valid HTTPS dataset URL.");
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error("Dataset request failed (HTTP " + response.status + ").");
  const data = await response.json();
  if (!data || !data.airspace || typeof data.airspace !== "object" || !data.positions || typeof data.positions !== "object" || Array.isArray(data.airspace) || Array.isArray(data.positions)) {
    throw new Error("Expected VATGlasses airspace.json and positions.json combined into a region bundle.");
  }
  return data;
}
function coordinate(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return NaN;
  // VG coordinates are signed DMS strings such as -ddmmss or -dddmmss.
  const sign = value.startsWith("-") ? -1 : 1, digits = value.replace(/[^0-9]/g, "");
  if (digits.length < 6) return Number(value);
  const degreeDigits = digits.length - 4, degrees = Number(digits.slice(0, degreeDigits));
  const minutes = Number(digits.slice(degreeDigits, degreeDigits + 2)), seconds = Number(digits.slice(-2));
  if (minutes >= 60 || seconds >= 60) return NaN;
  return sign * (degrees + minutes / 60 + seconds / 3600);
}
function ownerForSector(key, dataset, controllers) {
  const assignment = dataset.ownership?.default || dataset.ownership || {};
  const sectorOwners = assignment.airspace || assignment.sectors || assignment;
  const ownerKey = sectorOwners[key]?.owner || sectorOwners[key]?.position || sectorOwners[key];
  if (!ownerKey || typeof ownerKey !== "string") return null;
  const position = dataset.positions[ownerKey];
  if (!position) return null;
  const prefixes = Array.isArray(position.pre) ? position.pre : [];
  const type = String(position.type || "").toUpperCase();
  return controllers.find(c => {
    const call = String(c.callsign || "").toUpperCase();
    const prefix = call.split("_")[0], suffix = call.split("_").at(-1);
    return prefixes.some(p => String(p).toUpperCase() === prefix) && suffix === type;
  }) || null;
}
export function buildOnlineSectorFeatures(dataset, controllers, transceivers, flightLevel) {
  const features = [];
  const radios = new Map(transceivers.map(t => [t.callsign, t.transceivers?.[0]]));
  for (const [key, sector] of Object.entries(dataset.airspace || {})) {
    const owner = ownerForSector(key, dataset, controllers);
    const blocks = Array.isArray(sector.sectors) ? sector.sectors : [];
    for (const block of blocks) {
      const min = Number(block.min ?? 0), max = Number(block.max ?? 99999);
      if (flightLevel * 100 < min || flightLevel * 100 > max) continue;
      const raw = block.points || [];
      const ring = raw.map(pair => [coordinate(pair[1]), coordinate(pair[0])]).filter(p => p.every(Number.isFinite));
      if (ring.length < 3) continue;
      if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) ring.push([...ring[0]]);
      const radio = owner && radios.get(owner.callsign);
      const group = dataset.groups?.[sector.group] || {};
      features.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: {
        sector: sector.id || key, owner: owner?.name || owner?.callsign || "Unmatched / offline",
        callsign: owner?.callsign || "", frequency: owner?.frequency || radio?.frequency || "",
        minFL: Math.floor(min / 100), maxFL: Math.floor(max / 100),
        colour: group.colour || "#70d4e4"
      }});
    }
  }
  return features;
}
