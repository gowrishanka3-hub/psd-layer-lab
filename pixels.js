// Unpacks a layer's pixels. Each layer stores its channels (red, green, blue,
// transparency) as separate gray pictures, and each can be packed differently.
if (typeof require !== "undefined") Object.assign(globalThis, require("./psd.js"));

const PACKING = { 0: "not packed", 1: "PackBits", 2: "ZIP", 3: "ZIP with prediction" };
const MAX_PIXELS = 100e6; // more than this could freeze the browser

// PackBits: a count byte, then data.
//   0 to 127:   copy the next (count + 1) bytes as they are
//   129 to 255: repeat the next byte (257 - count) times
//   128:        do nothing
function* packBitsSteps(row) {
  for (let i = 0; i < row.length;) {
    const start = i, count = row[i++];
    if (count === 128) continue;
    if (count < 128) { yield { start, end: i + count + 1, copy: true, times: count + 1 }; i += count + 1; }
    else { yield { start, end: i + 1, copy: false, times: 257 - count }; i++; }
  }
}

function unpackRow(row, out, at, size) {
  const end = at + size;
  for (const step of packBitsSteps(row)) {
    if (step.end > row.length || at + step.times > end) throw new PsdError("A row of packed pixels is damaged.");
    if (step.copy) out.set(row.subarray(step.start + 1, step.end), at);
    else out.fill(row[step.start + 1], at, at + step.times);
    at += step.times;
  }
  if (at !== end) throw new PsdError("A row of packed pixels is too short.");
}

// ZIP: the browser can already undo this one. Stops once it has enough.
async function unzip(data, size) {
  const out = new Uint8Array(size);
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let at = 0;
  try {
    while (at < size) {
      const { done, value } = await reader.read();
      if (done) break;
      out.set(value.subarray(0, size - at), at);
      at += value.length;
    }
  } catch { /* reported below */ }
  reader.cancel().catch(() => {});
  if (at < size) throw new PsdError("The zipped pixels are damaged.");
  return out;
}

// Prediction stores each pixel as the difference from the one to its left.
function undoPrediction(out, rowSize, sampleSize) {
  for (let row = 0; row < out.length; row += rowSize)
    for (let i = row + sampleSize; i < row + rowSize; i += sampleSize) {
      if (sampleSize === 1) out[i] += out[i - 1]; // wraps past 255 by itself
      else {
        const sum = (out[i] << 8) + out[i + 1] + (out[i - 2] << 8) + out[i - 1];
        out[i] = sum >> 8;
        out[i + 1] = sum;
      }
    }
}

// Returns one byte per pixel, whatever the packing or depth.
async function unpackChannel(data, width, height, { big = false, depth = 8 } = {}) {
  if (depth !== 8 && depth !== 16) throw new PsdError(`Can't draw ${depth}-bit pixels yet.`);
  if (data.length < 2) throw new PsdError("A channel has no pixel data.");
  const sampleSize = depth / 8, rowSize = width * sampleSize, size = rowSize * height;
  const packing = (data[0] << 8) | data[1], body = data.subarray(2);
  let out;
  if (packing === 0) {
    if (body.length < size) throw new PsdError("A channel's pixels are cut short.");
    out = body.slice(0, size);
  } else if (packing === 1) {
    out = new Uint8Array(size);
    packedRows(body, height, big).forEach((row, y) => unpackRow(row, out, y * rowSize, rowSize));
  } else if (packing === 2 || packing === 3) {
    out = await unzip(body, size);
    if (packing === 3) undoPrediction(out, rowSize, sampleSize);
  } else throw new PsdError(`Unknown pixel packing ${packing}.`);
  // 16-bit: the first byte of each pair is the important half.
  return depth === 8 ? out : out.filter((_, i) => i % 2 === 0);
}

// PackBits data starts with a list saying how many bytes each row takes.
function packedRows(body, height, big) {
  const each = big ? 4 : 2, view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  if (height * each > body.length) throw new PsdError("A channel's pixels are cut short.");
  let at = height * each;
  return Array.from({ length: height }, (_, y) => {
    const n = big ? view.getUint32(y * 4) : view.getUint16(y * 2);
    if (at + n > body.length) throw new PsdError("A channel's pixels are cut short.");
    return body.subarray(at, (at += n));
  });
}

// Unpacks a whole layer: its separate channels, and all of them combined.
async function unpackLayer(bytes, layer, header) {
  const width = layer.right - layer.left, height = layer.bottom - layer.top;
  if (width <= 0 || height <= 0) return null; // folders and empty layers
  if (width * height > MAX_PIXELS) throw new PsdError("This layer is too big to draw here.");
  const colors = { 1: 1, 3: 3, 4: 4 }[header.mode];
  if (!colors) throw new PsdError("Only RGB, CMYK and grayscale layers can be drawn so far.");

  const channels = [];
  for (const { id, name, start, length } of layer.channels) {
    if (id < -1 || id >= colors) continue; // masks and spot colors
    const data = bytes.subarray(start, start + length);
    channels.push({ id, name, packed: length, packing: PACKING[(data[0] << 8) | data[1]], data, pixels: await unpackChannel(data, width, height, header) });
  }
  const get = (id) => channels.find((c) => c.id === id)?.pixels;
  const [a, b, c, k] = [0, 1, 2, 3].map(get), alpha = get(-1);
  for (let id = 0; id < colors; id++) if (!get(id)) throw new PsdError("This layer is missing a color channel.");

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, o = 0; i < width * height; i++, o += 4) {
    if (colors === 4) { // CMYK is stored inverted; this conversion is approximate
      rgba[o] = (a[i] * k[i]) / 255; rgba[o + 1] = (b[i] * k[i]) / 255; rgba[o + 2] = (c[i] * k[i]) / 255;
    } else { rgba[o] = a[i]; rgba[o + 1] = colors === 3 ? b[i] : a[i]; rgba[o + 2] = colors === 3 ? c[i] : a[i]; }
    rgba[o + 3] = alpha ? alpha[i] : 255;
  }
  return { width, height, channels, rgba };
}

// A mask is one more gray picture: white shows the layer, black hides it.
async function unpackMask(bytes, layer, header) {
  const { mask } = layer, channel = layer.channels.find((c) => c.id === -2);
  if (!mask || mask.off || !channel) return null;
  const width = mask.right - mask.left, height = mask.bottom - mask.top;
  if (width * height > MAX_PIXELS) throw new PsdError("This layer's mask is too big to draw here.");
  if (width <= 0 || height <= 0) return { ...mask, pixels: new Uint8Array(0) };
  const data = bytes.subarray(channel.start, channel.start + channel.length);
  return { ...mask, pixels: await unpackChannel(data, width, height, header) };
}

if (typeof module !== "undefined") module.exports = { unpackChannel, unpackLayer, unpackMask, packBitsSteps, packedRows };
