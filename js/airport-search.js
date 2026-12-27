import { loadAirports } from "./ui.js";

// First letter of the code and of each word in the name and region, to the airports that have it.
// Built the first time an airport field is used.
let indexTask = null;
function airportIndex() {
  indexTask ??= loadAirports().then(airports => {
    const index = new Map();
    for (const [icao, data] of Object.entries(airports)) {
      if (!/^[A-Z]{4}$/.test(icao)) continue;
      const name = data?.[2] || "Airport", region = String(data?.[3] || "").replaceAll("_", " ");
      const words = `${name} ${region}`.toUpperCase().split(/[\s/.,()-]+/).filter(Boolean);
      const airport = { icao, name, region, words };
      for (const key of new Set([icao[0], ...words.map(w => w[0])])) {
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(airport);
      }
    }
    return index;
  }).catch(error => { indexTask = null; throw error; });
  return indexTask;
}

export function initAirportSearch() {
  document.querySelectorAll("input.icao").forEach(input => {
    if (input.dataset.airportSearchReady) return;
    input.dataset.airportSearchReady = "true";
    input.autocomplete = "off";
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    const wrap = document.createElement("div");
    wrap.className = "icao-search-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.append(input);
    const search = document.createElement("button");
    search.type = "button"; search.className = "icao-search-btn";
    search.title = "Search airport"; search.setAttribute("aria-label", "Search airport");
    search.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"></circle><path d="m16 16 5 5"></path></svg>';
    wrap.append(search);
    const list = document.createElement("div");
    list.className = "airport-suggestions"; list.hidden = true;
    list.setAttribute("role", "listbox");
    wrap.append(list);
    let active = -1, timer = 0, lastAutoSearch = "";

    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
    const results = async query => {
      const q = query.trim().toUpperCase();
      const pool = (await airportIndex()).get(q[0]) || [];
      const rank = a => (a.icao.startsWith(q) ? 0 : a.words[0].startsWith(q) ? 1 : 2);
      return pool.filter(a => a.icao.startsWith(q) || a.words.some(word => word.startsWith(q))).sort((a, b) => rank(a) - rank(b)).slice(0, 7);
    };
    const choose = airport => {
      input.value = airport.icao;
      input.dispatchEvent(new Event("input", {bubbles:true}));
      // This is the search, so the one the typing delay would start is not needed.
      clearTimeout(timer); lastAutoSearch = airport.icao;
      input.dispatchEvent(new Event("change", {bubbles:true}));
      close();
      if (input.id === "wxIcao") input.form?.requestSubmit();
    };
    const render = async () => {
      const q = input.value.trim();
      if (q.length < 1) { close(); return; }
      let matches;
      try { matches = await results(q); } catch { return; }
      if (input.value.trim() !== q || document.activeElement !== input) return; // typed on, or left the field
      active = -1;
      list.replaceChildren();
      if (!matches.length) {
        const empty = document.createElement("div"); empty.className = "airport-search-status"; empty.textContent = "No matching airport found"; list.append(empty);
      } else matches.forEach((airport, i) => {
        const row = document.createElement("button"); row.type = "button"; row.className = "airport-suggestion"; row.role = "option"; row.setAttribute("aria-selected", String(i === active));
        const code = document.createElement("span"); code.className = "airport-suggestion-code"; code.textContent = airport.icao;
        const details = document.createElement("span"); details.className = "airport-suggestion-details";
        const name = document.createElement("span"); name.className = "airport-suggestion-name"; name.textContent = airport.name;
        const meta = document.createElement("span"); meta.className = "airport-suggestion-meta"; meta.textContent = airport.region || "Airport";
        details.append(name,meta); row.append(code,details);
        row.addEventListener("mousedown", e => e.preventDefault());
        row.addEventListener("click", () => choose(airport)); list.append(row);
      });
      list.hidden = false; input.setAttribute("aria-expanded", "true");
    };
    const runSearch = () => {
      const code = input.value.trim().toUpperCase();
      if (!/^[A-Z]{4}$/.test(code) || lastAutoSearch === code) return;
      lastAutoSearch = code;
      if (input.id === "taxiAirport") input.dispatchEvent(new Event("change", {bubbles:true}));
      if (input.id === "wxIcao") input.form?.requestSubmit();
    };
    input.addEventListener("input", () => {
      input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0,4);
      lastAutoSearch = "";
      render();
      clearTimeout(timer);
      if (/^[A-Z]{4}$/.test(input.value)) timer = setTimeout(runSearch, 500);
    });
    search.addEventListener("click", () => {
      const code = input.value.trim().toUpperCase();
      if (/^[A-Z]{4}$/.test(code)) { clearTimeout(timer); runSearch(); }
      else { input.focus(); render(); }
    });
    input.addEventListener("keydown", e => {
      const rows = [...list.querySelectorAll(".airport-suggestion")];
      if (e.key === "ArrowDown" && rows.length) { e.preventDefault(); active = Math.min(active + 1, rows.length - 1); rows.forEach((r,i)=>r.setAttribute("aria-selected",String(i===active))); }
      else if (e.key === "ArrowUp" && rows.length) { e.preventDefault(); active = Math.max(active - 1, 0); rows.forEach((r,i)=>r.setAttribute("aria-selected",String(i===active))); }
      else if (e.key === "Enter" && active >= 0 && rows[active]) { e.preventDefault(); rows[active].click(); }
      else if (e.key === "Escape") close();
    });
    input.addEventListener("blur", () => setTimeout(close, 120));
    input.addEventListener("focus", () => { if (input.value) render(); });
  });
}
