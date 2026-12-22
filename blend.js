// Stacks the layers into one finished picture.
if (typeof require !== "undefined") Object.assign(globalThis, require("./psd.js"), require("./pixels.js"));

// Each mode is a small sum on one color channel, from 0 (dark) to 1 (light).
// b is what's below, s is this layer. Formulas: W3C Compositing and Blending.
const multiply = (b, s) => b * s;
const screen = (b, s) => b + s - b * s;
const hardLight = (b, s) => (s <= 0.5 ? multiply(b, 2 * s) : screen(b, 2 * s - 1));
const BLEND = {
  norm: (b, s) => s,
  "mul ": multiply, // always darker, like stacking two slides
  scrn: screen, // always lighter, like two projectors on one wall
  over: (b, s) => hardLight(s, b), // multiplies the darks, screens the lights
  hLit: hardLight,
  sLit: (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  dark: Math.min,
  lite: Math.max,
  "div ": (b, s) => (b === 0 ? 0 : s === 1 ? 1 : Math.min(1, b / (1 - s))),
  idiv: (b, s) => (b === 1 ? 1 : s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  lddg: (b, s) => Math.min(1, b + s),
  lbrn: (b, s) => Math.max(0, b + s - 1),
  diff: (b, s) => Math.abs(b - s),
  smud: (b, s) => b + s - 2 * b * s,
  fsub: (b, s) => Math.max(0, b - s),
  // 0 / 0 has no answer; Photopea makes it black, so we do too.
  fdiv: (b, s) => (b === 0 ? 0 : s === 0 ? 1 : Math.min(1, b / s)),
};

// A picture is { x, y, width, height, data, max }: RGBA values from 0 to max.
function blank(width, height, x = 0, y = 0) {
  return { x, y, width, height, max: 1, data: new Float32Array(width * height * 4) };
}

// How much of a mask covers a point, from 0 to 1.
function maskAt(mask, x, y) {
  if (!mask) return 1;
  const mx = x - mask.left, my = y - mask.top, width = mask.right - mask.left;
  const inside = mx >= 0 && my >= 0 && x < mask.right && y < mask.bottom;
  return (inside ? mask.pixels[my * width + mx] : mask.outside) / 255;
}

// Blends "over" onto "under", changing "under". With "clip" on, the shape of
// "under" stays the same and only its colors change.
function blendOnto(under, over, { mode = "norm", opacity = 1, mask = null, clip = false } = {}) {
  const mix = BLEND[mode] || BLEND.norm;
  const left = Math.max(under.x, over.x), right = Math.min(under.x + under.width, over.x + over.width);
  const top = Math.max(under.y, over.y), bottom = Math.min(under.y + under.height, over.y + over.height);
  const U = under.data, O = over.data, scale = 1 / over.max, plain = mix === BLEND.norm && !clip;
  for (let y = top; y < bottom; y++) {
    let u = ((y - under.y) * under.width + left - under.x) * 4, o = ((y - over.y) * over.width + left - over.x) * 4;
    for (let x = left; x < right; x++, u += 4, o += 4) {
      let as = O[o + 3] * scale * opacity;
      if (mask !== null) as *= maskAt(mask, x, y);
      if (as === 0) continue;
      if (plain && as === 1) { // solid and Normal: just cover what's below
        U[u] = O[o] * scale; U[u + 1] = O[o + 1] * scale; U[u + 2] = O[o + 2] * scale; U[u + 3] = 1;
        continue;
      }
      const ab = U[u + 3];
      const alpha = clip ? ab : as + ab * (1 - as);
      for (let c = 0; c < 3; c++) {
        const b = U[u + c], s = O[o + c] * scale;
        U[u + c] = clip ? b * (1 - as) + mix(b, s) * as
          : ((1 - as) * ab * b + as * ((1 - ab) * s + ab * mix(b, s))) / alpha;
      }
      U[u + 3] = alpha;
    }
  }
}

// Turns the flat layer list into folders inside folders, bottom layer first.
function buildTree(layers) {
  const stack = [{ children: [] }];
  for (const layer of layers) {
    const node = { layer, children: [] };
    stack.length = layer.depth + 1;
    stack[layer.depth].children.unshift(node);
    stack.push(node);
  }
  return stack[0].children;
}

const strength = (layer) => (layer.opacity / 255) * ((layer.fill ?? 255) / 255);

function pictureOf({ layer, children }, canvas) {
  if (layer.kind !== "folder")
    return layer.art && { x: layer.left, y: layer.top, width: layer.art.width, height: layer.art.height, data: layer.art.rgba, max: 255 };
  const folder = blank(canvas.width, canvas.height, canvas.x, canvas.y); // blended by itself first
  drawNodes(children, folder);
  return folder;
}

function toFloat(data, max) {
  const out = new Float32Array(data.length);
  for (let i = 0; i < out.length; i++) out[i] = data[i] / max;
  return out;
}

function drawNodes(nodes, canvas) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i], { layer } = node, clipped = [];
    while (nodes[i + 1]?.layer.clipped) clipped.push(nodes[++i]);
    if (!layer.visible) continue; // hiding a layer hides whatever is clipped to it

    // A "pass through" folder lets its layers blend with everything below it.
    if (layer.kind === "folder" && layer.blend === "pass" && !clipped.length) {
      const before = strength(layer) < 1 || layer.maskArt ? canvas.data.slice() : null;
      drawNodes(node.children, canvas);
      if (before) fade(canvas, before, strength(layer), layer.maskArt);
      continue;
    }

    let picture = pictureOf(node, canvas);
    if (!picture) continue;
    const visible = clipped.filter((c) => c.layer.visible);
    if (visible.length) {
      const { data, max } = picture;
      picture = { ...picture, max: 1, data: toFloat(data, max) };
      for (const c of visible) {
        const over = pictureOf(c, canvas);
        if (over) blendOnto(picture, over, { mode: c.layer.blend, opacity: strength(c.layer), mask: c.layer.maskArt, clip: true });
      }
    }
    blendOnto(canvas, picture, { mode: layer.blend, opacity: strength(layer), mask: layer.maskArt });
  }
}

// Moves part of the way from the picture before a folder to the one after it.
function fade(canvas, before, amount, mask) {
  const after = canvas.data;
  for (let i = 0; i < after.length; i += 4) {
    const p = i / 4, t = amount * maskAt(mask, canvas.x + (p % canvas.width), canvas.y + Math.floor(p / canvas.width));
    const alpha = before[i + 3] * (1 - t) + after[i + 3] * t;
    for (let c = 0; c < 3; c++)
      after[i + c] = alpha ? (before[i + c] * before[i + 3] * (1 - t) + after[i + c] * after[i + 3] * t) / alpha : 0;
    after[i + 3] = alpha;
  }
}

// Unpacks every layer once. A layer that can't be read is skipped and noted.
async function loadPixels(bytes, psd) {
  if (psd.header.width * psd.header.height > 40e6) throw new PsdError("This picture is too big to rebuild here.");
  for (const layer of psd.layers) {
    try {
      const art = await unpackLayer(bytes, layer, psd.header);
      layer.art = art && { width: art.width, height: art.height, rgba: art.rgba };
      layer.maskArt = await unpackMask(bytes, layer, psd.header);
    } catch (e) {
      if (!(e instanceof PsdError)) throw e;
      layer.problem = e.message;
    }
  }
}

// Returns the finished picture as ordinary 0 to 255 RGBA. Give an area to
// redraw only that part, which is much faster while editing.
function stackLayers({ header, layers }, { left = 0, top = 0, right = header.width, bottom = header.height } = {}) {
  const canvas = blank(right - left, bottom - top, left, top);
  drawNodes(buildTree(layers), canvas);
  const out = new Uint8ClampedArray(canvas.data.length);
  for (let i = 0; i < out.length; i++) out[i] = canvas.data[i] * 255;
  return out;
}

if (typeof module !== "undefined") module.exports = { BLEND, blank, blendOnto, maskAt, loadPixels, stackLayers };
