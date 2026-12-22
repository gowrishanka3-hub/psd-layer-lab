// The editing operations. A document is { name, header, layers }, with layers
// listed top first and "depth" saying how far each is nested in folders.
// Nothing here changes a document: every edit returns a new one, which is
// what makes undo simple.
if (typeof require !== "undefined") Object.assign(globalThis, require("./blend.js"));

function newDocument(width, height, layers = [], name = "Untitled") {
  return { name, header: { width, height }, layers };
}

function makeLayer(name, width, height, rgba, left = 0, top = 0) {
  return { name, kind: "layer", depth: 0, visible: true, clipped: false, blend: "norm", opacity: 255, notDrawn: new Set(),
    left, top, right: left + width, bottom: top + height, art: { width, height, rgba }, maskArt: null };
}

// A folder's contents follow it in the list. Returns where they stop.
function blockEnd(layers, index) {
  let end = index + 1;
  while (end < layers.length && layers[end].depth > layers[index].depth) end++;
  return end;
}

function setLayer(doc, index, props) {
  return { ...doc, layers: doc.layers.map((l, i) => (i === index ? { ...l, ...props } : l)) };
}

function moveBox(box, dx, dy) {
  return box && { ...box, left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy };
}

// Moves a layer and its mask. Moving a folder moves everything in it.
function moveLayer(doc, index, dx, dy) {
  const end = blockEnd(doc.layers, index);
  return { ...doc, layers: doc.layers.map((l, i) => (i < index || i >= end ? l : { ...moveBox(l, dx, dy), maskArt: moveBox(l.maskArt, dx, dy) })) };
}

function removeLayer(doc, index) {
  return { ...doc, layers: [...doc.layers.slice(0, index), ...doc.layers.slice(blockEnd(doc.layers, index))] };
}

function addLayer(doc, layer, index = 0) {
  const depth = doc.layers[index]?.depth ?? 0;
  return { ...doc, layers: [...doc.layers.slice(0, index), { ...layer, depth }, ...doc.layers.slice(index)] };
}

function duplicateLayer(doc, index) {
  const copy = doc.layers.slice(index, blockEnd(doc.layers, index)).map((l) => ({ ...l }));
  copy[0].name += " copy";
  return { ...doc, layers: [...doc.layers.slice(0, index), ...copy, ...doc.layers.slice(index)] };
}

// Puts a layer "above", "below" or "inside" another one.
// Returns the new document and where the layer ended up.
function reorderLayer(doc, from, to, place) {
  const { layers } = doc, end = blockEnd(layers, from), target = layers[to];
  if (to >= from && to < end) return { doc, index: from }; // can't go inside itself
  const at = place === "above" ? to : place === "inside" ? to + 1 : blockEnd(layers, to);
  const shift = target.depth + (place === "inside" ? 1 : 0) - layers[from].depth;
  const block = layers.slice(from, end).map((l) => ({ ...l, depth: l.depth + shift }));
  const rest = [...layers.slice(0, from), ...layers.slice(end)], index = at > from ? at - block.length : at;
  return { doc: { ...doc, layers: [...rest.slice(0, index), ...block, ...rest.slice(index)] }, index };
}

// One step up or down. At the edge of a folder, the layer steps out of it.
function stepLayer(doc, index, up) {
  const { layers } = doc, { depth } = layers[index];
  let parent = index - 1;
  while (parent >= 0 && layers[parent].depth >= depth) parent--;
  if (up) {
    let above = index - 1;
    while (above >= 0 && layers[above].depth > depth) above--;
    if (above >= 0) return reorderLayer(doc, index, above, "above");
  } else {
    const next = blockEnd(layers, index);
    if (next < layers.length && layers[next].depth === depth) return reorderLayer(doc, index, next, "below");
    if (parent >= 0) return reorderLayer(doc, index, parent, "below");
  }
  return { doc, index };
}

// The area a layer (or everything in a folder) covers, kept to the canvas.
function layerArea({ header, layers }, index) {
  let area = null;
  for (const l of layers.slice(index, blockEnd(layers, index))) if (l.art) area = joinAreas(area, l);
  if (!area) return null;
  const left = Math.max(0, area.left), top = Math.max(0, area.top);
  const right = Math.min(header.width, area.right), bottom = Math.min(header.height, area.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function joinAreas(a, b) {
  if (!a || !b) return a || b;
  return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}

// How solid a layer is at one point, from 0 to 1.
function solidAt(l, x, y) {
  if (!l.art || x < l.left || y < l.top || x >= l.right || y >= l.bottom) return 0;
  return (l.art.rgba[((y - l.top) * l.art.width + x - l.left) * 4 + 3] / 255) * (l.opacity / 255) * maskAt(l.maskArt, x, y);
}

// Finds the top layer you can see at a point, or -1.
function layerAt({ layers }, x, y) {
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (!l.visible) { i = blockEnd(layers, i) - 1; continue; }
    if (solidAt(l, x, y) < 0.05) continue;
    if (l.clipped) { // only shows where the layer it's clipped to does
      let base = blockEnd(layers, i);
      while (layers[base]?.depth === l.depth && layers[base].clipped) base = blockEnd(layers, base);
      const b = layers[base];
      if (b?.depth === l.depth && b.kind !== "folder" && (!b.visible || solidAt(b, x, y) < 0.05)) continue;
    }
    return i;
  }
  return -1;
}

// ---- Rotating and cropping ----
// A quarter turn only moves pixels to new places, so it is always exact.
function quarterTurns(art, turns) {
  turns = ((turns % 4) + 4) % 4;
  if (!turns) return art;
  const { width: w, height: h } = art, side = turns % 2 === 1;
  const width = side ? h : w, height = side ? w : h, out = new Uint8ClampedArray(art.rgba.length);
  const from = new Uint32Array(art.rgba.slice().buffer), to = new Uint32Array(out.buffer); // one number per pixel
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++)
      to[turns === 1 ? x * width + h - 1 - y : turns === 2 ? to.length - 1 - i : (w - 1 - x) * width + y] = from[i];
  return { width, height, rgba: out };
}

// The box that a rotated picture needs.
function rotatedSize(width, height, angle) {
  const cos = Math.abs(Math.cos((angle * Math.PI) / 180)), sin = Math.abs(Math.sin((angle * Math.PI) / 180));
  return { width: Math.ceil(width * cos + height * sin - 1e-6), height: Math.ceil(width * sin + height * cos - 1e-6) };
}

// Where a layer goes when its size changes but its middle stays put. Half
// pixels can't be drawn, so "half" remembers them; otherwise the layer would
// creep a little with every change.
function placeInMiddle(layer, width, height) {
  const [hx, hy] = layer.half || [0, 0];
  const x = (layer.left + layer.right) / 2 + hx, y = (layer.top + layer.bottom) / 2 + hy;
  const left = Math.floor(x - width / 2), top = Math.floor(y - height / 2);
  return { left, top, right: left + width, bottom: top + height, half: [x - left - width / 2, y - top - height / 2] };
}

// Cropping shrinks the canvas and slides every layer to match. The pixels
// outside are kept, so a layer can still be dragged back into view.
function cropDocument(doc, { left, top, right, bottom }) {
  const move = (box) => moveBox(box, -left, -top);
  return { ...doc, header: { ...doc.header, width: right - left, height: bottom - top },
    layers: doc.layers.map((l) => ({ ...move(l), maskArt: move(l.maskArt) })) };
}

// ---- Color adjustments ----
// Each goes from -100 to 100, and 0 means no change.
const NO_CHANGE = { brightness: 0, contrast: 0, saturation: 0 };

function adjustColors(art, { brightness, contrast, saturation }) {
  // Brightness and contrast treat every channel alike, so the answer for each
  // of the 256 possible values is worked out once and then looked up.
  const slope = contrast < 0 ? 1 + contrast / 100 : 1 / (1 - (contrast / 100) * 0.9); // 0 to 10
  const table = Float32Array.from({ length: 256 }, (_, v) =>
    Math.min(255, Math.max(0, (v - 127.5) * slope + 127.5 + brightness * 1.275)));
  // Saturation moves a color away from (or toward) its own gray. Green counts
  // most toward that gray because our eyes are most sensitive to it.
  const color = 1 + saturation / 100; // 0 is gray, 2 is vivid
  const from = art.rgba, rgba = new Uint8ClampedArray(from.length);
  for (let i = 0; i < from.length; i += 4) {
    const r = table[from[i]], g = table[from[i + 1]], b = table[from[i + 2]];
    const gray = 0.213 * r + 0.715 * g + 0.072 * b;
    rgba[i] = gray + (r - gray) * color;
    rgba[i + 1] = gray + (g - gray) * color;
    rgba[i + 2] = gray + (b - gray) * color;
    rgba[i + 3] = from[i + 3];
  }
  return { width: art.width, height: art.height, rgba };
}

// "plain" keeps the layer's unadjusted pixels, so adjustments never pile up
// and can always be undone by setting them back to 0.
function setPixels(layer, plain, adjust = layer.adjust || NO_CHANGE) {
  const changed = Object.values(adjust).some((v) => v !== 0);
  return { ...layer, plain, adjust, art: changed ? adjustColors(plain, adjust) : plain };
}

function adjustLayer(doc, index, props) {
  const layer = doc.layers[index], adjust = { ...NO_CHANGE, ...layer.adjust, ...props };
  return { ...doc, layers: doc.layers.map((l, i) => (i === index ? setPixels(l, l.plain || l.art, adjust) : l)) };
}

// Remembers past documents. They share the pixels that didn't change, but a
// brush stroke makes new ones, so the oldest steps go once they use too much memory.
class History {
  constructor(doc, limit = 60, maxBytes = 600e6) { this.past = []; this.future = []; this.now = doc; this.limit = limit; this.maxBytes = maxBytes; }
  add(doc) {
    this.past.push(this.now);
    this.future = [];
    this.now = doc;
    while (this.past.length > this.limit || (this.past.length > 1 && this.bytes() > this.maxBytes)) this.past.shift();
  }
  bytes() {
    const pixels = new Set();
    for (const { layers } of [...this.past, this.now])
      for (const l of layers) for (const art of [l.art, l.plain, l.original]) if (art?.rgba) pixels.add(art.rgba);
    return [...pixels].reduce((sum, p) => sum + p.length, 0);
  }
  undo() { if (this.past.length) { this.future.push(this.now); this.now = this.past.pop(); } }
  redo() { if (this.future.length) { this.past.push(this.now); this.now = this.future.pop(); } }
}

if (typeof module !== "undefined")
  module.exports = { newDocument, makeLayer, setLayer, moveLayer, removeLayer, addLayer, duplicateLayer, reorderLayer, stepLayer, layerArea, joinAreas, layerAt, quarterTurns, rotatedSize, placeInMiddle, cropDocument, NO_CHANGE, adjustColors, setPixels, adjustLayer, History };
