// Reads an airport's layout from the simulator's own database (SimConnect facility data),
// so it matches whichever scenery is installed. Read only.
const NUMBER = { f64: [8, b => b.readFloat64()], f32: [4, b => b.readFloat32()], i32: [4, b => b.readInt32()], u32: [4, b => b.readUint32()], s32: [32, b => b.readString32()] };
// Field order here is the order the values arrive in. "?" marks fields that older
// simulators may not have; the second attempt leaves them out.
const AIRPORT = ["LATITUDE f64", "LONGITUDE f64", "MAGVAR f32", "NAME s32"];
const RUNWAY = ["LATITUDE f64", "LONGITUDE f64", "HEADING f32", "LENGTH f32", "WIDTH f32", "SURFACE i32", "PRIMARY_NUMBER i32", "PRIMARY_DESIGNATOR i32", "SECONDARY_NUMBER i32", "SECONDARY_DESIGNATOR i32"];
const LISTS = {
  TAXI_POINT: ["TYPE i32", "BIAS_X f32", "BIAS_Z f32"],
  TAXI_PARKING: ["TYPE i32", "NAME i32", "SUFFIX i32", "NUMBER u32", "HEADING f32", "RADIUS f32", "BIAS_X f32", "BIAS_Z f32"],
  TAXI_PATH: ["TYPE i32", "WIDTH f32", "?LEFT_HALF_WIDTH f32", "?RIGHT_HALF_WIDTH f32", "RUNWAY_NUMBER i32", "RUNWAY_DESIGNATOR i32", "START i32", "END i32", "NAME_INDEX u32"],
  TAXI_NAME: ["NAME s32"]
};
const THRESHOLDS = ["PRIMARY_THRESHOLD", "SECONDARY_THRESHOLD"];
const fields = (list, full) => list.filter(f => full || f[0] !== "?").map(f => f.replace("?", "").split(" "));

function runwayName(number, designator) {
  if (number < 1 || number > 45) return "";
  const base = number <= 36 ? String(number).padStart(2, "0") : ["N", "NE", "E", "SE", "S", "SW", "W", "NW", ""][number - 37];
  return base + (["", "L", "R", "C", "W", "A", "B"][designator] || "");
}

function createFacilityReader(handle, sc, { firstId = 100, timeoutMs = 15000 } = {}) {
  const T = sc.FacilityDataType, defined = new Map(), requests = new Map();
  let nextRequest = firstId * 10;

  function define(full) {
    if (defined.has(full)) return defined.get(full);
    const id = firstId + (full ? 0 : 1), add = text => handle.addToFacilityDefinition(id, text), sends = new Set();
    const block = (name, list, inside = () => {}) => { sends.add(add(`OPEN ${name}`)); for (const [field] of fields(list, full)) sends.add(add(field)); inside(); sends.add(add(`CLOSE ${name}`)); };
    block("AIRPORT", AIRPORT, () => {
      block("RUNWAY", RUNWAY, () => { if (full) for (const name of THRESHOLDS) block(name, ["LENGTH f32"]); });
      for (const [name, list] of Object.entries(LISTS)) block(name, list);
    });
    defined.set(full, { id, sends });
    return defined.get(full);
  }
  function decode(packet, list, full) {
    const wanted = fields(list, full);
    const size = wanted.reduce((sum, [, type]) => sum + NUMBER[type][0], 0);
    // A field this simulator does not know is left out of the record, which would shift every value after it.
    if (packet.data.remaining() < size) throw new Error("record too short");
    return Object.fromEntries(wanted.map(([name, type]) => [name, NUMBER[type][1](packet.data)]));
  }

  handle.on("facilityData", packet => {
    const r = requests.get(packet.userRequestId);
    if (!r) return;
    r.touch();
    try {
      const kind = packet.type;
      if (kind === T.AIRPORT) r.airport = decode(packet, AIRPORT, r.full);
      else if (kind === T.RUNWAY) r.runways.set(packet.uniqueRequestId, { ...decode(packet, RUNWAY, r.full), thresholds: [] });
      else if (kind === T.PAVEMENT) r.runways.get(packet.parentUniqueRequestId)?.thresholds.push(packet.data.readFloat32());
      else for (const [name, list] of Object.entries(LISTS)) if (kind === T[name]) r[name][packet.itemIndex] = decode(packet, list, r.full);
    } catch { r.finish("format"); }
  });
  handle.on("facilityDataEnd", packet => requests.get(packet.userRequestId)?.finish(""));

  function ask(icao, full) {
    return new Promise(resolve => {
      const definition = define(full), id = ++nextRequest;
      let timer;
      const r = { full, sends: definition.sends, airport: null, runways: new Map(), TAXI_POINT: [], TAXI_PARKING: [], TAXI_PATH: [], TAXI_NAME: [],
        touch() { clearTimeout(timer); timer = setTimeout(() => r.finish("timeout"), timeoutMs); },
        finish(problem) { clearTimeout(timer); requests.delete(id); resolve({ problem, r }); } };
      requests.set(id, r);
      r.touch();
      r.send = handle.requestFacilityData(definition.id, id, icao);
    });
  }
  return {
    /** True when a simulator exception belongs to this reader, not to the telemetry. */
    exception(sendId) {
      for (const r of requests.values()) if (r.send === sendId || r.sends.has(sendId)) { r.finish("rejected"); return true; }
      return [...defined.values()].some(d => d.sends.has(sendId));
    },
    /** The raw layout, or null when the simulator does not have this airport. */
    async read(icao) {
      let { problem, r } = await ask(icao, true);
      if (problem === "format" || problem === "rejected") ({ problem, r } = await ask(icao, false));
      if (problem === "timeout") throw new Error("The simulator did not answer. Load a flight and try again.");
      if (problem || !r.airport) return null;
      const a = r.airport, dense = list => Array.from(list, item => item || null);
      return {
        icao, name: a.NAME.trim(), lat: a.LATITUDE, lon: a.LONGITUDE, magvar: a.MAGVAR,
        runways: [...r.runways.values()].map(w => ({ lat: w.LATITUDE, lon: w.LONGITUDE, heading: w.HEADING, length: w.LENGTH, width: w.WIDTH, surface: w.SURFACE,
          ends: [runwayName(w.PRIMARY_NUMBER, w.PRIMARY_DESIGNATOR), runwayName(w.SECONDARY_NUMBER, w.SECONDARY_DESIGNATOR)], thresholds: [w.thresholds[0] || 0, w.thresholds[1] || 0] })),
        points: dense(r.TAXI_POINT).map(p => p && ({ type: p.TYPE, x: p.BIAS_X, z: p.BIAS_Z })),
        parking: dense(r.TAXI_PARKING).map(p => p && ({ type: p.TYPE, name: p.NAME, suffix: p.SUFFIX, number: p.NUMBER, heading: p.HEADING, radius: p.RADIUS, x: p.BIAS_X, z: p.BIAS_Z })),
        paths: dense(r.TAXI_PATH).filter(Boolean).map(p => ({ type: p.TYPE, width: p.WIDTH, left: p.LEFT_HALF_WIDTH || 0, right: p.RIGHT_HALF_WIDTH || 0, runway: runwayName(p.RUNWAY_NUMBER, p.RUNWAY_DESIGNATOR), start: p.START, end: p.END, name: p.NAME_INDEX })),
        names: dense(r.TAXI_NAME).map(n => (n ? n.NAME.trim() : ""))
      };
    }
  };
}
module.exports = { createFacilityReader, runwayName };
