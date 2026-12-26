import airports from "./data/airports.js";

const airportRows = Object.entries(airports).map(([icao, data]) => ({
  icao, name: data?.[2] || "Airport", region: String(data?.[3] || "").replaceAll("_", " "),
})).filter(a => /^[A-Z]{4}$/.test(a.icao));\n\n// Keep keystroke filtering scoped to likely airport matches instead of scanning the\n// full 20k+ airport dataset on every input event.\nconst airportIndex = new Map();\nfor (const airport of airportRows) {\n  for (const key of [airport.icao[0], airport.name[0]?.toUpperCase(), airport.region[0]?.toUpperCase()]) {\n    if (!key) continue;\n    if (!airportIndex.has(key)) airportIndex.set(key, new Set());\n    airportIndex.get(key).add(airport);\n  }\n}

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
    const results = query => {
      const q = query.trim().toUpperCase();
      if (!q) return [];
      const pool = airportIndex.get(q[0]) || new Set();\n      return [...pool].filter(a => a.icao.startsWith(q) || a.name.toUpperCase().startsWith(q) || a.region.toUpperCase().startsWith(q) || a.name.toUpperCase().split(/\\s+/).some(word => word.startsWith(q)))
        .sort((a,b) => (a.icao.startsWith(q) ? 0 : 1) - (b.icao.startsWith(q) ? 0 : 1))
        .slice(0, 7);
    };
    const choose = airport => {
      input.value = airport.icao;
      input.dispatchEvent(new Event("input", {bubbles:true}));
      input.dispatchEvent(new Event("change", {bubbles:true}));
      close();
      if (input.id === "wxIcao") input.form?.requestSubmit();
    };
    const render = () => {
      const q = input.value.trim();
      if (q.length < 1) { close(); return; }
      const matches = results(q);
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
      if (/^[A-Z]{4}$/.test(code)) { clearTimeout(timer); runSearch(true); }
      else { render(); input.focus(); }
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
