# PSD layer lab

Opens a Photoshop file (PSD or PSB) and rebuilds the picture
from its layers. Change blend modes and opacity, and see each layer's pixels
and raw bytes. Photoshop isn't needed, and files never leave the browser.

Open `index.html` in a browser. A practice file loads by itself.

## The layer editor

`editor.html` is a simple layered image editor built on the same engine. Add
images, open a PSD, move, resize, rotate, reorder, blend, adjust colors, crop,
paint, erase, undo, save as a layered PSD, and export a PNG. PSDs are saved as 8-bit RGB, with color
adjustments baked into the pixels. Layer effects, adjustment layers,
vector masks and switched-off masks are left out, and the editor says so.

## Progress

- [x] 1. Read the header
- [x] 2. Find the layers
- [x] 3. Unpack the pixels
- [x] 4. Rebuild the blend modes
- [x] 5. Check the result against the merged picture in the file

## Files

- `psd.js`: reads the header and layer list
- `pixels.js`: unpacks the pixels (raw, PackBits and ZIP; 8 and 16-bit)
- `blend.js`: stacks the layers, with folders, clipping and masks
- `compare.js`: compares our picture with the one saved in the file
- `sample.js`: builds the practice file
- `index.html`: the page
- `editor.html`, `edit.js`: the layer editor and its operations
- `paint.js`: the brush and eraser
- `write.js`: saves a layered PSD
- `test.js`, `edit.test.js`, `write.test.js`, `paint.test.js`: the checks; run each with `node`

## Not supported yet

Layer effects, adjustment layers, vector masks, 32-bit files, and drawing Lab, multichannel or duotone layers.
CMYK colors are approximate. Hue, Saturation, Color, Luminosity, Dissolve and a
few rarer modes are drawn as Normal. Soft Light follows the W3C formula, which
may differ slightly from Photoshop's.

## How it was checked

- 28 automatic tests, including damaged files
- 16 blend modes on random colors, against PSDs blended and saved by
  [Photopea](https://www.photopea.com): every pixel within 1 of 255
- Not yet checked with a file saved by Photoshop itself

## Sources

Written from Adobe's published
[Photoshop file format specification](https://www.adobe.com/devnet-apps/photoshop/fileformatashtml/).
Blend formulas: [W3C Compositing and Blending](https://www.w3.org/TR/compositing-1/).
No Adobe code or software was used. Not affiliated with Adobe.
Built with Claude Code.
