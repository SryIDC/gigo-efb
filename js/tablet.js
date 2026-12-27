// The tablet itself: home screen, app windows, home button, app switcher, status bar,
// notification centre, control centre and lock screen. The apps are the page sections of index.html.
import { $, h, read, write, say, zoneName, nf } from "./ui.js";
import { APPS, DOCK, appFor } from "./apps.js";
import { drawSky, timeOfDay } from "./wallpaper.js";

const KEY = "flightdeck.tablet.v1", desktop = window.flightdeckBuildInfo;
const settings = { frame: true, brightness: 1, nightFilter: false, wallpaper: "auto", split: 50, recents: [], notices: [], ...read(KEY, {}) };
let actions = {}, current = null, side = null, sky = "", lastDay = "";
const save = () => write(KEY, settings);
const screen = () => $("screen");
const calm = () => document.body.classList.contains("reduce-motion") || matchMedia("(prefers-reduced-motion: reduce)").matches;
const svg = (body, box = 24) => { const s = h("span", { className: "glyph" }); s.innerHTML = `<svg viewBox="0 0 ${box} ${box}" aria-hidden="true">${body}</svg>`; return s; }; // fixed drawings from this file only
const icon = app => { const s = h("span", { className: "app-icon" }); s.innerHTML = app.icon(); return s; };
const windowOf = page => screen().querySelector(`.window[data-window="${page}"]`);
const GLYPH = {
  plane: `<path d="M12 2.500c.9 0 1.500 1.300 1.500 3V9.500l7.500 4.500v2l-7.500-2.300v4.300l2.500 1.800V21.500L12 20.300 8 21.500v-1.700l2.500-1.800v-4.300L3 16v-2l7.500-4.500V5.500c0-1.700.6-3 1.500-3Z" fill="currentColor"/>`,
  bell: `<path d="M12 3a5.500 5.500 0 0 0-5.500 5.500c0 5-2 6.500-2 6.500h15s-2-1.500-2-6.500A5.500 5.500 0 0 0 12 3ZM10 18.500a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linecap="round" stroke-linejoin="round"/>`,
  wifi: `<path d="M12 19.500l3-3.700a4.700 4.700 0 0 0-6 0ZM6.800 13.200a8.200 8.200 0 0 1 10.400 0M3.200 9a13.800 13.800 0 0 1 17.600 0" fill="none" stroke="currentColor" stroke-width="2.400" stroke-linecap="round" stroke-linejoin="round"/>`,
  wifiOff: `<path d="M3 3l18 18M12 19.500l3-3.700a4.700 4.700 0 0 0-6 0ZM3.200 9A13.800 13.800 0 0 1 7 6.800M11 6a13.800 13.800 0 0 1 9.800 3" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/>`,
  gear: `<path d="M10.300 3h3.400l.5 2.500 1.700 1 2.400-.8 1.700 2.900-1.900 1.700v2l1.900 1.700-1.700 2.900-2.400-.8-1.700 1-.5 2.500h-3.400l-.5-2.500-1.700-1-2.400.8L4 14l1.900-1.700v-2L4 8.600l1.700-2.900 2.400.8 1.700-1Z" transform="translate(0 .7)" fill="none" stroke="currentColor" stroke-width="1.800" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.800" fill="none" stroke="currentColor" stroke-width="1.800"/>`,
  chat: `<path d="M4 5h16v11H10l-4 4v-4H4Z" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linejoin="round"/>`,
  tower: `<path d="M7 4h10l-1.500 6h-7ZM9.500 10l-1 10M14.500 10l1 10M8.800 15h6.400M12 4V2" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linejoin="round" stroke-linecap="round"/>`,
  moon: `<path d="M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500Z" fill="currentColor"/>`,
  sun: `<circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M18.400 5.600 17 7M7 17l-1.400 1.400" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  sound: `<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500Z" fill="currentColor"/><path d="M15.500 9a4.500 4.500 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linecap="round"/>`,
  full: `<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  frame: `<rect x="2.500" y="5" width="19" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.900"/><circle cx="18.700" cy="12" r="1.200" fill="currentColor"/><path d="M16 5v14" stroke="currentColor" stroke-width="1.500"/>`,
  lock: `<rect x="5" y="11" width="14" height="9.500" rx="2.500" fill="currentColor"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/>`
};

// ---------- app windows ----------
/** Runs before the page modules, because it moves their sections into windows. */
export function buildTablet() {
  const windows = $("windows");
  for (const section of [...windows.querySelectorAll(":scope > section.page")]) {
    const page = section.id.slice(5), app = appFor(page), bar = h("header", { className: "app-bar" }, h("button", { type: "button", className: "multitask", title: "Split view", "aria-label": `Show another app beside ${app.name}`, onclick: event => pickBeside(page, event.currentTarget) }, h("i"), h("i"), h("i")), h("h1", {}, app.name));
    const extra = section.querySelector(":scope > .bar-actions");
    if (extra) bar.append(extra);
    section.setAttribute("aria-label", app.name);
    const w = h("div", { className: "window" }, bar, h("div", { className: "app-body" }, section));
    w.dataset.window = page; // "data-app" already means a program in the Launcher
    windows.append(w);
  }
  $("statusLeft").append(h("span", { id: "clock" }), h("span", { id: "clockOther" }), h("span", { id: "statusDate" }));
  const button = (id, label, glyph, onclick) => { const b = h("button", { id, type: "button", title: label, "aria-label": label, onclick }); b.append(svg(glyph)); return b; };
  $("statusRight").append(
    button("statusSim", "Simulator not connected", GLYPH.plane, () => actions.open("sim")),
    button("statusBell", "Notifications", GLYPH.bell, () => togglePanel("notices")),
    button("statusWifi", "Control centre", GLYPH.wifi, () => togglePanel("control")),
    button("statusSettings", "Settings", GLYPH.gear, () => actions.open("settings")));
  $("statusBell").append(h("span", { className: "dot", id: "bellDot", hidden: true }));
  const tile = app => {
    const b = h("button", { type: "button", className: "app-tile", onclick: () => actions.open(app.page) }, icon(app), h("span", { className: "app-name" }, app.name));
    if (app.page === "vpilot") b.append(h("span", { className: "badge", id: "vpilotBadge", hidden: true }));
    b.dataset.page = app.page;
    return b;
  };
  $("appGrid").append(...APPS.filter(a => !DOCK.includes(a.page)).map(tile));
  $("dock").append(...DOCK.map(page => tile(appFor(page))));
  buildControl(); buildWidgets(); buildSettings();
}

/** Where an app grows from and shrinks back to: its icon, or the middle when that is not on screen. */
function iconPose(page) {
  const area = $("windows").getBoundingClientRect(), from = screen().querySelector(`.app-tile[data-page="${page}"] .app-icon`)?.getBoundingClientRect();
  const r = from?.width ? from : { left: area.left + area.width / 2 - 40, top: area.top + area.height / 2 - 40, width: 80, height: 80 };
  return { transform: `translate(${r.left - area.left}px,${r.top - area.top}px) scale(${r.width / area.width},${r.height / area.height})`, borderRadius: "22%" };
}
const REST = { transform: "none", borderRadius: "0" };
function move(w, frames, done, options = {}) {
  w.getAnimations().forEach(a => a.cancel());
  if (calm() || document.hidden) return done?.();
  const a = w.animate(frames, { duration: 420, easing: "cubic-bezier(.3,.8,.2,1)", ...options });
  a.onfinish = () => done?.();
}
/** Shows an app, or the home screen for null. The page sections are shown and hidden by the caller. */
export function present(page, beside = null) {
  const before = current, sideBefore = side;
  current = page; side = beside;
  $("splitPick").hidden = true; $("spotlight").hidden = true;
  closePanel(); wake();
  const wasSwitching = screen().classList.contains("switching");
  leaveSwitcher();
  screen().classList.toggle("in-app", !!page);
  if (sideBefore && sideBefore !== side) windowOf(sideBefore).classList.remove("open", "side", "peek");
  if (side) { windowOf(side).classList.remove("peek"); windowOf(side).classList.add("open", "side"); if (side !== sideBefore && !calm()) windowOf(side).animate([{ transform: "translateX(60%)", opacity: .3 }, { transform: "none", opacity: 1 }], { duration: 380, easing: "cubic-bezier(.3,.8,.2,1)" }); }
  if (page) windowOf(page).classList.remove("side");
  layoutSplit();
  document.title = page ? `${appFor(page).name} – Flight EFB` : "Flight EFB";
  if (page) {
    settings.recents = [page, side, ...settings.recents.filter(p => p !== page && p !== side && appFor(p))].filter(Boolean).slice(0, 6); save();
    const w = windowOf(page);
    if (page !== before) {
      if (before && before !== side) windowOf(before).classList.remove("open", "peek");
      w.classList.add("open"); w.classList.remove("peek");
      w.querySelector(".app-body").scrollTop = 0;
      if (!wasSwitching && before !== side && sideBefore !== page) move(w, [{ ...iconPose(page), opacity: .2 }, { opacity: 1, offset: .35 }, { ...REST, opacity: 1 }]);
    }
  } else if (before) {
    if (lastSim) { homeAt = 0; showSim(lastSim); }
    const w = windowOf(before);
    w.classList.remove("open"); w.classList.add("peek");
    move(w, [{ ...REST, opacity: 1 }, { opacity: 1, offset: .6 }, { ...iconPose(before), opacity: 0 }], () => w.classList.remove("peek"), { duration: 360, fill: "none" });
  }
  // Anything out of sight must not be reachable with the keyboard.
  $("home").inert = !!page;
}

// ---------- split view ----------
function layoutSplit() {
  const box = $("windows"); box.classList.toggle("split", !!side); $("divider").hidden = !side;
  screen().style.setProperty("--split", `${settings.split}%`);
}
/** Lists the other apps, to open one on the right. */
function pickBeside(page, button) {
  const box = $("splitPick");
  if (!box.hidden) { box.hidden = true; return; }
  const main = page === side ? current : page;
  box.replaceChildren(h("div", { className: "split-actions" }, ...(side ? [h("button", { type: "button", className: "btn small", onclick: () => actions.open(page) }, `Only ${appFor(page).name}`), h("button", { type: "button", className: "btn small", onclick: () => actions.open(side, current) }, "Swap sides")] : [h("b", {}, "Open beside this app")])),
    h("div", { className: "split-apps" }, ...APPS.filter(a => a.page !== current && a.page !== side).map(a => h("button", { type: "button", onclick: () => actions.open(main, a.page) }, icon(a), h("span", {}, a.name)))));
  box.hidden = false;
  const area = screen().getBoundingClientRect(), at = button.getBoundingClientRect(), half = box.offsetWidth / 2;
  box.style.left = `${Math.max(half + 8, Math.min(area.width - half - 8, at.left + at.width / 2 - area.left))}px`;
}
function initSplit() {
  const bar = $("divider"); let dragging = false;
  bar.onpointerdown = event => { dragging = true; bar.setPointerCapture(event.pointerId); $("windows").classList.add("dragging"); };
  bar.onpointermove = event => { if (!dragging) return; const area = $("windows").getBoundingClientRect(); settings.split = Math.max(12, Math.min(88, (event.clientX - area.left) / area.width * 100)); layoutSplit(); };
  bar.onpointerup = bar.onpointercancel = () => {
    if (!dragging) return; dragging = false; $("windows").classList.remove("dragging");
    // Pushed to an edge closes the app on that side, as on a real tablet.
    const keep = settings.split < 20 ? side : settings.split > 80 ? current : null;
    settings.split = [33, 50, 67].reduce((a, b) => (Math.abs(b - settings.split) < Math.abs(a - settings.split) ? b : a)); save();
    if (keep) { settings.split = 50; save(); actions.open(keep); } else layoutSplit();
  };
  bar.onkeydown = event => { const step = { ArrowLeft: -17, ArrowRight: 17 }[event.key]; if (step) { settings.split = Math.max(33, Math.min(67, settings.split + step)); save(); layoutSplit(); } };
}
/** Swipes from the edges, for touch screens: up for home, up and hold for recent apps, down for the panels. */
function initGestures() {
  const track = (zone, done) => { let from = null; zone.onpointerdown = event => { from = { x: event.clientX, y: event.clientY, at: performance.now() }; zone.setPointerCapture(event.pointerId); }; zone.onpointerup = event => { if (from) done(event.clientX, event.clientY - from.y, performance.now() - from.at); from = null; }; zone.onpointercancel = () => { from = null; }; };
  track($("edgeBottom"), (_x, dy, ms) => { if (dy < -50) { if (ms > 550) openSwitcher(); else if (!$("lock").hidden) wake(); else actions.home(); } });
  track($("edgeTop"), (x, dy) => { if (dy > 40) { const area = screen().getBoundingClientRect(); togglePanel(x > area.left + area.width / 2 ? "control" : "notices"); } });
}

// ---------- app switcher ----------
function openSwitcher() {
  closePanel(); $("splitPick").hidden = true;
  // Split view ends here, so every card shows a whole app.
  if (side) { windowOf(side).classList.remove("open", "side"); side = null; layoutSplit(); }
  const list = settings.recents.filter(p => windowOf(p)), box = $("switcher");
  screen().classList.add("switching"); $("home").inert = true;
  const area = $("windows").getBoundingClientRect(), wide = area.width > 700, cols = Math.min(wide ? 3 : 2, Math.max(1, list.length)), rows = Math.max(1, Math.ceil(list.length / cols));
  const scale = Math.min(.42, (area.width - 60 * (cols + 1)) / cols / area.width, (area.height - 70 * (rows + 1)) / rows / area.height);
  const w = area.width * scale, hgt = area.height * scale, gapX = (area.width - w * cols) / (cols + 1), gapY = (area.height - hgt * rows) / (rows + 1);
  box.replaceChildren(...(list.length ? list.map((page, i) => {
    const x = gapX + (i % cols) * (w + gapX), y = gapY + Math.floor(i / cols) * (hgt + gapY) + 12, node = windowOf(page), app = appFor(page);
    const start = getComputedStyle(node).display === "none" ? { transform: `translate(${x}px,${y + 40}px) scale(${scale})`, opacity: 0 } : { ...REST, opacity: 1 };
    node.getAnimations().forEach(a => a.cancel());
    node.classList.add("peek"); node.style.transform = `translate(${x}px,${y}px) scale(${scale})`; node.style.borderRadius = `${14 / scale}px`; node.inert = true;
    if (!calm()) node.animate([start, { transform: node.style.transform, borderRadius: node.style.borderRadius, opacity: 1 }], { duration: 340, easing: "cubic-bezier(.3,.8,.2,1)" });
    const card = h("div", { className: "recent" },
      h("button", { type: "button", className: "recent-open", "aria-label": `Open ${app.name}`, onclick: event => { event.stopPropagation(); actions.open(page); } }),
      h("div", { className: "recent-name" }, icon(app), h("span", {}, app.name)),
      h("button", { type: "button", className: "recent-close", "aria-label": `Close ${app.name}`, onclick: event => { event.stopPropagation(); closeRecent(page); } }, "×"));
    card.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${hgt}px`;
    return card;
  }) : [h("p", { className: "nothing" }, "No recent apps")]));
  box.hidden = false;
  box.querySelector("button")?.focus({ preventScroll: true });
}
function resetWindow(w) { w.classList.remove("peek"); w.style.transform = w.style.borderRadius = ""; w.inert = false; w.getAnimations().forEach(a => a.cancel()); }
function leaveSwitcher() {
  if (!screen().classList.contains("switching")) return;
  screen().classList.remove("switching"); $("switcher").hidden = true; $("switcher").replaceChildren(); $("home").inert = !!current;
  screen().querySelectorAll(".window").forEach(resetWindow);
}
function closeRecent(page) {
  settings.recents = settings.recents.filter(p => p !== page); save();
  leaveSwitcher();
  if (page === current) actions.home();
  if (settings.recents.length) openSwitcher();
}
let pressedAt = 0;
function pressHome() {
  const twice = performance.now() - pressedAt < 380;
  pressedAt = twice ? 0 : performance.now();
  if (!$("lock").hidden) return wake();
  if (twice) return openSwitcher();
  if (!$("panels").hidden) return closePanel();
  if (screen().classList.contains("switching")) { leaveSwitcher(); return actions.home(); }
  actions.home();
}

// ---------- notifications ----------
/** Every module sends its messages here through notify() in ui.js. */
function receive({ page = "overview", title, text = "", tag = "", quiet = false }) {
  const notice = { page, title, text, tag, at: Date.now() };
  settings.notices = [notice, ...settings.notices.filter(n => !tag || n.tag !== tag)].slice(0, 40); save();
  settings.unread = (settings.unread || 0) + 1; save(); showNotices();
  // In another window, such as the simulator, a Windows pop-up is the only thing that is seen.
  if (!document.hasFocus() && "Notification" in window && Notification.permission === "granted") { try { new Notification(title, { body: text, tag: tag || undefined }); } catch {} }
  if (quiet || (page === current || page === side) && $("lock").hidden) return;
  const app = appFor(page), banner = h("button", { type: "button", className: "banner", onclick: () => { banner.remove(); actions.open(page); } }, icon(app), h("span", { className: "banner-text" }, h("b", {}, title), h("span", {}, text)), h("time", {}, "now"));
  const holder = $("banners");
  while (holder.children.length > 2) holder.firstChild.remove();
  holder.append(banner);
  if (!calm()) banner.animate([{ transform: "translateY(-120%)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 380, easing: "cubic-bezier(.2,.9,.3,1)" });
  setTimeout(() => banner.remove(), 6500);
}
const ago = at => { const m = Math.floor((Date.now() - at) / 60000); return m < 1 ? "now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
function noticeCard(n) {
  const app = appFor(n.page) || APPS[0];
  return h("button", { type: "button", className: "notice", onclick: () => actions.open(app.page) }, icon(app), h("span", { className: "banner-text" }, h("b", {}, n.title), h("span", {}, n.text)), h("time", {}, ago(n.at)));
}
function showNotices() {
  const dot = $("bellDot"), count = settings.unread || 0;
  dot.hidden = !count; dot.textContent = count > 9 ? "9+" : count || "";
  $("statusBell").setAttribute("aria-label", count ? `Notifications, ${count} new` : "Notifications");
  if (!$("noticePanel").hidden) $("noticeList").replaceChildren(...(settings.notices.length ? settings.notices.map(noticeCard) : [h("p", { className: "nothing" }, "No notifications. Messages from ATC, runway alerts and event reminders appear here.")]));
  $("noticeClear").hidden = !settings.notices.length;
}

// ---------- panels ----------
function togglePanel(name) {
  const node = $(name === "notices" ? "noticePanel" : "controlPanel"), open = node.hidden;
  closePanel();
  if (!open) return;
  $("panels").hidden = false; node.hidden = false;
  if (name === "notices") { settings.unread = 0; save(); showNotices(); } else showControl();
  if (!calm()) node.animate([{ transform: "translateY(-18px) scale(.97)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 240, easing: "cubic-bezier(.2,.9,.3,1)" });
}
export function closePanel() { $("panels").hidden = $("noticePanel").hidden = $("controlPanel").hidden = true; }

/** Each switch shows and changes the same setting that its app has. */
const TOGGLES = [
  { id: "Sim", glyph: GLYPH.plane, label: "Simulator", on: () => $("statusSim").classList.contains("on"), note: () => $("simState").textContent, usable: () => !!desktop?.simConnectConnect, press: () => $($("statusSim").classList.contains("on") ? "simDisconnect" : "simConnect").click() },
  { id: "Vpilot", glyph: GLYPH.chat, label: "vPilot link", on: () => /stop/i.test($("vpilotStart").textContent), note: () => $("vpilotBridgeStatus").textContent, usable: () => !!desktop?.vpilotStart, press: () => $("vpilotStart").click() },
  { id: "Game", glyph: GLYPH.frame, label: "In-game tablet", on: () => $("gameState").textContent === "Connected", note: () => $("gameState").textContent, usable: () => !!desktop?.gameStatus, press: () => actions.open("sim") },
  { id: "Atc", glyph: GLYPH.tower, label: "Controller voice", on: () => $("atcVoice").checked, press: () => $("atcVoice").click() },
  { id: "Taxi", glyph: GLYPH.sound, label: "Taxi voice", on: () => $("taxiVoice").getAttribute("aria-pressed") === "true", press: () => $("taxiVoice").click() }
];
const ROUND = [
  { id: "Night", glyph: GLYPH.moon, label: "Night filter", on: () => settings.nightFilter, press: () => { settings.nightFilter = !settings.nightFilter; save(); applyScreen(); } },
  { id: "Full", glyph: GLYPH.full, label: "Full screen", on: () => !!document.fullscreenElement, press: async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); } catch { /* not allowed here */ } } },
  { id: "Frame", glyph: GLYPH.frame, label: "Tablet frame", on: () => settings.frame, press: () => { settings.frame = !settings.frame; save(); applyScreen(); } },
  { id: "Lock", glyph: GLYPH.lock, label: "Lock screen", on: () => false, press: lock }
];
function buildControl() {
  const make = (item, className) => {
    const b = h("button", { type: "button", className, id: `control${item.id}`, onclick: async () => { await item.press(); setTimeout(showControl, 60); setTimeout(showControl, 900); } });
    b.append(svg(item.glyph), h("span", {}, h("b", {}, item.label), item.note && h("small", {})));
    if (className === "round") b.title = item.label;
    return b;
  };
  const slider = (id, label, glyph, min, get, set) => {
    const input = h("input", { type: "range", id, min, max: 1, step: .05, value: get(), "aria-label": label, oninput: () => { set(Number(input.value)); fill(); } });
    const fill = () => input.style.setProperty("--fill", `${(input.value - min) / (1 - min) * 100}%`);
    input.refresh = () => { input.value = get(); fill(); }; fill();
    const box = h("label", { className: "slide", title: label }, input); box.append(svg(glyph));
    return box;
  };
  $("controlPanel").append(
    h("div", { className: "control-net", id: "controlNet" }, svg(GLYPH.wifi), h("span", {}, h("b", {}, "Internet"), h("small", { id: "controlNetText" }))),
    h("div", { className: "control-toggles" }, ...TOGGLES.map(t => make(t, "toggle"))),
    slider("controlBright", "Brightness", GLYPH.sun, .25, () => settings.brightness, v => { settings.brightness = v; save(); applyScreen(); }),
    slider("controlVolume", "Voice volume", GLYPH.sound, 0, () => Number($("qualityVoiceVolume").value), v => { $("qualityVoiceVolume").value = v; actions.volume(v); }),
    h("div", { className: "control-round" }, ...ROUND.map(t => make(t, "round"))));
  $("controlPanel").querySelector("#controlVolume").onchange = () => say("Volume", { urgent: true });
}
function showControl() {
  if ($("controlPanel").hidden) return;
  for (const t of [...TOGGLES, ...ROUND]) {
    const b = $(`control${t.id}`), on = t.on();
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); b.disabled = t.usable ? !t.usable() : false;
    if (t.note) b.querySelector("small").textContent = b.disabled ? "Desktop app only" : t.note();
  }
  $("controlBright").refresh(); $("controlVolume").refresh();
}

// ---------- status bar, screen and lock ----------
function applyScreen() {
  document.body.classList.toggle("frameless", !settings.frame);
  $("dimmer").style.opacity = String((1 - settings.brightness) * .92);
  $("nightTint").hidden = !settings.nightFilter;
  if ($("tabletFrame")) $("tabletFrame").checked = settings.frame;
  if ($("tabletWallpaper")) $("tabletWallpaper").value = settings.wallpaper;
}
function paintSky() {
  const wanted = settings.wallpaper === "auto" ? timeOfDay() : settings.wallpaper;
  if (wanted === sky) return;
  sky = wanted; drawSky($("wallpaper"), wanted); $("wallpaper").classList.add("ready");
}
function showNetwork() {
  const online = navigator.onLine, b = $("statusWifi");
  b.replaceChildren(svg(online ? GLYPH.wifi : GLYPH.wifiOff)); b.classList.toggle("bad", !online);
  b.title = online ? "Online. Open control centre" : "Offline. Open control centre";
  $("controlNet").classList.toggle("on", online); $("controlNetText").textContent = online ? "Connected" : "No connection. Weather, traffic and maps cannot update.";
}
const hm = (date, zone) => date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });
/** Called every second. The clock chosen in Settings comes first, the other one after it. */
export function tickTablet(mode) {
  const now = new Date(), local = `${hm(now)} ${zoneName(now)}`, zulu = `${hm(now, "UTC")}Z`, main = mode === "LOCAL" ? local : zulu, other = mode === "LOCAL" ? zulu : local;
  $("clock").textContent = main; $("clockOther").textContent = other;
  $("statusDate").textContent = now.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  $("widgetZulu").textContent = now.toISOString().slice(11, 16); $("widgetSeconds").textContent = now.toISOString().slice(17, 19); $("widgetLocal").textContent = local;
  $("widgetDate").textContent = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  if (!$("lock").hidden) { $("lockTime").textContent = hm(now); $("lockDate").textContent = `${now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}, ${zulu}`; }
  const day = now.toDateString();
  if (day !== lastDay) { lastDay = day; for (const box of screen().querySelectorAll('.app-tile[data-page="events"] .app-icon')) box.innerHTML = appFor("events").icon(); }
  if (now.getSeconds() === 0 && !document.hidden) paintSky();
}
function lock() {
  closePanel(); leaveSwitcher();
  $("lock").hidden = false; $("lockNotices").replaceChildren(...settings.notices.slice(0, 3).map(noticeCard)); tickTablet();
  $("lockOpen").focus({ preventScroll: true });
}
function wake() { $("lock").hidden = true; }

// ---------- home screen widgets ----------
function buildWidgets() {
  const widget = (id, page, label, ...body) => h("button", { type: "button", className: "widget", id, "aria-label": label, onclick: () => actions.open(page) }, ...body);
  $("widgets").append(
    widget("widgetFlight", "overview", "Current flight"),
    h("div", { className: "widget", id: "widgetClock" }, h("div", { className: "zulu" }, h("b", { id: "widgetZulu" }), h("small", { id: "widgetSeconds" })), h("span", {}, "UTC"), h("strong", { id: "widgetLocal" }), h("span", { id: "widgetDate" })),
    widget("widgetWeather", "weather", "Weather"),
    widget("widgetSim", "monitor", "Aircraft"));
  showWeather(null); showAircraft(null); showFlight(null);
}
let flightNow = null, positionNow = null;
const rad = Math.PI / 180;
function miles(a, b) { const x = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2; return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(x))); }
export function showFlight(ofp) {
  flightNow = ofp;
  const box = $("widgetFlight");
  if (!ofp) { box.onclick = () => actions.open("flight"); return box.replaceChildren(h("span", { className: "widget-title" }, "No flight loaded"), h("p", {}, "Import your latest SimBrief plan and the route, weather and checklists fill themselves in."), h("span", { className: "widget-link" }, "Open Flight Plan")); }
  box.onclick = () => actions.open("overview");
  const place = p => p?.lat !== null && p?.lat !== undefined;
  const total = place(ofp.origin) && place(ofp.destination) ? miles(ofp.origin, ofp.destination) : 0, left = total && positionNow ? miles(positionNow, ofp.destination) : null;
  const done = left === null ? 0 : Math.max(0, Math.min(1, 1 - left / total)), at = d => d ? `${d.toISOString().slice(11, 16)}Z` : "";
  const track = h("div", { className: "track" }); track.style.setProperty("--done", `${done * 100}%`); track.append(svg(GLYPH.plane));
  box.replaceChildren(
    h("div", { className: "widget-row" }, h("span", { className: "widget-title" }, ofp.callsign || "Flight"), h("span", {}, ofp.aircraft || "")),
    h("div", { className: "leg-row" }, h("b", {}, ofp.origin.icao), track, h("b", {}, ofp.destination.icao)),
    h("div", { className: "widget-row" }, h("span", {}, at(ofp.departs) ? `Departs ${at(ofp.departs)}` : ofp.origin.name || ""), h("span", {}, left !== null ? `${nf(left)} NM to go` : ofp.distanceNm ? `${nf(ofp.distanceNm)} NM` : "")));
}
export function showWeather(report) {
  const box = $("widgetWeather");
  if (!report) return box.replaceChildren(h("span", { className: "widget-title" }, "Weather"), h("p", {}, "Shown for your departure and arrival once a flight is loaded."));
  const { icao, metar } = report;
  box.replaceChildren(h("div", { className: "widget-row" }, h("span", { className: "widget-title" }, icao), metar.category && h("span", { className: `chip ${metar.category}` }, metar.category)),
    h("b", { className: "big" }, metar.temp === null ? "—" : `${metar.temp}°`), h("span", {}, metar.wind || ""), h("span", {}, metar.qnh || ""));
}
export function showAircraft(d) {
  const box = $("widgetSim"), one = (label, value) => h("span", {}, h("small", {}, label), h("b", {}, value));
  if (!d) return box.replaceChildren(h("span", { className: "widget-title" }, "Aircraft"), h("p", {}, desktop?.simConnectConnect ? "Connect to your simulator to see it live." : "Live data needs the Windows app."));
  box.replaceChildren(h("span", { className: "widget-title" }, d.callsign || "Aircraft"),
    h("div", { className: "live" }, one("Altitude", `${nf(d.altitudeFt)} ft`), one("Speed", `${nf(d.groundSpeedKt)} kt`), one("Heading", `${String(Math.round(d.headingTrue) % 360).padStart(3, "0")}°`), one("Vertical", `${nf(d.verticalSpeedFpm)} fpm`)));
}
let homeAt = 0, lastSim = null;
export function showSim(status) {
  lastSim = status;
  const d = status.data, b = $("statusSim");
  b.classList.toggle("on", !!status.connected); b.classList.toggle("busy", status.state === "connecting"); b.classList.toggle("bad", status.state === "error");
  b.title = status.connected ? "Simulator connected" : status.message || "Simulator not connected"; b.setAttribute("aria-label", b.title);
  showControl();
  if (current || d && Date.now() - homeAt < 500) return; // the home screen is redrawn twice a second at most, and only when seen
  homeAt = Date.now(); positionNow = d ? { lat: d.latitude, lon: d.longitude } : null;
  showAircraft(d); if (flightNow) showFlight(flightNow);
}

// ---------- settings app ----------
const PANES = { Appearance: ["#3b93ff", GLYPH.sun], "Your data": ["#8e959e", GLYPH.frame], "Event notifications": ["#e0453c", GLYPH.bell], "Controller zones": ["#1c9c5b", GLYPH.tower], "Flight quality notifications": ["#f08a24", GLYPH.sound], "App version": ["#5d6670", GLYPH.gear], Integrations: ["#12a5b2", GLYPH.wifi], "VATSIM account events": ["#6a4fe0", GLYPH.chat] };
/** Splits the Settings page into a list and one open pane, as settings are on a tablet. */
function buildSettings() {
  const page = $("page-settings"), cards = [...page.querySelectorAll(":scope > article")];
  const list = h("nav", { className: "settings-list", "aria-label": "Settings" }), detail = h("div", { className: "settings-detail" });
  const choose = index => cards.forEach((card, i) => { card.hidden = i !== index; list.children[i].classList.toggle("active", i === index); list.children[i].setAttribute("aria-current", String(i === index)); });
  cards.forEach((card, i) => {
    const name = card.querySelector("h2").textContent, [colour, glyph] = PANES[name] || ["#5d6670", GLYPH.gear], mark = svg(glyph);
    mark.style.background = colour; card.dataset.pane = name;
    list.append(h("button", { type: "button", onclick: () => choose(i) }, mark, h("span", {}, name)));
    detail.append(card);
  });
  list.append(h("button", { type: "button", onclick: () => actions.open("account") }, (() => { const s = icon(appFor("account")); s.classList.add("small"); return s; })(), h("span", {}, "Account")));
  page.classList.add("split"); page.append(list, detail); choose(0);
}

/** Runs last, when every page is ready. */
export function startTablet(callbacks) {
  actions = callbacks;
  $("homeButton").onclick = $("homeBar").onclick = pressHome;
  $("switcher").onclick = () => { leaveSwitcher(); if (current) actions.open(current); };
  initSplit(); initGestures();
  screen().addEventListener("pointerdown", event => { if (!$("splitPick").hidden && !event.target.closest(".split-pick, .multitask")) $("splitPick").hidden = true; }, true);
  $("panels").onclick = event => { if (event.target === $("panels")) closePanel(); };
  $("noticeClear").onclick = () => { settings.notices = []; settings.unread = 0; save(); showNotices(); };
  $("lockOpen").onclick = wake;
  $("tabletFrame").onchange = event => { settings.frame = event.target.checked; save(); applyScreen(); };
  $("tabletWallpaper").onchange = event => { settings.wallpaper = event.target.value; save(); paintSky(); };
  document.addEventListener("efb-notify", event => receive(event.detail));
  document.addEventListener("keydown", event => { if (event.key === "Escape") { if (!$("panels").hidden) closePanel(); else if (screen().classList.contains("switching")) $("switcher").click(); } });
  window.addEventListener("online", showNetwork); window.addEventListener("offline", showNetwork);
  window.addEventListener("resize", leaveSwitcher);
  document.addEventListener("fullscreenchange", showControl);
  // The account pages are their own documents, shown in the Account app.
  window.addEventListener("message", event => { if (event.source === $("accountFrame").contentWindow && event.data === "efb-signed-out") { sessionStorage.removeItem("flightdeck.auth.gate"); location.href = "auth.html"; } });
  applyScreen(); showNetwork(); showNotices();
  requestAnimationFrame(() => setTimeout(paintSky));
}
