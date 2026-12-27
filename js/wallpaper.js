// The view from cruising altitude, drawn once and again when the time of day changes.
const SKIES = {
  dawn:  { top: [38, 62, 112], mid: [122, 140, 178], low: [250, 190, 150], sun: [255, 214, 168], cloudLight: [246, 206, 190], cloudDark: [92, 96, 134], sunX: .74, glow: .9 },
  day:   { top: [14, 62, 134], mid: [58, 128, 200], low: [186, 220, 240], sun: [255, 252, 238], cloudLight: [250, 252, 255], cloudDark: [138, 170, 204], sunX: .3, glow: .35 },
  dusk:  { top: [18, 26, 62], mid: [82, 66, 116], low: [244, 134, 82], sun: [255, 196, 128], cloudLight: [226, 138, 116], cloudDark: [44, 40, 76], sunX: .28, glow: 1 },
  night: { top: [3, 6, 16], mid: [9, 16, 36], low: [28, 42, 74], sun: [80, 104, 150], cloudLight: [48, 62, 96], cloudDark: [8, 12, 26], sunX: .7, glow: .25 }
};
export function timeOfDay(date = new Date()) {
  const h = date.getHours() + date.getMinutes() / 60;
  return h < 5 || h >= 19.5 ? "night" : h < 7.5 ? "dawn" : h < 17 ? "day" : "dusk";
}
// Smooth noise from a fixed table, so the clouds are the same each time.
const TABLE = (() => { let s = 7; return Float32Array.from({ length: 65536 }, () => (s = (s * 16807) % 2147483647) / 2147483647); })();
function noise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const at = (a, b) => TABLE[((b & 255) << 8) | (a & 255)];
  const a = at(xi, yi), b = at(xi, yi + 1);
  return a + (at(xi + 1, yi) - a) * u + (b + (at(xi + 1, yi + 1) - b) * u - (a + (at(xi + 1, yi) - a) * u)) * v;
}
const clouds = (x, y, octaves) => { let sum = 0, amp = .5; for (let i = 0; i < octaves; i++) { sum += noise(x, y) * amp; x = x * 2.03 + 17; y = y * 2.03 + 9; amp *= .5; } return sum; };
const mix = (a, b, t) => a + (b - a) * t, clamp = v => (v < 0 ? 0 : v > 1 ? 1 : v);

export function drawSky(canvas, name = timeOfDay()) {
  const W = canvas.width = 1280, H = canvas.height = 820, g = canvas.getContext("2d"), image = g.createImageData(W, H), p = image.data, s = SKIES[name];
  const horizon = H * .57, sunX = W * s.sunX, sunY = horizon - (name === "day" ? H * .42 : H * .015);
  for (let y = 0; y < H; y++) {
    const up = clamp((horizon - y) / horizon), below = (y - horizon) / (H - horizon);
    for (let x = 0; x < W; x++) {
      const d = Math.hypot(x - sunX, (y - sunY) * 1.5) / W, light = Math.exp(-d * 5.500) * s.glow + Math.exp(-d * 34) * (name === "night" ? 0 : .9);
      const c = [0, 0, 0];
      const t = up ** .62;
      for (let k = 0; k < 3; k++) c[k] = t < .5 ? mix(s.low[k], s.mid[k], t * 2) : mix(s.mid[k], s.top[k], t * 2 - 1);
      if (y < horizon) {
        if (name === "night" && up > .1) { const star = TABLE[(x * 7919 + y * 104729) & 65535]; if (star > .9993) { const b = 90 + 165 * TABLE[(x * 31 + y * 17) & 65535]; c[0] += b; c[1] += b; c[2] += b; } }
        // Thin high cloud streaks.
        const streak = clamp((clouds(x / 420, y / 34 + 40, 4) - .53) * 3.200) * clamp(up * 4) * clamp(1.300 - up) * .5;
        for (let k = 0; k < 3; k++) c[k] = mix(c[k], s.cloudLight[k], streak);
      } else {
        // A cloud deck in perspective: nearer means larger.
        const depth = 1 / (below * 1.900 + .035), px = (x - W / 2) / W * depth * 11, py = depth * 4.200;
        const octaves = below < .06 ? 3 : 7, density = clouds(px + 60, py + 20, octaves), lit = clouds(px + 60 + (sunX > W / 2 ? .2 : -.2), py + 20 + .16, octaves);
        const cover = clamp((density - .38) * 5), shade = clamp(.52 + (density - lit) * 5.500 + (density - .5) * .7), haze = Math.exp(-below * 9);
        for (let k = 0; k < 3; k++) {
          const gap = mix(s.cloudDark[k] * .5, s.mid[k] * .5, .35), top = mix(s.cloudDark[k], s.cloudLight[k], shade);
          c[k] = mix(mix(gap, top, cover), s.low[k], haze);
        }
      }
      // Darker towards the bottom, so names under the icons stay readable.
      const shadeDown = y < horizon ? 1 : 1 - .3 * clamp(below * 1.600);
      const i = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) p[i + k] = (c[k] + (s.sun[k] - c[k]) * clamp(light)) * shadeDown + (TABLE[(x * 13 + y * 7) & 65535] - .5) * 3;
      p[i + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  return name;
}
