// What the shared modules use and the game's 2016 browser does not have.
const add = (target, name, value) => { if (!target[name]) Object.defineProperty(target, name, { value, configurable: true, writable: true }); };
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
add(Object, "entries", o => Object.keys(o).map(k => [k, o[k]]));
add(Object, "values", o => Object.keys(o).map(k => o[k]));
add(Object, "fromEntries", list => { const o = {}; for (const [k, v] of list) o[k] = v; return o; });
add(Object, "hasOwn", has);
for (const P of [Array.prototype, String.prototype]) add(P, "at", function (i) { return this[i < 0 ? this.length + i : i]; });
add(Array.prototype, "includes", function (v, from) { return this.indexOf(v, from) >= 0 || (v !== v && this.some(x => x !== x)); });
add(Array.prototype, "flat", function (depth) { const d = depth === undefined ? 1 : depth, out = []; for (const v of this) if (Array.isArray(v) && d > 0) for (const x of v.flat(d - 1)) out.push(x); else out.push(v); return out; });
add(Array.prototype, "flatMap", function (f, self) { return this.map(f, self).flat(); });
add(Array.prototype, "findLast", function (f) { for (let i = this.length - 1; i >= 0; i--) if (f(this[i], i, this)) return this[i]; return undefined; });
add(Array.prototype, "findLastIndex", function (f) { for (let i = this.length - 1; i >= 0; i--) if (f(this[i], i, this)) return i; return -1; });
const padding = (s, n, fill) => { let out = ""; const f = fill === undefined ? " " : String(fill); while (out.length < n - s.length) out += f; return out.slice(0, Math.max(0, n - s.length)); };
add(String.prototype, "padStart", function (n, fill) { return padding(String(this), n, fill) + this; });
add(String.prototype, "padEnd", function (n, fill) { return this + padding(String(this), n, fill); });
add(String.prototype, "replaceAll", function (a, b) { return a instanceof RegExp ? this.replace(a, b) : this.split(a).join(typeof b === "function" ? b(a) : b); });
add(String.prototype, "matchAll", function (re) { const out = [], r = new RegExp(re.source, re.flags); let m; while ((m = r.exec(this))) { out.push(m); if (m[0] === "") r.lastIndex++; } return out; });
