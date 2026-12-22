// Run with: node write.test.js
const assert = require("node:assert/strict");
const { readPsd } = require("./psd.js");
const { makeSample } = require("./sample.js");
const { packBitsSteps } = require("./pixels.js");
const { loadPixels, stackLayers, BLEND } = require("./blend.js");
const { loadSaved, comparePictures } = require("./compare.js");
const E = require("./edit.js");
const { writePsd, packRow, lostWhenSaved } = require("./write.js");

let passed = 0, seed = 11;
const test = async (name, run) => { await run(); passed++; console.log(`ok  ${name}`); };
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const noise = (n) => Uint8ClampedArray.from({ length: n * 4 }, () => random() * 256);

async function open(bytes) {
  const psd = readPsd(bytes);
  await loadPixels(bytes, psd);
  return { psd, doc: E.newDocument(psd.header.width, psd.header.height, psd.layers) };
}
const KEEP = ["name", "kind", "depth", "visible", "clipped", "blend", "opacity"];
const about = (l) => ({ ...Object.fromEntries(KEEP.map((k) => [k, l[k]])), fill: l.fill ?? 255, box: l.art && [l.left, l.top, l.right, l.bottom],
  art: l.art && Buffer.from(l.art.rgba).toString("base64"),
  mask: l.maskArt && [l.maskArt.left, l.maskArt.top, l.maskArt.right, l.maskArt.bottom, l.maskArt.outside, Buffer.from(l.maskArt.pixels).toString("base64")] });

// Saves, reads back, and checks that every layer and pixel survived.
async function roundTrip(doc) {
  const bytes = writePsd(doc), back = await open(bytes);
  assert.deepEqual(back.doc.layers.map(about), doc.layers.map(about));
  assert.deepEqual(stackLayers(back.doc), stackLayers(doc));
  const saved = await loadSaved(bytes, back.psd);
  assert.equal(comparePictures(stackLayers(doc), saved, 0).worst, 0);
  return { bytes, saved, ...back };
}

(async () => {
  const sample = (await open(makeSample())).doc;

  await test("packing rows", () => {
    const unpack = (packed) => [...packBitsSteps(packed)].flatMap((s) => (s.copy ? [...packed.subarray(s.start + 1, s.end)] : Array(s.times).fill(packed[s.start + 1])));
    const rows = [[5], [5, 5], [5, 5, 5], Array(128).fill(1), Array(129).fill(1), Array(400).fill(7), Array.from({ length: 300 }, (_, i) => i % 256), [1, 1, 2, 2, 3, 3, 3, 4]];
    for (let i = 0; i < 400; i++) rows.push(Array.from({ length: 1 + Math.floor(random() * 400) }, () => Math.floor(random() * (1 + (i % 4) * (i % 4)))));
    for (const row of rows) {
      const limit = row.length + Math.ceil(row.length / 128), out = new Uint8Array(limit + 50).fill(77), size = packRow(row, 0, row.length, out, 0);
      assert.ok(size <= limit, `${size} is over ${limit}`);
      assert.deepEqual(unpack(out.subarray(0, size)), row);
    }
  });

  await test("the practice file survives", () => roundTrip(sample));

  await test("a document made in the editor survives", async () => {
    let doc = E.newDocument(61, 43, [E.makeLayer("Photo", 50, 30, noise(1500), -9, 20), E.makeLayer("Background", 61, 43, noise(61 * 43))]);
    doc = E.setLayer(doc, 0, { blend: "sLit", opacity: 77, name: "日本語 🎉 " + "long ".repeat(60) });
    await roundTrip(doc);
  });

  await test("adjusted colors are saved as you see them", async () => {
    const doc = E.adjustLayer(sample, 1, { brightness: 25, contrast: -30, saturation: 60 });
    assert.notDeepEqual(stackLayers(doc), stackLayers(sample));
    await roundTrip(doc);
  });

  await test("a cropped document survives, hidden edges included", () => roundTrip(E.cropDocument(sample, { left: 41, top: 33, right: 180, bottom: 120 })));

  await test("folders inside folders, empty folders and folder masks survive", async () => {
    const folder = (name, depth, props) => ({ ...E.makeLayer(name, 0, 0, null), kind: "folder", blend: "pass", art: null, depth, ...props });
    const leaf = (name, depth, props) => ({ ...E.makeLayer(name, 6, 5, noise(30), 3, 2), depth, ...props });
    const maskArt = { left: 1, top: 1, right: 5, bottom: 4, outside: 255, pixels: Uint8Array.from({ length: 12 }, () => random() * 256) };
    await roundTrip(E.newDocument(12, 10, [
      folder("A", 0, { opacity: 99, maskArt }), folder("B", 1, { blend: "mul " }), leaf("b1", 2), leaf("b2", 2, { clipped: true, fill: 120 }), leaf("b3", 2),
      folder("Empty", 1), leaf("a1", 1, { maskArt: { ...maskArt, outside: 0 } }), folder("C", 0, { visible: false }), leaf("c1", 1),
      { ...leaf("nothing", 0), art: null, left: 0, top: 0, right: 0, bottom: 0 }, leaf("last", 0)]));
  });

  await test("every blend mode survives, including ones we can't draw", async () => {
    for (const blend of [...Object.keys(BLEND), "hue ", "diss"])
      await roundTrip(E.newDocument(6, 5, [{ ...E.makeLayer("t", 6, 5, noise(30)), blend }, E.makeLayer("b", 6, 5, noise(30))]));
  });

  await test("see-through pictures", async () => {
    const { psd, saved } = await roundTrip(E.newDocument(6, 5, [E.makeLayer("t", 3, 3, noise(9), 1, 1)]));
    assert.equal(psd.header.channels, 4);
    assert.equal(psd.header.savedAlpha, true);
    assert.deepEqual([...saved.subarray(0, 4)], [255, 255, 255, 0]);
    assert.equal((await roundTrip(sample)).psd.header.channels, 3);
  });

  await test("a document with no layers", async () => {
    assert.equal(readPsd(writePsd(E.newDocument(4, 4))).layers.length, 0);
  });

  await test("saving twice gives the same file", async () => {
    const first = writePsd(sample);
    assert.deepEqual(writePsd((await open(first)).doc), first);
  });

  await test("lists what can't be saved", () => {
    assert.deepEqual(lostWhenSaved(sample), []);
    assert.deepEqual(lostWhenSaved(E.setLayer(sample, 0, { notDrawn: new Set(["layer effects"]), mask: { off: true } })), ["layer effects", "switched-off masks"]);
  });

  console.log(`${passed} tests passed`);
})();
