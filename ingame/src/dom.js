// Small element builder. Text goes in as text, never as HTML.
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const key of Object.keys(props || {})) {
    const v = props[key];
    if (v === undefined || v === null || v === false) continue;
    if (key === "class") node.className = v; else if (key.slice(0, 2) === "on") node.addEventListener(key.slice(2), v); else if (key.indexOf("-") > 0) node.setAttribute(key, v); else node[key] = v;
  }
  fill(node, children, true);
  return node;
}
export function fill(node, children, keep) {
  if (!keep) while (node.firstChild) node.removeChild(node.firstChild);
  for (const c of [].concat(...[].concat(children))) if (c !== null && c !== undefined && c !== false) node.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  return node;
}
/** A fixed drawing from this package. */
export function drawing(svg, className) { const s = h("span", { class: className }); s.innerHTML = svg; return s; }
export const set = (node, value) => { const v = String(value); if (node.textContent !== v) node.textContent = v; };
export const show = (node, on) => { const v = on ? "" : "none"; if (node.style.display !== v) node.style.display = v; };
export const nf = (n, digits) => { if (typeof n !== "number" || !isFinite(n)) return "—"; const [a, b] = n.toFixed(digits || 0).split("."); return a.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (b ? `.${b}` : ""); };
export const deg = n => (typeof n === "number" && isFinite(n) ? `${String((Math.round(n) % 360 + 360) % 360 || 360).padStart(3, "0")}°` : "—");

let field = 0;
/** A text box that takes the keyboard away from the simulator while it is being typed in. */
export function textField(props) {
  const id = `flight-efb-${++field}`, node = h("input", { id, type: "text", autocomplete: "off", spellcheck: false, ...props });
  const engine = window.Coherent, away = () => node.blur();
  let typing = false;
  node.addEventListener("focus", () => { if (typing) return; typing = true; try { engine.trigger("FOCUS_INPUT_FIELD", id, "", "", "", false); engine.on("mousePressOutsideView", away); } catch (e) { /* not in the game */ } });
  node.addEventListener("focusout", () => { if (!typing) return; typing = false; try { engine.trigger("UNFOCUS_INPUT_FIELD", id); engine.off("mousePressOutsideView", away); } catch (e) { /* not in the game */ } });
  node.addEventListener("keydown", e => { if (e.keyCode === 13) { node.blur(); if (props.onenter) props.onenter(); } e.stopPropagation(); });
  return node;
}
