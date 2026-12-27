// MSFS 2020/2024 SimConnect bridge for the user's own aircraft. Read only.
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
  ["PLANE TOUCHDOWN NORMAL VELOCITY", "feet per second", "FLOAT64"]
];
function optionalNumber(read) {
  try { const value = read(); return Number.isFinite(value) ? value : null; } catch { return null; }
}
const ID = 1;

function createSimBridge(publish, load = () => import("node-simconnect")) {
  let handle = null, pending = null, attempt = 0;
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
    try { old?.close(); } catch {}
    return set(state, message, null);
  }
  async function open(mine) {
    try {
      const sc = await load();
      const session = await sc.open("FLIGHTDECK EFB", sc.Protocol.KittyHawk);
      if (mine !== attempt) { try { session.handle.close(); } catch {} return status; }
      const h = session.handle;
      handle = h;
      const current = () => mine === attempt;
      // An unhandled "error" event would take down the whole app.
      h.on("error", error => { if (current()) close("error", "SimConnect error: " + error.message); });
      h.on("quit", () => { if (current()) close("disconnected", "MSFS closed the SimConnect session."); });
      h.on("close", () => { if (current()) close("disconnected", "SimConnect connection closed."); });
      h.on("exception", e => { if (current()) set(status.state, "SimConnect rejected a request (code " + (e?.exception ?? "unknown") + ")."); });
      h.on("simObjectData", packet => {
        if (!current() || packet.requestID !== ID) return;
        try {
          const b = packet.data;
          // Read order must match FIELDS.
          const data = {
            latitude: b.readFloat64(), longitude: b.readFloat64(), altitudeFt: b.readFloat64(), indicatedAltitudeFt: b.readFloat64(), pressureAltitudeFt: b.readFloat64(),
            headingTrue: b.readFloat64(), groundSpeedKt: b.readFloat64(), indicatedAirspeedKt: b.readFloat64(),
            verticalSpeedFpm: b.readFloat64(), onGround: !!b.readInt32(), callsign: b.readString32().trim(), aircraftTitle: b.readString256().trim(), engineCount: b.readInt32()
          };
          data.altitudeAglFt = optionalNumber(() => b.readFloat64());
          data.touchdownFps = optionalNumber(() => b.readFloat64());
          set("connected", "Connected to MSFS.", data);
        } catch (error) { set(status.state, "Could not read simulator data: " + error.message); }
      });
      FIELDS.forEach(([name, units, type]) => h.addToDataDefinition(ID, name, units, sc.SimConnectDataType[type]));
      h.requestDataOnSimObject(ID, ID, sc.SimConnectConstants.OBJECT_ID_USER, sc.SimConnectPeriod.SECOND);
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
    disconnect: () => close("disconnected", "Disconnected.")
  };
}
module.exports = { createSimBridge };
