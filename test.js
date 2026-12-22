// Run with: node test.js
const assert = require("node:assert/strict");
const { readPsd, PsdError } = require("./psd.js");
const { makeSample } = require("./sample.js");
const { unpackChannel, unpackLayer } = require("./pixels.js");
const { BLEND, blank, blendOnto, loadPixels, stackLayers } = require("./blend.js");
const { loadSaved, comparePictures, drawDifferences } = require("./compare.js");
const { deflateSync } = require("node:zlib");

const EXPECTED = [ // depth, name, kind, left, top, right, bottom, blend, opacity, visible
  [0, "Secret café ☕", "layer", -15, 60, 55, 100, "norm", 255, false],
  [0, "Shadow", "layer", 20, 120, 130, 144, "mul ", 204, true],
  [0, "Sky", "folder", 0, 0, 0, 0, "pass", 255, true],
  [1, "Glow", "layer", 135, 0, 225, 90, "scrn", 128, true],
  [1, "Sun", "layer", 150, 15, 210, 75, "norm", 255, true],
  [0, "Sunlight", "layer", 0, 100, 240, 160, "over", 230, true],
  [0, "Hill", "layer", 0, 105, 240, 160, "norm", 255, true],
  [0, "Background", "layer", 0, 0, 240, 160, "norm", 255, true],
];
const summary = (psd) => psd.layers.map((l) => [l.depth, l.name, l.kind, l.left, l.top, l.right, l.bottom, l.blend, l.opacity, l.visible]);

let passed = 0;
async function test(name, run) { await run(); passed++; console.log(`ok  ${name}`); }

(async () => {

for (const options of [{}, { big: true }, { layersInBlock: true }, { big: true, layersInBlock: true }])
  await test(`reads every layer ${JSON.stringify(options)}`, () => {
    const { header, layers } = readPsd(makeSample(options));
    assert.deepEqual([header.width, header.height, header.channels, header.depth, header.mode, header.big], [240, 160, 3, 8, 3, !!options.big]);
    assert.deepEqual(summary({ layers }), EXPECTED);
  });

const sample = makeSample();

await test("fields point at the right bytes", () => {
  const { header, layers } = readPsd(sample);
  const bytes = (fields, name) => { const f = fields.find((f) => f.name === name); return Buffer.from(sample.subarray(f.start, f.end)); };
  assert.equal(bytes(header.fields, "Width").toString("hex"), "000000f0");
  assert.equal(bytes(header.fields, "Height").toString("hex"), "000000a0");
  assert.equal(bytes(layers[1].fields, "Blend mode").toString(), "mul ");
  assert.equal(bytes(layers[1].fields, "Opacity")[0], 204);
  assert.equal(bytes(layers[0].fields, "Left").readInt32BE(), -15);
  assert.equal(header.fields.at(-1).end, 26); // the header is always 26 bytes
});

await test("a flat file with no layers", () => {
  const flat = new Uint8Array(40);
  flat.set(sample.subarray(0, 26));
  assert.deepEqual(readPsd(flat).layers, []);
});

await test("rejects files that aren't PSDs", () => {
  for (const bad of ["", "8BP", "\x89PNG\r\n\x1a\n and more bytes here", "8BPS\0\x09" + "\0".repeat(40)])
    assert.throws(() => readPsd(Buffer.from(bad, "latin1")), PsdError);
});

// Damaged files must give a clear error or a result, never a crash or a hang.
await test("survives damaged files", () => {
  const endOfLayers = 2200;
  const attempt = (bytes) => { try { readPsd(bytes); } catch (e) { if (!(e instanceof PsdError)) throw e; } };
  for (let n = 0; n < endOfLayers; n++) attempt(sample.subarray(0, n));
  for (let at = 0; at < endOfLayers; at++)
    for (const value of [0, 1, 127, 255]) { const copy = sample.slice(); copy[at] = value; attempt(copy); }
});

for (const options of [{}, { big: true }])
  await test(`unpacks the sample's pixels ${JSON.stringify(options)}`, async () => {
    const bytes = makeSample(options), { header, layers } = readPsd(bytes);
    const at = async (name, x, y) => {
      const layer = layers.find((l) => l.name === name), p = await unpackLayer(bytes, layer, header);
      return [...p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];
    };
    assert.deepEqual(await at("Sun", 30, 30), [255, 205, 70, 255]);
    assert.equal((await at("Sun", 0, 0))[3], 0); // outside the circle
    assert.deepEqual(await at("Shadow", 109, 23), [120, 120, 150, 255]);
    assert.deepEqual(await at("Background", 100, 0), [90, 150, 220, 255]);
    assert.deepEqual(await at("Background", 100, 159), [169, 229, 220, 255]);
    assert.equal(await unpackLayer(bytes, layers.find((l) => l.name === "Sky"), header), null);
  });

// Every packing and depth, starting from the same 5 x 3 picture.
const W = 5, H = 3, picture = [0, 10, 10, 10, 255, 7, 6, 5, 4, 3, 200, 200, 200, 200, 200];
const joined = (packing, body) => Uint8Array.from([0, packing, ...body]);
const wide = picture.flatMap((v) => [v, 99]); // 16-bit version
const deltas = (values, max) => values.map((v, i) => (i % W ? (v - values[i - 1] + max) % max : v));
const wideDeltas = deltas(picture.map((v) => v * 256 + 99), 65536).flatMap((v) => [v >> 8, v & 255]);
const row = [[0, 0, 254, 10, 0, 255], [128, 4, 7, 6, 5, 4, 3], [252, 200]]; // PackBits by hand, with a 128 to skip
for (const [name, data, options] of [
  ["raw", joined(0, picture), {}],
  ["PackBits", joined(1, [...row.flatMap((r) => [0, r.length]), ...row.flat()]), {}],
  ["PackBits in a PSB", joined(1, [...row.flatMap((r) => [0, 0, 0, r.length]), ...row.flat()]), { big: true }],
  ["ZIP", joined(2, deflateSync(Buffer.from(picture))), {}],
  ["ZIP with padding after it", joined(2, [...deflateSync(Buffer.from(picture)), 0, 0, 0]), {}],
  ["ZIP with prediction", joined(3, deflateSync(Buffer.from(deltas(picture, 256)))), {}],
  ["16-bit raw", joined(0, wide), { depth: 16 }],
  ["16-bit ZIP with prediction", joined(3, deflateSync(Buffer.from(wideDeltas))), { depth: 16 }],
]) await test(`unpacks ${name}`, async () => assert.deepEqual([...(await unpackChannel(data, W, H, options))], picture));

await test("reports damaged pixels", async () => {
  for (const bad of [[], [0], [0, 0, 1], [0, 1, 0, 9], [0, 1, 0, 1, 0, 1, 0, 1, 5, 5, 5], [0, 2, 1, 2, 3], [0, 9, 1]])
    await assert.rejects(unpackChannel(Uint8Array.from(bad), W, H), PsdError);
  const { header, layers } = readPsd(sample), sun = layers.find((l) => l.name === "Sun");
  const { start, length } = sun.channels[0];
  for (let i = 0; i < length; i++) {
    const copy = sample.slice();
    copy[start + i] ^= 255;
    await unpackLayer(copy, sun, header).catch((e) => { if (!(e instanceof PsdError)) throw e; });
  }
});

// The sample's own merged picture was made by separate code in sample.js.
for (const options of [{}, { big: true }])
  await test(`rebuilds the finished picture ${JSON.stringify(options)}`, async () => {
    const bytes = makeSample(options), psd = readPsd(bytes), size = 240 * 160;
    await loadPixels(bytes, psd);
    const ours = stackLayers(psd);
    const result = comparePictures(ours, await loadSaved(bytes, psd), 1); // 1 allowed for rounding
    assert.equal(result.count, size);
    assert.equal(result.different, 0, `off by ${result.worst}`);
  });

// Tiny one-row pictures for the stacking rules.
const layer = (props) => ({ kind: "layer", depth: 0, visible: true, clipped: false, blend: "norm", opacity: 255, ...props });
const solid = (rgba, props = {}, left = 0, width = 2) => layer({ left, top: 0, art: { width, height: 1, rgba: Uint8ClampedArray.from(Array(width).fill(rgba).flat()) }, ...props });
const folder = (props) => layer({ kind: "folder", blend: "pass", left: 0, top: 0, ...props });
const stack = (...layers) => [...stackLayers({ header: { width: 2, height: 1 }, layers })];
const GRAY = [100, 100, 100, 255], RED = [255, 0, 0, 255], HALF = [128, 128, 128, 255], NONE = [0, 0, 0, 0];

await test("stacking rules", () => {
  assert.deepEqual(stack(solid(RED), solid(GRAY)), [...RED, ...RED]);
  assert.deepEqual(stack(solid(RED, { visible: false }), solid(GRAY)), [...GRAY, ...GRAY]);
  assert.deepEqual(stack(solid(RED, {}, 1), solid(GRAY, {}, -1)), [...GRAY, ...RED]); // partly off the edge
  assert.deepEqual(stack(solid(RED, { opacity: 0 })), [...NONE, ...NONE]);
  assert.deepEqual(stack(solid(HALF, { blend: "mul " })), [...HALF, ...HALF]); // nothing below to multiply
  // clipped layers only show where the layer below them is
  assert.deepEqual(stack(solid(RED, { clipped: true }), solid(GRAY, {}, 1, 1)), [...NONE, ...RED]);
  assert.deepEqual(stack(solid(RED, { clipped: true }), solid(GRAY, { visible: false })), [...NONE, ...NONE]);
  // masks
  const maskArt = { left: 0, top: 0, right: 1, bottom: 1, outside: 0, pixels: [255] };
  assert.deepEqual(stack(solid(RED, { maskArt }), solid(GRAY)), [...RED, ...GRAY]);
  assert.deepEqual(stack(solid(RED, { maskArt: { ...maskArt, outside: 255, pixels: [0] } }), solid(GRAY)), [...GRAY, ...RED]);
});

await test("folders", () => {
  const inside = solid(HALF, { depth: 1, blend: "mul " }), times = Math.round((100 * 128) / 255);
  const dark = [times, times, times, 255];
  assert.deepEqual(stack(folder({}), inside, solid(GRAY)), [...dark, ...dark]); // pass through
  assert.deepEqual(stack(folder({ blend: "norm" }), inside, solid(GRAY)), [...HALF, ...HALF]); // kept separate
  assert.deepEqual(stack(folder({ blend: "mul " }), solid(HALF, { depth: 1 }), solid(GRAY)), [...dark, ...dark]);
  assert.deepEqual(stack(folder({ visible: false }), inside, solid(GRAY)), [...GRAY, ...GRAY]);
  assert.deepEqual(stack(folder({ opacity: 0 }), inside, solid(GRAY)), [...GRAY, ...GRAY]);
  const maskArt = { left: 1, top: 0, right: 2, bottom: 1, outside: 0, pixels: [255] };
  assert.deepEqual(stack(folder({ maskArt }), inside, solid(GRAY)), [...GRAY, ...dark]);
});

await test("divide by black", () => {
  assert.equal(BLEND.fdiv(0, 0), 0); // found by comparing with Photopea
  assert.equal(BLEND.fdiv(0.5, 0), 1);
});

await test("every blend mode stays between 0 and 1", () => {
  for (const [name, mix] of Object.entries(BLEND))
    for (let b = 0; b <= 255; b += 5) for (let s = 0; s <= 255; s += 5) {
      const v = mix(b / 255, s / 255);
      assert.ok(v >= -1e-9 && v <= 1 + 1e-9, `${name}(${b}, ${s}) = ${v}`);
    }
});

await test("finds exactly the pixels that differ", async () => {
  const psd = readPsd(sample), saved = await loadSaved(sample, psd), size = 240 * 160;
  // The same file with its saved picture unpacked and two pixels changed.
  const planes = [0, 1, 2].flatMap((c) => Array.from({ length: size }, (_, i) => saved[i * 4 + c]));
  const spot = 20 * 240 + 10, before = planes[size + spot];
  planes[size + spot] = before - 50; // green, at x 10, y 20
  planes[spot + 1] += 5;
  const changed = Uint8Array.from([...sample.subarray(0, psd.savedStart), 0, 0, ...planes]);
  const psd2 = readPsd(changed), saved2 = await loadSaved(changed, psd2);
  await loadPixels(changed, psd2);
  const ours = stackLayers(psd2), result = comparePictures(ours, saved2, 2);
  assert.equal(result.different, 2);
  assert.equal(result.worstAt, spot);
  assert.ok(Math.abs(result.worst - 50) <= 1);
  assert.equal(comparePictures(ours, saved2, 10).different, 1);
  const picture = drawDifferences(saved2, result, 2);
  assert.deepEqual([...picture.subarray(spot * 4, spot * 4 + 4)], [230, 0, 140, 255]);
  assert.equal(picture[0], picture[1]); // matching pixels are gray
});

await test("see-through pixels are compared on white", () => {
  const ours = [0, 0, 0, 0, 0, 0, 0, 128], white = [255, 255, 255, 0, 127, 127, 127, 128];
  assert.equal(comparePictures(ours, white, 0).different, 0);
});

await test("notices a missing or damaged saved picture", async () => {
  const withFlag = (real) => { // adds resource 1057 after an unrelated one
    const r = [56, 66, 73, 77, 3, 237, 1, 65, 0, 0, 0, 3, 9, 9, 9, 0, 56, 66, 73, 77, 4, 33, 0, 0, 0, 0, 0, 5, 0, 0, 0, 1, real, 0];
    return Uint8Array.from([...sample.subarray(0, 30), 0, 0, 0, r.length, ...r, ...sample.subarray(34)]);
  };
  const real = withFlag(1), blank = withFlag(0);
  assert.equal(readPsd(real).savedIsReal, true);
  await loadSaved(real, readPsd(real));
  await assert.rejects(loadSaved(blank, readPsd(blank)), /without a finished picture/);
  const cut = sample.subarray(0, sample.length - 50);
  await assert.rejects(loadSaved(cut, readPsd(cut)), PsdError);
});

console.log(`${passed} tests passed`);
})();
