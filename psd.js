// Reads the header and layer list of a Photoshop file (PSD or PSB).
// Based on Adobe's published file format specification.
// Every value is kept as a "field" that remembers which bytes it came from.

const COLOR_MODES = { 0: "Bitmap", 1: "Grayscale", 2: "Indexed", 3: "RGB", 4: "CMYK", 7: "Multichannel", 8: "Duotone", 9: "Lab" };

const BLEND_MODES = {
  pass: "Pass through", norm: "Normal", diss: "Dissolve", dark: "Darken", "mul ": "Multiply",
  idiv: "Color burn", lbrn: "Linear burn", dkCl: "Darker color", lite: "Lighten", scrn: "Screen",
  "div ": "Color dodge", lddg: "Linear dodge", lgCl: "Lighter color", over: "Overlay", sLit: "Soft light",
  hLit: "Hard light", vLit: "Vivid light", lLit: "Linear light", pLit: "Pin light", hMix: "Hard mix",
  diff: "Difference", smud: "Exclusion", fsub: "Subtract", fdiv: "Divide", "hue ": "Hue",
  "sat ": "Saturation", colr: "Color", "lum ": "Luminosity",
};

const CHANNELS = { "-1": "transparency", "-2": "mask", "-3": "second mask" };
const COLOR_CHANNELS = { 1: ["gray"], 3: ["red", "green", "blue"], 4: ["cyan", "magenta", "yellow", "black"], 9: ["lightness", "a", "b"] };

// In big files (PSB) these blocks store their length in 8 bytes, not 4.
const LONG_BLOCKS = new Set(["LMsk", "Lr16", "Lr32", "Layr", "Mt16", "Mt32", "Mtrn", "Alph", "FMsk", "lnk2", "FEid", "FXid", "PxSD"]);

// Photoshop features this lab spots but doesn't draw.
const NOT_DRAWN = { lfx2: "layer effects", lmfx: "layer effects", vmsk: "vector mask", vsms: "vector mask" };
for (const key of ["levl", "curv", "brit", "blnc", "hue ", "hue2", "selc", "mixr", "grdm", "phfl", "expA", "vibA", "blwh", "nvrt", "post", "thrs", "clrL"])
  NOT_DRAWN[key] = "adjustment layer";

class PsdError extends Error {}

// Walks through the file from a position, never past "end".
class Reader {
  constructor(bytes, pos = 0, end = bytes.length) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = pos;
    this.end = end;
  }
  take(n) {
    if (n < 0 || this.pos + n > this.end) throw new PsdError(`The file ends too early or is damaged (at byte ${this.pos}).`);
    const at = this.pos;
    this.pos += n;
    return at;
  }
  u8() { return this.view.getUint8(this.take(1)); }
  u16() { return this.view.getUint16(this.take(2)); } // biggest byte first
  i16() { return this.view.getInt16(this.take(2)); }
  u32() { return this.view.getUint32(this.take(4)); }
  i32() { return this.view.getInt32(this.take(4)); }
  u64() { return Number(this.view.getBigUint64(this.take(8))); }
  length(big) { return big ? this.u64() : this.u32(); }
  text(n) { const at = this.take(n); return String.fromCharCode(...this.bytes.subarray(at, at + n)); }
  // A reader for the next n bytes only; this one jumps past them.
  part(n) { const at = this.take(n); return new Reader(this.bytes, at, at + n); }
}

// Reads one value and records where it was found.
function field(list, r, name, read, explain = String) {
  const start = r.pos, value = read();
  list.push({ name, start, end: r.pos, meaning: explain(value) });
  return value;
}

function readHeader(r) {
  const fields = [];
  if (field(fields, r, "Signature", () => r.text(4), (v) => `"${v}"`) !== "8BPS")
    throw new PsdError("This isn't a Photoshop file: it should start with 8BPS.");
  const version = field(fields, r, "Version", () => r.u16(), (v) => (v === 1 ? "1 (PSD)" : v === 2 ? "2 (PSB, for big files)" : String(v)));
  if (version !== 1 && version !== 2) throw new PsdError(`Unknown Photoshop file version ${version}.`);
  field(fields, r, "Reserved", () => r.take(6), () => "always zero");
  const channels = field(fields, r, "Channels", () => r.u16());
  const height = field(fields, r, "Height", () => r.u32(), (v) => `${v} pixels`);
  const width = field(fields, r, "Width", () => r.u32(), (v) => `${v} pixels`);
  const depth = field(fields, r, "Depth", () => r.u16(), (v) => `${v} bits per channel`);
  const mode = field(fields, r, "Color mode", () => r.u16(), (v) => `${v} (${COLOR_MODES[v] || "unknown"})`);
  return { fields, big: version === 2, channels, height, width, depth, mode };
}

// Extra blocks: a signature, a four-letter key, a length, then data.
function* readBlocks(r, big) {
  while (r.end - r.pos >= 12) {
    const start = r.pos, signature = r.text(4);
    if (signature !== "8BIM" && signature !== "8B64") {
      // Some blocks are followed by padding, so step along to find the next.
      if (start % 4 === 0 && r.bytes[start] !== 0) return;
      r.pos = start + 1;
      continue;
    }
    const key = r.text(4);
    yield { key, start, data: r.part(r.length(big && LONG_BLOCKS.has(key))) };
  }
}

function readLayer(r, header) {
  const fields = [], layer = { fields, kind: "layer", channels: [], notDrawn: new Set() };
  const add = (name, read, explain) => field(fields, r, name, read, explain);
  layer.top = add("Top", () => r.i32());
  layer.left = add("Left", () => r.i32());
  layer.bottom = add("Bottom", () => r.i32());
  layer.right = add("Right", () => r.i32());

  const count = add("Channel count", () => r.u16());
  if (count > 56) throw new PsdError(`A layer claims to have ${count} channels, so the file looks damaged.`);
  for (let i = 0; i < count; i++) {
    const channel = {};
    add(`Channel ${i + 1}`, () => { channel.id = r.i16(); channel.length = r.length(header.big); },
      () => {
        channel.name = CHANNELS[channel.id] || (COLOR_CHANNELS[header.mode] || [])[channel.id] || `channel ${channel.id}`;
        return `${channel.name}, ${channel.length} bytes of pixels`;
      });
    layer.channels.push(channel);
  }

  if (add("Blend signature", () => r.text(4), (v) => `"${v}"`) !== "8BIM")
    throw new PsdError("A layer record is damaged: its 8BIM marker is missing.");
  layer.blend = add("Blend mode", () => r.text(4), (v) => `"${v}" (${BLEND_MODES[v] || "unknown"})`);
  layer.opacity = add("Opacity", () => r.u8(), (v) => `${v} of 255 (${Math.round(v / 2.55)}%)`);
  layer.clipped = add("Clipping", () => r.u8(), (v) => (v ? "clipped to the layer below" : "not clipped")) !== 0;
  // Bit 2 switched ON means the layer is hidden.
  layer.visible = !(add("Flags", () => r.u8(), (v) => `${v.toString(2).padStart(8, "0")} in binary (${v & 2 ? "hidden" : "visible"})`) & 2);
  add("Filler", () => r.u8(), () => "always zero");

  const extra = r.part(add("Extra data length", () => r.u32(), (v) => `${v} bytes`));
  const mask = extra.part(extra.u32());
  if (mask.end - mask.pos >= 18) {
    field(fields, mask, "Mask", () => {
      const [top, left, bottom, right] = [mask.i32(), mask.i32(), mask.i32(), mask.i32()];
      layer.mask = { top, left, bottom, right, outside: mask.u8(), off: (mask.u8() & 2) !== 0 };
      return layer.mask;
    }, (m) => `${m.right - m.left} × ${m.bottom - m.top} pixels, ${m.outside ? "showing" : "hiding"} everything outside it${m.off ? " (switched off)" : ""}`);
  }
  extra.part(extra.u32()); // blending ranges
  layer.name = field(fields, extra, "Short name", () => extra.text(extra.u8()), (v) => `"${v}"`);
  const nameSize = 1 + layer.name.length;
  extra.take((4 - (nameSize % 4)) % 4); // padded to a multiple of 4

  for (const { key, start, data } of readBlocks(extra, header.big)) {
    const note = (name, meaning) => fields.push({ name, start, end: data.end, meaning });
    if (key === "luni") { // the full name, which can use any alphabet
      let name = "";
      for (let n = data.u32(); n > 0; n--) name += String.fromCharCode(data.u16());
      layer.name = name.replace(/\0+$/, "");
      note("Full name", `"${layer.name}"`);
    } else if (key === "lsct" || key === "lsdk") { // folders are stored as special layers
      const type = data.u32();
      layer.kind = { 1: "folder", 2: "folder", 3: "folder end" }[type] || "layer";
      note("Folder marker", `${type} (${{ 1: "open folder", 2: "closed folder", 3: "end of folder" }[type] || "ordinary layer"})`);
    } else if (key === "iOpa") { // a second opacity, called Fill
      layer.fill = data.u8();
      note("Fill opacity", `${layer.fill} of 255 (${Math.round(layer.fill / 2.55)}%)`);
    } else if (NOT_DRAWN[key]) layer.notDrawn.add(NOT_DRAWN[key]);
  }
  return layer;
}

function readLayerList(r, header) {
  if (r.end - r.pos < 2) return [];
  // A negative count only means the saved picture has transparency.
  const stored = r.i16(), count = Math.abs(stored), layers = [];
  header.savedAlpha = stored < 0;
  for (let i = 0; i < count; i++) layers.push(readLayer(r, header));
  // The pixels follow the records, in the same order.
  for (const layer of layers) for (const channel of layer.channels) channel.start = r.take(channel.length);
  return layers;
}

// Photoshop can save files without a finished picture, leaving a blank one.
// Resource 1057 says whether the picture is real.
function readSavedFlag(r) {
  while (r.end - r.pos >= 12 && r.text(4) === "8BIM") {
    const id = r.u16(), name = r.u8();
    if (name + (name % 2 ? 0 : 1) + 4 > r.end - r.pos) break;
    r.take(name + (name % 2 ? 0 : 1)); // name, padded to an even size
    const length = r.u32();
    if (length > r.end - r.pos) break;
    if (id === 1057 && length >= 5) { r.u32(); return r.u8() !== 0; }
    r.take(Math.min(length + (length % 2), r.end - r.pos));
  }
  return true;
}

function readPsd(bytes) {
  const r = new Reader(bytes);
  const header = readHeader(r);
  r.part(r.u32()); // color mode data
  const savedIsReal = readSavedFlag(r.part(r.u32())); // image resources (guides, print settings and so on)

  const section = r.part(r.length(header.big));
  let stored = [];
  if (section.end - section.pos >= 4) {
    stored = readLayerList(section.part(section.length(header.big)), header);
    if (!stored.length && section.end - section.pos >= 4) {
      // 16 and 32-bit files keep their layers in a block further on.
      section.part(section.u32());
      for (const { key, data } of readBlocks(section, header.big))
        if (key === "Lr16" || key === "Lr32" || key === "Layr") { stored = readLayerList(data, header); break; }
    }
  }

  // The file lists layers bottom first. Flip them to match Photoshop's
  // Layers panel, and use the folder markers to work out the nesting.
  const layers = [];
  let depth = 0;
  for (const layer of stored.reverse()) {
    if (layer.kind === "folder end") { depth = Math.max(0, depth - 1); continue; }
    layer.depth = depth;
    if (layer.kind === "folder") depth++;
    layers.push(layer);
  }
  // r.pos is now just past the layers, where the saved picture starts.
  return { header, layers, savedStart: r.pos, savedIsReal };
}

if (typeof module !== "undefined") module.exports = { readPsd, PsdError, BLEND_MODES };
