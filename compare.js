// Checks our rebuilt picture against the finished one saved inside the file.
if (typeof require !== "undefined") Object.assign(globalThis, require("./psd.js"), require("./pixels.js"));

// The saved picture is the last thing in a PSD: every channel, one after
// another, packed the same way as a layer's channels.
async function loadSaved(bytes, { header, savedStart, savedIsReal }) {
  if (!savedIsReal) throw new PsdError("This file was saved without a finished picture, so there's nothing to compare with.");
  const { width, height, channels, mode } = header, colors = { 1: 1, 3: 3, 4: 4 }[mode];
  if (!colors || channels < colors) throw new PsdError("Only RGB, CMYK and grayscale pictures can be compared so far.");
  const size = width * height;
  if (size * channels > 160e6) throw new PsdError("The saved picture is too big to compare here.");
  const all = await unpackChannel(bytes.subarray(savedStart), width, height * channels, header);
  const rgba = new Uint8ClampedArray(size * 4);
  for (let i = 0; i < size; i++) {
    const [a, b, c, k] = [0, 1, 2, 3].map((n) => all[(n < colors ? n : 0) * size + i]);
    rgba.set(colors === 4 ? [(a * k) / 255, (b * k) / 255, (c * k) / 255] : [a, b, c], i * 4);
    rgba[i * 4 + 3] = header.savedAlpha && channels > colors ? all[colors * size + i] : 255;
  }
  return rgba;
}

// Compares two pictures. Returns the biggest color difference at each pixel.
// See-through areas are saved as if on white paper, so ours goes on white too.
function comparePictures(ours, saved, tolerance = 2) {
  const count = ours.length / 4, map = new Uint8Array(count);
  let worst = 0, worstAt = 0, different = 0;
  for (let i = 0; i < count; i++) {
    const alpha = ours[i * 4 + 3] / 255;
    let most = 0;
    for (let c = 0; c < 3; c++) {
      const onWhite = Math.round(ours[i * 4 + c] * alpha + 255 * (1 - alpha));
      most = Math.max(most, Math.abs(onWhite - saved[i * 4 + c]));
    }
    map[i] = most;
    if (most > tolerance) different++;
    if (most > worst) { worst = most; worstAt = i; }
  }
  return { map, worst, worstAt, different, count };
}

// A faded gray copy of the picture, with every differing pixel in magenta.
function drawDifferences(saved, { map }, tolerance) {
  const out = new Uint8ClampedArray(saved.length);
  for (let i = 0, o = 0; i < map.length; i++, o += 4) {
    const gray = 170 + (saved[o] + saved[o + 1] + saved[o + 2]) / 9;
    out.set(map[i] > tolerance ? [230, 0, 140, 255] : [gray, gray, gray, 255], o);
  }
  return out;
}

if (typeof module !== "undefined") module.exports = { loadSaved, comparePictures, drawDifferences };
