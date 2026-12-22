// The brush and eraser. A stroke is a chain of straight pieces between the
// points the pointer visits. Every pixel remembers the strongest paint it has
// had during this stroke, so crossing your own line doesn't make it darker.
if (typeof require !== "undefined") Object.assign(globalThis, require("./edit.js"));

// How strongly the brush paints at a distance from its middle, from 0 to 1.
// Softness 0 is a crisp edge, one pixel wide; 1 fades all the way from the middle.
function brushStrength(distance, size, softness) {
  const radius = size / 2, edge = Math.max(1, radius * softness);
  const t = Math.min(1, Math.max(0, (radius + 0.5 - distance) / edge));
  return edge > 1 ? t * t * (3 - 2 * t) : t;
}

class Stroke {
  // brush: { color: [r, g, b], size, softness 0-1, opacity 0-1, erase }
  constructor(doc, index, brush) {
    const { width, height } = doc.header, layer = doc.layers[index];
    this.canvas = { left: 0, top: 0, right: width, bottom: height };
    this.start = doc;
    this.index = index;
    this.brush = brush;
    this.before = layer.art && { left: layer.left, top: layer.top, right: layer.right, bottom: layer.bottom, art: layer.art };
    this.painted = null; // the area changed so far
    this.last = null;
    // Paint can go anywhere on the canvas; erasing only matters inside the layer.
    this.box = brush.erase ? this.before : joinAreas(this.before, this.canvas);
    if (!this.box) return; // erasing an empty layer
    this.box = { left: this.box.left, top: this.box.top, right: this.box.right, bottom: this.box.bottom };
    this.from = cutOut(this.before, this.box); // the pixels before the stroke
    this.now = { ...this.from, rgba: this.from.rgba.slice() };
    this.cover = new Float32Array(this.now.width * this.now.height);
    this.doc = this.withPixels(this.box, this.now);
  }

  // The layer's size, angle and colors are now part of its pixels.
  withPixels({ left, top, right, bottom }, art) {
    return setLayer(this.start, this.index, { left, top, right, bottom, art, plain: undefined, original: undefined, scale: undefined, angle: undefined, half: undefined, adjust: undefined });
  }

  // Paints from the last point to this one. Returns the part of the canvas to redraw.
  to(x, y) {
    const { size, softness, opacity, color, erase } = this.brush, { box } = this;
    const [ax, ay] = this.last || [x, y], dx = x - ax, dy = y - ay, length2 = dx * dx + dy * dy;
    this.last = [x, y];
    if (!box) return null;
    const reach = size / 2 + 1;
    const left = Math.max(box.left, Math.floor(Math.min(ax, x) - reach)), right = Math.min(box.right, Math.ceil(Math.max(ax, x) + reach));
    const top = Math.max(box.top, Math.floor(Math.min(ay, y) - reach)), bottom = Math.min(box.bottom, Math.ceil(Math.max(ay, y) + reach));
    if (left >= right || top >= bottom) return null;
    const { cover, now: { rgba: out, width }, from: { rgba: from } } = this;
    for (let py = top; py < bottom; py++) {
      for (let px = left, i = (py - box.top) * width + left - box.left; px < right; px++, i++) {
        const mx = px + 0.5 - ax, my = py + 0.5 - ay; // the middle of the pixel
        const along = length2 ? Math.min(1, Math.max(0, (mx * dx + my * dy) / length2)) : 0;
        const strength = brushStrength(Math.hypot(mx - along * dx, my - along * dy), size, softness);
        if (strength <= cover[i]) continue;
        cover[i] = strength;
        const p = i * 4, paint = strength * opacity, under = (from[p + 3] / 255) * (1 - paint);
        if (erase) { out[p + 3] = under * 255; continue; }
        const alpha = paint + under;
        for (let c = 0; c < 3; c++) out[p + c] = (color[c] * paint + from[p + c] * under) / alpha;
        out[p + 3] = alpha * 255;
      }
    }
    const area = { left, top, right, bottom };
    this.painted = joinAreas(this.painted, area);
    const seen = { left: Math.max(0, left), top: Math.max(0, top), right: Math.min(this.canvas.right, right), bottom: Math.min(this.canvas.bottom, bottom) };
    return seen.left < seen.right && seen.top < seen.bottom ? seen : null;
  }

  // The finished document. The layer only grows as far as the paint went.
  finish() {
    if (!this.painted) return this.start;
    const box = joinAreas(this.before, this.painted), { left, top, right, bottom } = box;
    return this.withPixels({ left, top, right, bottom }, cutOut({ ...this.box, art: this.now }, box));
  }
}

// Copies the part of a layer inside a box. Anything beyond the layer is empty.
function cutOut(layer, box) {
  const width = box.right - box.left, height = box.bottom - box.top, rgba = new Uint8ClampedArray(width * height * 4);
  if (layer) {
    const left = Math.max(layer.left, box.left), right = Math.min(layer.right, box.right);
    for (let y = Math.max(layer.top, box.top); left < right && y < Math.min(layer.bottom, box.bottom); y++) {
      const at = ((y - layer.top) * layer.art.width + left - layer.left) * 4;
      rgba.set(layer.art.rgba.subarray(at, at + (right - left) * 4), ((y - box.top) * width + left - box.left) * 4);
    }
  }
  return { width, height, rgba };
}

if (typeof module !== "undefined") module.exports = { Stroke, brushStrength, cutOut };
