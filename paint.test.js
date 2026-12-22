// Run with: node paint.test.js
const assert = require("node:assert/strict");
const { stackLayers } = require("./blend.js");
const E = require("./edit.js");
const { Stroke, brushStrength } = require("./paint.js");

let passed = 0;
const test = (name, run) => { run(); passed++; console.log(`ok  ${name}`); };
const solid = (w, h, color) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => color[i % 4]);
const RED = { color: [255, 0, 0], size: 10, softness: 0, opacity: 1 };
const empty = (name = "Empty") => ({ ...E.makeLayer(name, 0, 0, null), art: null });
const pixel = (doc, x, y, i = 0) => {
  const l = doc.layers[i];
  if (!l.art || x < l.left || y < l.top || x >= l.right || y >= l.bottom) return [0, 0, 0, 0];
  return [...l.art.rgba.subarray(((y - l.top) * l.art.width + x - l.left) * 4).subarray(0, 4)];
};
const paint = (doc, brush, ...points) => {
  const s = new Stroke(doc, 0, { ...RED, ...brush });
  for (const [x, y] of points) s.to(x, y);
  return s.finish();
};
const box = ({ left, top, right, bottom }) => [left, top, right, bottom];

test("brush strength", () => {
  assert.deepEqual([0, 4.5, 5, 5.5, 9].map((d) => brushStrength(d, 10, 0)), [1, 1, 0.5, 0, 0]);
  assert.equal(brushStrength(0, 1, 0), 1);
  assert.equal(brushStrength(1, 1, 0), 0); // a 1-pixel brush paints 1 pixel
  for (let d = 1; d < 60; d++) assert.ok(brushStrength(d, 100, 1) <= brushStrength(d - 1, 100, 1));
});

test("painting on an empty layer", () => {
  const doc = E.newDocument(60, 40, [empty()]), after = paint(doc, {}, [20, 20], [40, 20]);
  assert.deepEqual(pixel(after, 30, 20), [255, 0, 0, 255]);
  assert.deepEqual(pixel(after, 30, 30), [0, 0, 0, 0]);
  assert.deepEqual(box(after.layers[0]), [14, 14, 46, 26]); // no bigger than it needs to be
  assert.equal(doc.layers[0].art, null); // the old document is untouched
  let area = 0;
  for (let i = 3; i < after.layers[0].art.rgba.length; i += 4) area += after.layers[0].art.rgba[i] / 255;
  assert.ok(Math.abs(area - (20 * 10 + Math.PI * 25)) < 2, `painted ${area}`); // a line with round ends
});

test("one stroke never builds up, two strokes do", () => {
  const doc = E.newDocument(60, 40, [empty()]), half = { opacity: 0.5 };
  const once = paint(doc, half, [10, 20], [50, 20], [10, 20], [50, 20]);
  assert.deepEqual(pixel(once, 30, 20), [255, 0, 0, 128]);
  assert.ok(Math.abs(pixel(paint(once, half, [10, 20], [50, 20]), 30, 20)[3] - 191) <= 1);
});

test("the same line looks the same however many points it has", () => {
  const doc = E.newDocument(80, 40, [empty()]), many = Array.from({ length: 61 }, (_, i) => [10 + i, 20]);
  assert.deepEqual(paint(doc, { softness: 0.7 }, ...many).layers[0].art.rgba, paint(doc, { softness: 0.7 }, [10, 20], [70, 20]).layers[0].art.rgba);
});

test("paint mixes with what's underneath", () => {
  const over = (alpha) => pixel(paint(E.newDocument(20, 20, [E.makeLayer("b", 20, 20, solid(20, 20, [0, 0, 200, alpha]))]), { opacity: 0.5 }, [10, 10]), 10, 10);
  assert.deepEqual(over(255), [128, 0, 100, 255]);
  assert.deepEqual(over(0), [255, 0, 0, 128]); // no trace of the hidden blue
});

test("painting on a layer looks the same as painting above it", () => {
  const photo = E.makeLayer("photo", 40, 40, Uint8ClampedArray.from({ length: 6400 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 256)));
  const line = [{ softness: 0.6, opacity: 0.7 }, [5, 8], [33, 30], [20, 39]];
  const on = stackLayers(paint(E.newDocument(40, 40, [photo]), ...line)), above = stackLayers(paint(E.newDocument(40, 40, [empty(), photo]), ...line));
  assert.ok(on.every((v, i) => Math.abs(v - above[i]) <= 1));
});

test("erasing", () => {
  const doc = E.newDocument(40, 40, [E.makeLayer("b", 20, 20, solid(20, 20, [10, 20, 30, 200]), 10, 10)]);
  const after = paint(doc, { erase: true }, [0, 20], [20, 20]);
  assert.deepEqual(pixel(after, 15, 20), [10, 20, 30, 0]);
  assert.deepEqual(pixel(after, 15, 27), [10, 20, 30, 200]);
  assert.deepEqual(box(after.layers[0]), [10, 10, 30, 30]); // never grows
  assert.equal(pixel(paint(doc, { erase: true, opacity: 0.5 }, [15, 20]), 15, 20)[3], 100);
});

test("strokes that change nothing", () => {
  const doc = E.newDocument(40, 40, [empty()]), far = E.newDocument(40, 40, [E.makeLayer("b", 5, 5, solid(5, 5, [1, 2, 3, 255]))]);
  assert.equal(paint(doc, { erase: true }, [5, 5]), doc);
  assert.equal(paint(far, { erase: true }, [30, 30]), far);
  assert.equal(paint(doc, {}, [-50, -50]), doc);
});

test("layers that hang off the canvas keep their hidden pixels", () => {
  const doc = E.newDocument(30, 30, [E.makeLayer("b", 30, 30, solid(30, 30, [0, 9, 0, 255]), -15, -10)]);
  const after = paint(doc, {}, [25, 25]);
  assert.deepEqual(pixel(after, -14, -9), [0, 9, 0, 255]);
  assert.deepEqual(pixel(after, 25, 25), [255, 0, 0, 255]);
  assert.deepEqual(box(after.layers[0]), [-15, -10, 30, 30]);
});

test("the area to redraw covers every change", () => {
  const doc = E.newDocument(50, 50, [empty(), E.makeLayer("b", 50, 50, solid(50, 50, [90, 90, 90, 255]))]);
  const s = new Stroke(doc, 0, { ...RED, softness: 1, size: 13 }), shown = stackLayers(doc);
  for (const [x, y] of [[-4, 10], [20, 31], [55, 49], [3, 3.5]]) {
    const a = s.to(x, y);
    if (!a) continue;
    const part = stackLayers(s.doc, a), w = a.right - a.left;
    for (let row = a.top; row < a.bottom; row++) shown.set(part.subarray((row - a.top) * w * 4, (row - a.top + 1) * w * 4), (row * 50 + a.left) * 4);
  }
  assert.deepEqual(shown, stackLayers(s.finish()));
});

test("painting keeps a layer's adjusted colors", () => {
  const doc = E.adjustLayer(E.newDocument(30, 30, [E.makeLayer("b", 30, 30, solid(30, 30, [200, 40, 40, 255]))]), 0, { saturation: -100 });
  const gray = pixel(doc, 2, 2), after = paint(doc, {}, [20, 20]);
  assert.deepEqual(pixel(after, 2, 2), gray);
  assert.deepEqual(pixel(after, 20, 20), [255, 0, 0, 255]); // the paint itself isn't turned gray
  assert.equal(after.layers[0].adjust, undefined);
});

console.log(`${passed} tests passed`);
