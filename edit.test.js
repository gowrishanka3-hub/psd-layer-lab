// Run with: node edit.test.js
const assert = require("node:assert/strict");
const { readPsd } = require("./psd.js");
const { makeSample } = require("./sample.js");
const { loadPixels, stackLayers } = require("./blend.js");
const E = require("./edit.js");

let passed = 0;
const test = async (name, run) => { await run(); passed++; console.log(`ok  ${name}`); };
const outline = (doc) => doc.layers.map((l) => " ".repeat(l.depth) + l.name).join("|");
const item = (name, depth = 0, kind = "layer") => ({ ...E.makeLayer(name, 1, 1, new Uint8ClampedArray([9, 9, 9, 255])), depth, kind, art: kind === "folder" ? null : { width: 1, height: 1, rgba: new Uint8ClampedArray([9, 9, 9, 255]) } });
const tree = () => E.newDocument(10, 10, [item("A"), item("F", 0, "folder"), item("x", 1), item("y", 1), item("B")]);

(async () => {
  const bytes = makeSample(), psd = readPsd(bytes);
  await loadPixels(bytes, psd);
  const sample = E.newDocument(240, 160, psd.layers), find = (doc, name) => doc.layers.findIndex((l) => l.name === name);

  await test("reordering", () => {
    const to = (from, target, place) => { const r = E.reorderLayer(tree(), from, target, place); return `${outline(r.doc)} @${r.index}`; };
    assert.equal(to(4, 0, "above"), "B|A|F| x| y @0");
    assert.equal(to(0, 4, "below"), "F| x| y|B|A @4");
    assert.equal(to(0, 1, "below"), "F| x| y|A|B @3"); // past the whole folder
    assert.equal(to(0, 1, "inside"), "F| A| x| y|B @1");
    assert.equal(to(4, 3, "below"), "A|F| x| y| B @4");
    assert.equal(to(2, 0, "above"), "x|A|F| y|B @0");
    assert.equal(to(1, 4, "below"), "A|B|F| x| y @2"); // folders bring their contents
    assert.equal(to(1, 2, "above"), "A|F| x| y|B @1"); // not into itself
  });

  await test("stepping up and down", () => {
    const step = (i, up) => { const r = E.stepLayer(tree(), i, up); return `${outline(r.doc)} @${r.index}`; };
    assert.equal(step(4, true), "A|B|F| x| y @1");
    assert.equal(step(0, false), "F| x| y|A|B @3");
    assert.equal(step(2, true), "A|x|F| y|B @1"); // out of the top
    assert.equal(step(3, false), "A|F| x|y|B @3"); // out of the bottom
    assert.equal(step(2, false), "A|F| y| x|B @3");
    assert.equal(step(0, true), "A|F| x| y|B @0");
    assert.equal(step(4, false), "A|F| x| y|B @4");
  });

  await test("add, duplicate and remove", () => {
    assert.equal(outline(E.addLayer(tree(), item("N"), 3)), "A|F| x| N| y|B");
    assert.equal(outline(E.addLayer(E.newDocument(1, 1), item("N"))), "N");
    assert.equal(outline(E.duplicateLayer(tree(), 1)), "A|F copy| x| y|F| x| y|B");
    assert.equal(outline(E.removeLayer(tree(), 1)), "A|B");
  });

  await test("moving takes masks and folder contents along", () => {
    const light = find(sample, "Sunlight"), moved = E.moveLayer(sample, light, 5, -3).layers[light];
    assert.deepEqual([moved.left, moved.top, moved.maskArt.left, moved.maskArt.top], [5, 97, 85, 87]);
    const sky = E.moveLayer(sample, find(sample, "Sky"), 10, 0);
    assert.equal(sky.layers[find(sky, "Sun")].left, 160);
    assert.equal(sky.layers[find(sky, "Hill")].left, 0);
    assert.equal(sample.layers[find(sample, "Sun")].left, 150); // the old document is untouched
  });

  await test("redrawing one area gives the same pixels as redrawing everything", () => {
    const docs = [sample, E.setLayer(sample, find(sample, "Sky"), { blend: "norm", opacity: 120 }),
      E.setLayer(sample, find(sample, "Sky"), { opacity: 90, maskArt: { left: 160, top: 20, right: 200, bottom: 60, outside: 40, pixels: new Uint8Array(1600).fill(200) } })];
    for (const doc of docs) {
      const all = stackLayers(doc);
      for (const area of [{ left: 37, top: 21, right: 190, bottom: 131 }, { left: 0, top: 0, right: 1, bottom: 160 }]) {
        const part = stackLayers(doc, area), width = area.right - area.left;
        for (let y = area.top; y < area.bottom; y++)
          assert.deepEqual(part.subarray((y - area.top) * width * 4, (y - area.top + 1) * width * 4), all.subarray((y * 240 + area.left) * 4, (y * 240 + area.right) * 4));
      }
    }
  });

  await test("after a move, only the two areas differ", () => {
    const i = find(sample, "Hill"), moved = E.moveLayer(sample, i, -30, 12), area = E.joinAreas(E.layerArea(sample, i), E.layerArea(moved, i));
    const a = stackLayers(sample), b = stackLayers(moved);
    for (let p = 0; p < a.length / 4; p++) {
      const x = p % 240, y = Math.floor(p / 240);
      if (x < area.left || x >= area.right || y < area.top || y >= area.bottom)
        for (let c = 0; c < 4; c++) assert.equal(a[p * 4 + c], b[p * 4 + c]);
    }
  });

  await test("clicking finds the layer you see", () => {
    const at = (x, y, doc = sample) => doc.layers[E.layerAt(doc, x, y)]?.name;
    assert.equal(at(20, 80), "Background"); // "Secret café" is there, but hidden
    assert.equal(at(180, 45), "Glow");
    assert.equal(at(180, 45, E.setLayer(sample, find(sample, "Sky"), { visible: false })), "Background");
    assert.equal(at(150, 125), "Sunlight");
    assert.equal(at(5, 155), "Hill"); // outside Sunlight's mask
    assert.equal(at(100, 101), "Background"); // Sunlight is clipped to the hill
    assert.equal(at(500, 500), undefined);
  });

  await test("area of layers off the canvas", () => {
    assert.deepEqual(E.layerArea(sample, 0), { left: 0, top: 60, right: 55, bottom: 100 });
    assert.equal(E.layerArea(E.moveLayer(sample, 0, 900, 0), 0), null);
  });

  const one = (rgb, adjust) => [...E.adjustColors({ width: 1, height: 1, rgba: Uint8ClampedArray.from([...rgb, 99]) }, { ...E.NO_CHANGE, ...adjust }).rgba];
  await test("color adjustments", () => {
    const orange = [200, 120, 40];
    assert.deepEqual(one(orange, {}), [...orange, 99]);
    assert.deepEqual(one(orange, { brightness: 100 }), [255, 248, 168, 99]); // up by 127.5
    assert.deepEqual(one(orange, { brightness: -100 }), [72, 0, 0, 99]);
    assert.deepEqual(one(orange, { contrast: -100 }), [128, 128, 128, 99]); // all middle gray
    assert.deepEqual(one([127, 128, 250], { contrast: 100 }), [122, 132, 255, 99]);
    const gray = Math.round(0.213 * 200 + 0.715 * 120 + 0.072 * 40);
    assert.deepEqual(one(orange, { saturation: -100 }), [gray, gray, gray, 99]);
    assert.deepEqual(one([90, 90, 90], { saturation: 100 }), [90, 90, 90, 99]); // gray has no color to boost
  });

  await test("adjustments don't pile up", () => {
    const i = find(sample, "Sun"), first = E.adjustLayer(sample, i, { brightness: 90, contrast: 100 });
    const second = E.adjustLayer(first, i, { brightness: 10, contrast: 0 });
    assert.deepEqual(second.layers[i].art.rgba, E.adjustLayer(sample, i, { brightness: 10 }).layers[i].art.rgba);
    assert.equal(E.adjustLayer(first, i, E.NO_CHANGE).layers[i].art, sample.layers[i].art); // the very same pixels
    assert.notDeepEqual(first.layers[i].art.rgba, sample.layers[i].art.rgba);
  });

  await test("quarter turns are exact", () => {
    const art = { width: 3, height: 2, rgba: Uint8ClampedArray.from([1, 2, 3, 4, 5, 6].flatMap((n) => [n, 0, n * 2, 200 + n])) };
    const show = (a) => [a.width, a.height, Array.from({ length: 6 }, (_, i) => a.rgba[i * 4]).join("")];
    assert.deepEqual(show(E.quarterTurns(art, 1)), [2, 3, "415263"]); // clockwise
    assert.deepEqual(show(E.quarterTurns(art, 2)), [3, 2, "654321"]);
    assert.deepEqual(show(E.quarterTurns(art, -1)), [2, 3, "362514"]);
    let turned = art;
    for (let i = 0; i < 4; i++) turned = E.quarterTurns(turned, 1);
    assert.deepEqual(turned, art);
  });

  await test("the box around a rotated layer", () => {
    assert.deepEqual(E.rotatedSize(30, 20, 0), { width: 30, height: 20 });
    assert.deepEqual(E.rotatedSize(30, 20, -90), { width: 20, height: 30 });
    assert.deepEqual(E.rotatedSize(100, 100, 45), { width: 142, height: 142 });
  });

  await test("resizing and rotating don't make a layer creep", () => {
    let layer = { left: 10, top: 20, right: 41, bottom: 50 };
    for (let i = 0; i < 500; i++) layer = { ...layer, ...E.placeInMiddle(layer, 20 + ((i * 7) % 31), 15 + ((i * 11) % 40)) };
    const { left, top, right, bottom } = E.placeInMiddle(layer, 31, 30);
    assert.deepEqual([left, top, right, bottom], [10, 20, 41, 50]);
  });

  await test("cropping", () => {
    const area = { left: 30, top: 25, right: 200, bottom: 140 }, cropped = E.cropDocument(sample, area);
    assert.deepEqual(cropped.header, { width: 170, height: 115 });
    assert.deepEqual(stackLayers(cropped), stackLayers(sample, area)); // the same picture, cut out
    const back = E.cropDocument(cropped, { left: -30, top: -25, right: 210, bottom: 135 });
    assert.deepEqual(stackLayers(back), stackLayers(sample)); // nothing outside was lost
  });

  await test("undo and redo", () => {
    const step = (n) => ({ n, layers: [] }), h = new E.History(step(1), 3);
    [2, 3, 4, 5].map(step).forEach((d) => h.add(d));
    for (let i = 0; i < 9; i++) h.undo();
    assert.equal(h.now.n, 2); // only the last three are kept
    h.redo(); assert.equal(h.now.n, 3);
    h.add(step(9)); h.redo(); assert.equal(h.now.n, 9); // a new edit clears redo
  });

  await test("undo drops old steps that use too much memory", () => {
    const step = () => E.newDocument(10, 10, [E.makeLayer("a", 10, 10, new Uint8ClampedArray(400))]);
    const h = new E.History(step(), 60, 2000);
    for (let i = 0; i < 20; i++) h.add(step());
    assert.equal(h.past.length, 4); // five pictures of 400 bytes
    for (let i = 0; i < 20; i++) h.add(E.moveLayer(h.now, 0, 1, 0));
    assert.equal(h.past.length, 24); // moving shares pixels, so it's free
  });

  console.log(`${passed} tests passed`);
})();
