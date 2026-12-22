// Saves a document from the editor as a layered PSD (RGB, 8-bit).
// This is psd.js and pixels.js in reverse.
if (typeof require !== "undefined") Object.assign(globalThis, require("./psd.js"), require("./blend.js"));

const bytes16 = (n) => [(n >> 8) & 255, n & 255];
const bytes32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const letters = (s) => [...s].map((c) => c.charCodeAt(0));

// Joins lists of bytes into one.
function joinBytes(...parts) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// PackBits: three or more equal bytes become a repeat; the rest are copied.
function packRow(row, start, end, out, at) {
  const repeats = (i) => i + 2 < end && row[i] === row[i + 1] && row[i] === row[i + 2];
  for (let i = start; i < end;) {
    let n = 1;
    if (repeats(i)) {
      while (n < 128 && i + n < end && row[i + n] === row[i]) n++;
      out[at++] = 257 - n;
      out[at++] = row[i];
    } else {
      while (n < 128 && i + n < end && !repeats(i + n)) n++;
      out[at++] = n - 1;
      for (let k = 0; k < n; k++) out[at++] = row[i + k];
    }
    i += n;
  }
  return at;
}

// One or more gray pictures: the packing type, every row's length, the rows.
function packPlanes(planes, width, height) {
  const rows = planes.length * height, head = new Uint8Array(2 + rows * 2);
  const body = new Uint8Array(rows * (width + Math.ceil(width / 128)));
  head[1] = 1; // PackBits
  let at = 0, row = 0;
  for (const plane of planes)
    for (let y = 0; y < height; y++, row++) {
      const end = packRow(plane, y * width, (y + 1) * width, body, at);
      head.set(bytes16(end - at), 2 + row * 2);
      at = end;
    }
  return joinBytes(head, body.subarray(0, at));
}

function plane(rgba, offset) {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4 + offset];
  return out;
}

const block = (key, data) => joinBytes(letters("8BIM" + key), bytes32(data.length), data);

function layerName(name) {
  // The short name only allows simple letters; the full one allows anything.
  const short = letters([...name].map((c) => (/[ -~]/.test(c) ? c : "?")).join("").slice(0, 255));
  const pascal = [short.length, ...short];
  while (pascal.length % 4) pascal.push(0);
  const full = [...bytes32(name.length)];
  for (let i = 0; i < name.length; i++) full.push(...bytes16(name.charCodeAt(i)));
  while (full.length % 4) full.push(0);
  return { pascal, full: block("luni", full) };
}

function writeLayer(layer) {
  const { art, maskArt: mask } = layer;
  const box = art ? [layer.top, layer.left, layer.bottom, layer.right] : [0, 0, 0, 0];
  const channels = [[-1, 3], [0, 0], [1, 1], [2, 2]].map(([id, offset]) =>
    ({ id, data: art ? packPlanes([plane(art.rgba, offset)], art.width, art.height) : [0, 0] }));
  let maskInfo = bytes32(0);
  if (mask) {
    const width = mask.right - mask.left, height = mask.bottom - mask.top;
    channels.push({ id: -2, data: width > 0 && height > 0 ? packPlanes([mask.pixels], width, height) : [0, 0] });
    maskInfo = [...bytes32(20), ...[mask.top, mask.left, mask.bottom, mask.right].flatMap(bytes32), mask.outside, 0, 0, 0];
  }
  const { pascal, full } = layerName(layer.name), blocks = [full];
  if ((layer.fill ?? 255) !== 255) blocks.push(block("iOpa", [layer.fill, 0, 0, 0]));
  const marker = { folder: 1, "folder end": 3 }[layer.kind];
  if (marker) blocks.push(block("lsct", [...bytes32(marker), ...letters("8BIM" + layer.blend)]));
  const extra = joinBytes(maskInfo, bytes32(0), pascal, ...blocks);
  const record = joinBytes(box.flatMap(bytes32), bytes16(channels.length),
    channels.flatMap((c) => [...bytes16(c.id), ...bytes32(c.data.length)]),
    letters("8BIM" + layer.blend), [layer.opacity, layer.clipped ? 1 : 0, layer.visible ? 0 : 2, 0], bytes32(extra.length), extra);
  return { record, pixels: channels.map((c) => c.data) };
}

// The file lists layers bottom first, with a marker under each folder.
function storedOrder(layers) {
  const out = [], open = [];
  const close = (depth) => { while (open.length && open.at(-1) >= depth) { open.pop(); out.push({ name: "</Layer group>", kind: "folder end", blend: "norm", opacity: 255, visible: true }); } };
  for (const layer of layers) {
    close(layer.depth);
    out.push(layer);
    if (layer.kind === "folder") open.push(layer.depth);
  }
  close(0);
  return out.reverse();
}

function writePsd(doc) {
  const { width, height } = doc.header;
  if (width > 30000 || height > 30000) throw new PsdError("A PSD can't be more than 30,000 pixels wide or tall.");
  const stored = storedOrder(doc.layers).map(writeLayer);

  // The finished picture. See-through areas are saved as if on white paper.
  const picture = stackLayers(doc), alpha = plane(picture, 3), seeThrough = alpha.some((a) => a < 255);
  for (let i = 0; i < alpha.length; i++)
    if (alpha[i] < 255) for (let c = 0; c < 3; c++) picture[i * 4 + c] = Math.round((picture[i * 4 + c] * alpha[i]) / 255 + 255 - alpha[i]);
  const planes = [0, 1, 2].map((c) => plane(picture, c));
  if (seeThrough) planes.push(alpha);

  let info = joinBytes(bytes16(seeThrough ? -stored.length : stored.length), ...stored.map((s) => s.record), ...stored.flatMap((s) => s.pixels));
  if (info.length % 4) info = joinBytes(info, new Uint8Array(4 - (info.length % 4)));
  // Resource 1057 says that the finished picture is real, and who wrote it.
  const text = (s) => [...bytes32(s.length), ...[...s].flatMap((c) => [0, c.charCodeAt(0)])];
  const version = [...bytes32(1), 1, ...text("Layer editor"), ...text("Layer editor"), ...bytes32(1)];
  const resources = joinBytes(letters("8BIM"), bytes16(1057), [0, 0], bytes32(version.length), version, version.length % 2 ? [0] : []);

  return joinBytes(letters("8BPS"), bytes16(1), [0, 0, 0, 0, 0, 0], bytes16(planes.length), bytes32(height), bytes32(width), bytes16(8), bytes16(3),
    bytes32(0), bytes32(resources.length), resources, bytes32(info.length + 8), bytes32(info.length), info, bytes32(0),
    packPlanes(planes, width, height));
}

// Things a document has that won't be in the saved file.
function lostWhenSaved({ layers }) {
  const lost = new Set(layers.flatMap((l) => [...(l.notDrawn || [])]));
  if (layers.some((l) => l.mask?.off)) lost.add("switched-off masks");
  if (layers.some((l) => l.problem)) lost.add("layers that couldn't be read");
  return [...lost];
}

if (typeof module !== "undefined") module.exports = { writePsd, packRow, lostWhenSaved };
