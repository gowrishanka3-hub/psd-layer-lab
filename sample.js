// Builds a small practice PSD from scratch, with real pixels in every layer.
// (The pixels and merged picture are there for the next stages.)
function makeSample({ big = false, layersInBlock = false } = {}) {
  const W = 240, H = 160;
  const u8 = (n) => [n & 255], u16 = (n) => [(n >> 8) & 255, n & 255];
  const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const len = (n) => (big ? [...u32(0), ...u32(n)] : u32(n));
  const text = (s) => [...s].map((c) => c.charCodeAt(0));
  const join = (parts) => { const out = []; for (const p of parts) for (const b of p) out.push(b); return out; };

  // PackBits: runs of the same byte are stored once with a count.
  function pack(row) {
    const out = [];
    for (let i = 0; i < row.length;) {
      let run = 1;
      while (run < 128 && i + run < row.length && row[i + run] === row[i]) run++;
      if (run > 1) { out.push(257 - run, row[i]); i += run; continue; }
      let n = 1;
      while (n < 128 && i + n < row.length && row[i + n] !== row[i + n + 1]) n++;
      out.push(n - 1, ...row.slice(i, i + n));
      i += n;
    }
    return out;
  }
  const packRows = (value, w, h) => Array.from({ length: h }, (_, y) => pack(Array.from({ length: w }, (_, x) => value(x, y))));
  const counts = (rows) => join(rows.map((r) => (big ? u32(r.length) : u16(r.length))));

  const circle = (r) => (x, y) => (x + 0.5 - r) ** 2 + (y + 0.5 - r) ** 2 <= r * r;
  const all = () => true;
  // Bottom layer first, the way the file stores them.
  const layers = [
    { name: "Background", x: 0, y: 0, w: W, h: H, inside: all, color: (x, y) => [90 + (y >> 1), 150 + (y >> 1), 220] },
    { name: "Hill", x: 0, y: 105, w: W, h: 55, inside: (x, y) => y > 25 - 25 * Math.sin((x / W) * Math.PI), color: () => [86, 160, 84] },
    // Clipped to the hill, and faded by a round mask.
    { name: "Sunlight", x: 0, y: 100, w: W, h: 60, inside: all, color: (x) => [255, 240, 40 + (x >> 1)], blend: "over", opacity: 230,
      clipped: true, mask: { x: 80, y: 90, w: 140, h: 70, value: (x, y) => Math.max(0, Math.round(255 - Math.hypot(x - 70, y - 35) * 3.6)) } },
    { name: "</Layer group>", marker: 3 },
    { name: "Sun", x: 150, y: 15, w: 60, h: 60, inside: circle(30), color: () => [255, 205, 70] },
    { name: "Glow", x: 135, y: 0, w: 90, h: 90, inside: circle(45), color: () => [255, 190, 90], blend: "scrn", opacity: 128 },
    { name: "Sky", marker: 1, blend: "pass" },
    { name: "Shadow", x: 20, y: 120, w: 110, h: 24, inside: all, color: () => [120, 120, 150], blend: "mul ", opacity: 204 },
    { name: "Secret café ☕", x: -15, y: 60, w: 70, h: 40, inside: all, color: () => [200, 40, 120], hidden: true },
  ];

  const records = [], pixels = [];
  for (const l of layers) {
    const { x = 0, y = 0, w = 0, h = 0 } = l;
    const ids = l.mask ? [-1, 0, 1, 2, -2] : [-1, 0, 1, 2];
    const data = ids.map((id) => {
      if (!w) return u16(0);
      const m = l.mask;
      const rows = id === -2 ? packRows(m.value, m.w, m.h) : packRows((px, py) => (id < 0 ? (l.inside(px, py) ? 255 : 0) : l.color(px, py)[id]), w, h);
      return join([u16(1), counts(rows), ...rows]);
    });
    const plain = [...l.name].map((c) => (c.charCodeAt(0) < 128 ? c : "?")).join("");
    const short = [...u8(plain.length), ...text(plain)];
    while (short.length % 4) short.push(0);
    const units = Array.from({ length: l.name.length }, (_, i) => u16(l.name.charCodeAt(i))).flat();
    const full = [...u32(l.name.length), ...units];
    while (full.length % 4) full.push(0);
    const maskInfo = l.mask ? [...u32(20), ...u32(l.mask.y), ...u32(l.mask.x), ...u32(l.mask.y + l.mask.h), ...u32(l.mask.x + l.mask.w), 0, 0, 0, 0] : u32(0);
    const extra = join([maskInfo, u32(0), short, text("8BIMluni"), u32(full.length), full,
      l.marker ? [...text("8BIMlsct"), ...u32(12), ...u32(l.marker), ...text("8BIM"), ...text(l.blend || "norm")] : []]);
    records.push(join([u32(y), u32(x), u32(y + h), u32(x + w), u16(ids.length),
      ...ids.map((id, i) => [...u16(id), ...len(data[i].length)]),
      text("8BIM"), text(l.blend || "norm"), u8(l.opacity ?? 255), u8(l.clipped ? 1 : 0), u8(l.hidden ? 2 : 0), u8(0), u32(extra.length), extra]));
    pixels.push(...data);
  }

  // The merged picture: each visible layer blended onto the ones below.
  const picture = Array.from({ length: H }, () => Array.from({ length: W }, () => [255, 255, 255]));
  const mix = { "mul ": (a, b) => (a * b) / 255, scrn: (a, b) => a + b - (a * b) / 255,
    over: (a, b) => (a < 127.5 ? (2 * a * b) / 255 : 255 - (2 * (255 - a) * (255 - b)) / 255) };
  const hill = layers[1], m = (l, x, y) => (x >= l.x && y >= l.y && x < l.x + l.w && y < l.y + l.h ? l.value(x - l.x, y - l.y) / 255 : 0);
  for (const l of layers) {
    if (!l.w || l.hidden) continue;
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
      if (!l.inside(x, y)) continue;
      if (l.clipped && !(l.y + y >= hill.y && hill.inside(l.x + x - hill.x, l.y + y - hill.y))) continue;
      const under = picture[l.y + y][l.x + x], over = l.color(x, y), k = ((l.opacity ?? 255) / 255) * (l.mask ? m(l.mask, l.x + x, l.y + y) : 1);
      for (let c = 0; c < 3; c++) under[c] = Math.round(under[c] * (1 - k) + (mix[l.blend] ? mix[l.blend](under[c], over[c]) : over[c]) * k);
    }
  }
  const merged = [0, 1, 2].flatMap((c) => packRows((x, y) => picture[y][x][c], W, H));

  const info = join([u16(layers.length), ...records, ...pixels]);
  while (info.length % 4) info.push(0);
  const section = layersInBlock
    ? join([len(0), u32(0), text("8BIMLr16"), len(info.length), info])
    : join([len(info.length), info, u32(0)]);
  return new Uint8Array(join([
    text("8BPS"), u16(big ? 2 : 1), [0, 0, 0, 0, 0, 0], u16(3), u32(H), u32(W), u16(8), u16(3),
    u32(0), u32(0), len(section.length), section, u16(1), counts(merged), ...merged,
  ]));
}

if (typeof module !== "undefined") module.exports = { makeSample };
