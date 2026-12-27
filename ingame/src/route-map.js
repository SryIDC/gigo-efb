// The moving map in the air: the simulator's own terrain map with your route, traffic and weather on top.
import { h, show } from "./dom.js";
import { fitCanvas, nextFix } from "../../js/instruments.js";

const TERRAIN = [{ elev: 0, color: "#1d3326" }, { elev: 1500, color: "#33482c" }, { elev: 4000, color: "#5a5433" }, { elev: 8000, color: "#6e5a45" }, { elev: 13000, color: "#8a8078" }, { elev: 20000, color: "#cfd3d6" }];
/* global EBingMode, EWeatherRadar, LatLong */
// The game declares these itself, outside the framework.
const TOP_DOWN = typeof EBingMode === "undefined" ? "Plane" : EBingMode.PLANE, RADAR = typeof EWeatherRadar === "undefined" ? { OFF: "Off", TOPVIEW: "Topview" } : EWeatherRadar;
const R = Math.PI / 180, mercator = lat => Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, lat)) * R / 2)) / R;

export function createRouteMap(box) {
  const under = h("div", { class: "map-under" }), canvas = h("canvas", { class: "map-over" }), RANGES = [5, 10, 20, 40, 80, 160, 320, 640];
  box.appendChild(under); box.appendChild(canvas);
  let range = 40, centre = null, follow = true, bing = null, weather = false, wxr = null, live = null, route = [], traffic = [], dirty = true, sentFor = "", placed = "", drawnFor = null;
  const sdk = window.msfssdk;
  function start() {
    if (bing || !sdk || !sdk.BingComponent) return;
    try {
      const { FSComponent, BingComponent, Subject, ArraySubject, Vec2Subject, Vec2Math } = sdk;
      wxr = Subject.create({ mode: RADAR.OFF, arcRadians: Math.PI / 2 });
      const ref = FSComponent.createRef();
      FSComponent.render(FSComponent.buildComponent(BingComponent, { ref, id: "FlightEfbMap", mode: TOP_DOWN, resolution: Vec2Subject.create(Vec2Math.create(1024, 1024)), wxrMode: wxr, earthColors: ArraySubject.create(BingComponent.createEarthColorsArray("#0c2a45", TERRAIN, 0, 30000, 61)), onBoundCallback: () => { sentFor = ""; dirty = true; } }), under);
      bing = ref.instance;
    } catch (e) { console.warn("Flight EFB: terrain map unavailable", e); bing = null; }
  }
  /** Pixels per nautical mile, with the range as the distance from the middle to the nearest edge. */
  function draw() {
    const fit = fitCanvas(canvas); if (!fit) return;
    const { g, w, h: height } = fit, at = follow && live ? { lat: live.latitude, lon: live.longitude } : centre || (route[0] ? { lat: route[0].lat, lon: route[0].lon } : null);
    g.clearRect(0, 0, w, height); if (!at) return;
    const perNm = Math.min(w, height) / 2 / range, k = perNm * 60 * Math.cos(at.lat * R), y0 = mercator(at.lat), side = Math.max(w, height);
    const px = p => [w / 2 + ((p.lon - at.lon + 540) % 360 - 180) * k, height / 2 - (mercator(p.lat) - y0) * k];
    if (placed !== `${w}x${height}`) { placed = `${w}x${height}`; under.style.width = under.style.height = `${side}px`; under.style.left = `${(w - side) / 2}px`; under.style.top = `${(height - side) / 2}px`; }
    const place = `${at.lat.toFixed(5)} ${at.lon.toFixed(5)} ${perNm} ${side}`;
    if (bing && place !== sentFor) { sentFor = place; try { bing.setPositionRadius(new LatLong(at.lat, at.lon), side / 2 / perNm * 1852); } catch (e) { bing = null; } }
    g.lineJoin = g.lineCap = "round";
    const text = (value, x, y, size, colour, align) => { g.font = `600 ${size}px Inter,Arial,sans-serif`; g.textAlign = align || "left"; g.textBaseline = "middle"; g.lineWidth = 3.5; g.strokeStyle = "rgba(6,10,14,.85)"; g.strokeText(value, x, y); g.fillStyle = colour; g.fillText(value, x, y); };
    if (!bing) { g.strokeStyle = "#22303c"; g.lineWidth = 1; for (let i = 1; i <= 2; i++) { g.beginPath(); g.arc(w / 2, height / 2, Math.min(w, height) / 4 * i, 0, 7); g.stroke(); } }
    if (route.length > 1) for (const [colour, width] of [["rgba(0,0,0,.55)", 6], ["#ff5de0", 3]]) { g.strokeStyle = colour; g.lineWidth = width; g.beginPath(); route.forEach((p, i) => { const [x, y] = px(p); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke(); }
    const next = nextFix(route, live); let lastLabel = null;
    route.forEach((p, i) => {
      const [x, y] = px(p); if (x < -50 || y < -50 || x > w + 50 || y > height + 50) return;
      const end = !i || i === route.length - 1, on = next && next.index === i;
      g.fillStyle = on ? "#ff5de0" : "#fff"; g.strokeStyle = "#0a0f15"; g.lineWidth = 1.5; g.beginPath(); if (end) g.arc(x, y, 6, 0, 7); else { g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.closePath(); } g.fill(); g.stroke();
      if (end || on || !lastLabel || Math.hypot(x - lastLabel[0], y - lastLabel[1]) > 46) { text(p.ident || "", x + 10, y, end ? 15 : 12, on ? "#ff9dec" : "#fff"); lastLabel = [x, y]; }
    });
    for (const a of traffic) {
      const [x, y] = px({ lat: a.latitude, lon: a.longitude }); if (x < 0 || y < 0 || x > w || y > height) continue;
      g.save(); g.translate(x, y); g.rotate(a.headingTrue * R); g.fillStyle = a.onGround ? "#ffb35c" : "#8fe3ff"; g.strokeStyle = "#0a0f15"; g.lineWidth = 1.2; g.beginPath(); g.moveTo(0, -8); g.lineTo(5, 7); g.lineTo(0, 4); g.lineTo(-5, 7); g.closePath(); g.fill(); g.stroke(); g.restore();
      if (range <= 80) text(`${a.callsign || ""} ${a.onGround ? "" : Math.round(a.altitudeFt / 100)}`.trim(), x + 9, y + 9, 11, "#cfeefa");
    }
    if (live) { const [x, y] = px({ lat: live.latitude, lon: live.longitude }); g.save(); g.translate(x, y); g.rotate((live.headingTrue || 0) * R); g.fillStyle = "#ffd23c"; g.strokeStyle = "#0a0f15"; g.lineWidth = 2; g.beginPath(); g.moveTo(0, -15); g.lineTo(10, 12); g.lineTo(0, 6); g.lineTo(-10, 12); g.closePath(); g.fill(); g.stroke(); g.restore(); }
  }
  let drag = null;
  canvas.addEventListener("mousedown", e => { drag = [e.clientX, e.clientY]; });
  window.addEventListener("mouseup", () => { drag = null; });
  canvas.addEventListener("mousemove", e => {
    if (!drag) return;
    const zoomed = (canvas.clientWidth || 1) / (canvas.getBoundingClientRect().width || 1), dx = (e.clientX - drag[0]) * zoomed, dy = (e.clientY - drag[1]) * zoomed; if (Math.hypot(dx, dy) < 3) return;
    const at = follow && live ? { lat: live.latitude, lon: live.longitude } : centre; if (!at) return;
    drag = [e.clientX, e.clientY]; follow = false;
    const nm = range * 2 / Math.min(canvas.clientWidth, canvas.clientHeight);
    centre = { lat: Math.max(-80, Math.min(80, at.lat + dy * nm / 60)), lon: at.lon - dx * nm / 60 / Math.cos(at.lat * R) }; dirty = true;
  });
  const zoom = step => { range = RANGES[Math.max(0, Math.min(RANGES.length - 1, RANGES.indexOf(range) + step))]; dirty = true; };
  canvas.addEventListener("wheel", e => { e.preventDefault(); zoom(e.deltaY < 0 ? -1 : 1); });
  return {
    start, zoom, get range() { return range; }, get following() { return follow; }, get hasTerrain() { return !!bing; }, get weather() { return weather; },
    follow() { follow = true; dirty = true; },
    toggleWeather() { weather = !weather; if (wxr && sdk) wxr.set({ mode: weather ? RADAR.TOPVIEW : RADAR.OFF, arcRadians: Math.PI / 2 }); },
    set(values) { if ("live" in values) live = values.live; if (values.route) route = values.route; if (values.traffic) traffic = values.traffic; dirty = true; },
    awake(on) { sentFor = ""; try { if (bing) { if (on) bing.wake(); else bing.sleep(); } } catch (e) { /* older game */ } show(under, on); dirty = true; },
    tick() {
      const now = live && [live.longitude, live.latitude, live.headingTrue], was = drawnFor;
      // A third of a pixel, on a map that is some 600 pixels across.
      if (now && !(was && Math.hypot(now[0] - was[0], now[1] - was[1]) * 60 < range / 900 && Math.abs(now[2] - was[2]) < .5)) dirty = true;
      if (dirty) { dirty = false; drawnFor = now; draw(); }
    }
  };
}
