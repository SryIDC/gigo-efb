// MSFS 2020/2024 SimConnect bridge for the user's own aircraft. Read only.
const { createFacilityReader } = require("./sim-facilities.cjs");
const FIELDS = [
  ["PLANE LATITUDE", "degrees", "FLOAT64"],
  ["PLANE LONGITUDE", "degrees", "FLOAT64"],
  ["PLANE ALTITUDE", "feet", "FLOAT64"],
  ["INDICATED ALTITUDE", "feet", "FLOAT64"],
  ["PRESSURE ALTITUDE", "feet", "FLOAT64"],
  ["PLANE HEADING DEGREES TRUE", "degrees", "FLOAT64"],
  ["GROUND VELOCITY", "knots", "FLOAT64"],
  ["AIRSPEED INDICATED", "knots", "FLOAT64"],
  ["VERTICAL SPEED", "feet per minute", "FLOAT64"],
  ["SIM ON GROUND", "bool", "INT32"],
  ["ATC ID", null, "STRING32"],
  ["TITLE", null, "STRING256"],
  ["NUMBER OF ENGINES", "number", "INT32"],
  // Keep these last: they are optional, so a simulator that rejects one only loses the tail.
  ["PLANE ALT ABOVE GROUND", "feet", "FLOAT64"],
  ["PLANE TOUCHDOWN NORMAL VELOCITY", "feet per second", "FLOAT64"],
  ["WING SPAN", "meters", "FLOAT64"],
  ["AMBIENT WIND DIRECTION", "degrees", "FLOAT64"], ["AMBIENT WIND VELOCITY", "knots", "FLOAT64"], ["AMBIENT TEMPERATURE", "celsius", "FLOAT64"], ["KOHLSMAN SETTING MB:1", "millibars", "FLOAT64"],
  ["FUEL TOTAL QUANTITY WEIGHT", "kilograms", "FLOAT64"], ["TOTAL WEIGHT", "kilograms", "FLOAT64"], ["EMPTY WEIGHT", "kilograms", "FLOAT64"], ["MAX GROSS WEIGHT", "kilograms", "FLOAT64"], ["CG PERCENT", "percent", "FLOAT64"],
  ["COM ACTIVE FREQUENCY:1", "MHz", "FLOAT64"], ["COM STANDBY FREQUENCY:1", "MHz", "FLOAT64"], ["GEAR HANDLE POSITION", "bool", "FLOAT64"], ["FLAPS HANDLE INDEX", "number", "FLOAT64"]
];
/** Names for the optional tail of FIELDS, in the same order. */
const OPTIONAL = ["altitudeAglFt", "touchdownFps", "wingspanM", "windDir", "windKt", "oatC", "qnhHpa", "fuelKg", "weightKg", "emptyKg", "maxTakeoffKg", "cgPercent", "com1", "com1Standby", "gear", "flaps"];
function optionalNumber(read) {
  try { const value = read(); return Number.isFinite(value) ? value : null; } catch { return null; }
}
const ID = 1;
// The moving map's own requests: position several times a second, and other aircraft nearby.
const LIVE = 2, LIVE_FIELDS = [["PLANE LATITUDE", "degrees", "FLOAT64"], ["PLANE LONGITUDE", "degrees", "FLOAT64"], ["PLANE HEADING DEGREES TRUE", "degrees", "FLOAT64"], ["GROUND VELOCITY", "knots", "FLOAT64"], ["SIM ON GROUND", "bool", "INT32"]];
// The instruments need these as well, at the same rate.
const ATTITUDE_FIELDS = [["PLANE PITCH DEGREES", "degrees", "FLOAT64"], ["PLANE BANK DEGREES", "degrees", "FLOAT64"], ["INDICATED ALTITUDE", "feet", "FLOAT64"], ["AIRSPEED INDICATED", "knots", "FLOAT64"], ["VERTICAL SPEED", "feet per minute", "FLOAT64"], ["PLANE HEADING DEGREES MAGNETIC", "degrees", "FLOAT64"], ["G FORCE", "GForce", "FLOAT64"]];
// In the same order. The simulator counts nose down and left wing down as positive.
const ATTITUDE = [["pitch", -1], ["bank", -1], ["indicatedAltitudeFt", 1], ["indicatedAirspeedKt", 1], ["verticalSpeedFpm", 1], ["headingMag", 1], ["gForce", 1]];
const TRAFFIC = 3, TRAFFIC_FIELDS = [...LIVE_FIELDS, ["WING SPAN", "meters", "FLOAT64"], ["ATC ID", null, "STRING32"]];
const TRAFFIC_RADIUS_M = 12000, TRAFFIC_EVERY_MS = 2000, LIVE_EVERY_FRAMES = 4;
const readLive = b => ({ latitude: b.readFloat64(), longitude: b.readFloat64(), headingTrue: b.readFloat64(), groundSpeedKt: b.readFloat64(), onGround: !!b.readInt32() });
function readPosition(b) {
  const p = readLive(b);
  for (const [name, sign] of ATTITUDE) { const v = optionalNumber(() => b.readFloat64()); if (v !== null) p[name] = v * sign; }
  return p;
}

function createSimBridge(publish, load = () => import("node-simconnect"), publishLive = () => {}) {
  let handle = null, pending = null, attempt = 0;
  let api = null, facilities = null, live = false, liveDefined = false, trafficTimer = null, traffic = [], ownId = null;
  let status = { connected: false, state: "disconnected", message: "MSFS not connected", data: null };
  const set = (state, message, data = status.data) => {
    status = { connected: state === "connected", state, message, data };
    publish(status);
    return status;
  };
  function close(state, message) {
    attempt++; // anything still connecting or listening is now stale
    const old = handle;
    handle = null;
    pending = null;
    facilities = null; liveDefined = false; ownId = null;
    clearInterval(trafficTimer); trafficTimer = null;
    try { old?.close(); } catch {}
    return set(state, message, null);
  }
  /** Starts or stops the moving map's requests on the open connection. */
  function applyLive() {
    clearInterval(trafficTimer); trafficTimer = null;
    if (!handle || (!live && !liveDefined)) return;
    const h = handle, { SimConnectPeriod: period, SimConnectConstants: constants, SimObjectType: kinds } = api;
    if (!liveDefined) {
      [...LIVE_FIELDS, ...ATTITUDE_FIELDS].forEach(([name, units, type]) => h.addToDataDefinition(LIVE, name, units, api.SimConnectDataType[type]));
      TRAFFIC_FIELDS.forEach(([name, units, type]) => h.addToDataDefinition(TRAFFIC, name, units, api.SimConnectDataType[type]));
      liveDefined = true;
    }
    h.requestDataOnSimObject(LIVE, LIVE, constants.OBJECT_ID_USER, live ? period.VISUAL_FRAME : period.NEVER, 0, 0, LIVE_EVERY_FRAMES);
    if (!live) return;
    const ask = () => { traffic = []; h.requestDataOnSimObjectType(TRAFFIC, TRAFFIC, TRAFFIC_RADIUS_M, kinds.AIRCRAFT); };
    ask(); trafficTimer = setInterval(ask, TRAFFIC_EVERY_MS);
  }
  function readTraffic(packet) {
    if (packet.outOf && packet.objectID !== ownId && packet.objectID !== 0) {
      const b = packet.data;
      traffic.push({ id: packet.objectID, ...readLive(b), wingspanM: optionalNumber(() => b.readFloat64()), callsign: b.readString32().trim() });
    }
    if (packet.entryNumber >= packet.outOf) publishLive({ type: "traffic", traffic });
  }
  async function open(mine) {
    try {
      const sc = await load();
      const session = await sc.open("FLIGHTDECK EFB", sc.Protocol.KittyHawk);
      if (mine !== attempt) { try { session.handle.close(); } catch {} return status; }
      const h = session.handle;
      handle = h; api = sc;
      const current = () => mine === attempt;
      // An unhandled "error" event would take down the whole app.
      h.on("error", error => { if (current()) close("error", "SimConnect error: " + error.message); });
      h.on("quit", () => { if (current()) close("disconnected", "MSFS closed the SimConnect session."); });
      h.on("close", () => { if (current()) close("disconnected", "SimConnect connection closed."); });
      h.on("exception", e => { if (current() && !facilities?.exception(e?.sendId)) set(status.state, "SimConnect rejected a request (code " + (e?.exception ?? "unknown") + ")."); });
      h.on("simObjectData", packet => {
        if (!current()) return;
        if (packet.requestID === LIVE) { try { publishLive({ type: "position", position: readPosition(packet.data) }); } catch {} return; }
        if (packet.requestID !== ID) return;
        ownId = packet.objectID ?? null;
        try {
          const b = packet.data;
          // Read order must match FIELDS.
          const data = {
            latitude: b.readFloat64(), longitude: b.readFloat64(), altitudeFt: b.readFloat64(), indicatedAltitudeFt: b.readFloat64(), pressureAltitudeFt: b.readFloat64(),
            headingTrue: b.readFloat64(), groundSpeedKt: b.readFloat64(), indicatedAirspeedKt: b.readFloat64(),
            verticalSpeedFpm: b.readFloat64(), onGround: !!b.readInt32(), callsign: b.readString32().trim(), aircraftTitle: b.readString256().trim(), engineCount: b.readInt32()
          };
          for (const name of OPTIONAL) data[name] = optionalNumber(() => b.readFloat64());
          set("connected", "Connected to MSFS.", data);
        } catch (error) { set(status.state, "Could not read simulator data: " + error.message); }
      });
      h.on("simObjectDataByType", packet => { if (current() && packet.requestID === TRAFFIC) try { readTraffic(packet); } catch {} });
      FIELDS.forEach(([name, units, type]) => h.addToDataDefinition(ID, name, units, sc.SimConnectDataType[type]));
      h.requestDataOnSimObject(ID, ID, sc.SimConnectConstants.OBJECT_ID_USER, sc.SimConnectPeriod.SECOND);
      applyLive();
      return set("connected", "Connected. Waiting for aircraft data…");
    } catch (error) {
      if (mine !== attempt) return status;
      return close("error", "Could not connect. Start MSFS and load a flight, then try again. (" + error.message + ")");
    }
  }
  return {
    status: () => status,
    connect() {
      if (handle) return Promise.resolve(status);
      if (pending) return pending;
      set("connecting", "Connecting to Microsoft Flight Simulator…");
      const task = open(++attempt).finally(() => { if (pending === task) pending = null; });
      pending = task;
      return task;
    },
    /** Fast position and nearby aircraft, only while the moving map is open. */
    setLive(enabled) { if (live !== !!enabled) { live = !!enabled; applyLive(); } },
    /** Airport layout from the simulator, or null when it does not have the airport. */
    async airport(icao) {
      if (!handle) throw new Error("The simulator is not connected.");
      facilities ??= createFacilityReader(handle, api);
      return facilities.read(icao);
    },
    disconnect: () => close("disconnected", "Disconnected.")
  };
}
module.exports = { createSimBridge };
