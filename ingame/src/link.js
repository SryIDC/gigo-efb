// The link to Flight EFB on the PC. Keeps trying, so either side can be started first.
const WAIT_MS = 45000;
export function createLink({ version, onState, onStatus }) {
  let socket = null, open = false, tries = 0, serial = 0, timer = 0;
  const waiting = new Map(), known = {};
  /** After a new connection the PC sends everything again. Only what is different is passed on. */
  const take = (key, value) => { const text = JSON.stringify(value); if (known[key] === text) return; known[key] = text; onState(key, value); };
  const config = () => window.FLIGHT_EFB_LINK || { port: 38742, token: "" };
  function connect() {
    clearTimeout(timer);
    const { port, token } = config();
    let s;
    try { s = new WebSocket(`ws://127.0.0.1:${port}/game${token ? `?token=${token}` : ""}`); } catch (e) { return again(); }
    socket = s;
    s.onopen = () => { if (socket !== s) return; open = true; tries = 0; s.send(JSON.stringify({ t: "hello", version })); onStatus(true); };
    s.onmessage = event => {
      let m; try { m = JSON.parse(event.data); } catch (e) { return; }
      if (m.t === "welcome") { for (const key of Object.keys(m.state || {})) take(key, m.state[key]); }
      else if (m.t === "set") take(m.key, m.value);
      else if (m.t === "answer") { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); clearTimeout(w.timer); if (m.error) w.fail(new Error(m.error)); else w.done(m.data); } }
    };
    s.onclose = s.onerror = () => { if (socket !== s) return; socket = null; const was = open; open = false; delete known.controller; for (const w of waiting.values()) { clearTimeout(w.timer); w.fail(new Error("The PC app was closed.")); } waiting.clear(); if (was) onStatus(false); again(); };
  }
  function again() { timer = setTimeout(connect, Math.min(15000, 1500 * Math.pow(1.6, tries++))); }
  const send = message => { if (open && socket && socket.readyState === 1) { socket.send(JSON.stringify(message)); return true; } return false; };
  return {
    connect, send, get open() { return open; },
    ask(name, args) {
      return new Promise((done, fail) => {
        const id = ++serial;
        if (!send({ t: "ask", id, name, args })) return fail(new Error("Open Flight EFB on your PC for this."));
        waiting.set(id, { done, fail, timer: setTimeout(() => { waiting.delete(id); fail(new Error("The PC app did not answer in time.")); }, WAIT_MS) });
      });
    },
    act(name, args) { return this.ask("do", { name, args }); }
  };
}
