// Generates the widget's PNG icons.
//
// Next's ImageResponse would normally do this, but @vercel/og builds an invalid
// file:// URL for its bundled font on Windows and kills the request. Rather than
// depend on an image library for one small mark, this rasterises it directly and
// writes real PNGs with zlib — which Node already has.
//
//   node scripts/make-icons.mjs

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

var OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

var BG = [11, 15, 23, 255];      // #0b0f17, matches the widget surface
var FG = [25, 158, 112, 255];    // #199e70, the "up" green

function crc32(buf) {
  var c, table = [];
  for (var n = 0; n < 256; n++) {
    c = n;
    for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  var crc = 0xffffffff;
  for (var i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  var len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  var body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  var crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(w, h, rgba) {
  var raw = Buffer.alloc((w * 4 + 1) * h);
  for (var y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  var ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Anti-aliased thick line via distance-to-segment, which keeps the mark crisp at 48px. */
function drawSegment(px, w, h, x0, y0, x1, y1, half, color) {
  var minX = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1));
  var maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + half + 1));
  var minY = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1));
  var maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + half + 1));
  var dx = x1 - x0, dy = y1 - y0;
  var len2 = dx * dx + dy * dy || 1;
  for (var y = minY; y <= maxY; y++) {
    for (var x = minX; x <= maxX; x++) {
      var t = ((x - x0) * dx + (y - y0) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      var px0 = x0 + t * dx, py0 = y0 + t * dy;
      var d = Math.hypot(x - px0, y - py0);
      var a = d <= half - 0.5 ? 1 : d >= half + 0.5 ? 0 : half + 0.5 - d;
      if (a <= 0) continue;
      var i = (y * w + x) * 4;
      for (var c = 0; c < 3; c++) px[i + c] = Math.round(px[i + c] * (1 - a) + color[c] * a);
      px[i + 3] = 255;
    }
  }
}

function render(size) {
  var px = Buffer.alloc(size * size * 4);
  for (var i = 0; i < size * size; i++) {
    px[i * 4] = BG[0]; px[i * 4 + 1] = BG[1]; px[i * 4 + 2] = BG[2]; px[i * 4 + 3] = BG[3];
  }
  // Same rising line as the widget's sparkline, in a 100x100 design space.
  var pts = [[12, 74], [30, 60], [44, 66], [58, 38], [72, 46], [88, 22]];
  var s = size / 100;
  var half = size * 0.045;
  for (var k = 0; k < pts.length - 1; k++) {
    drawSegment(px, size, size,
      pts[k][0] * s, pts[k][1] * s, pts[k + 1][0] * s, pts[k + 1][1] * s, half, FG);
  }
  // Dot on the latest point.
  var last = pts[pts.length - 1];
  drawSegment(px, size, size, last[0] * s, last[1] * s, last[0] * s, last[1] * s, size * 0.075, FG);
  return encodePng(size, size, px);
}

fs.mkdirSync(OUT, { recursive: true });
[
  ["icon-192.png", 192],
  ["icon-512.png", 512],
  ["apple-touch-icon.png", 180],
].forEach(function (e) {
  var buf = render(e[1]);
  fs.writeFileSync(path.join(OUT, e[0]), buf);
  console.log("wrote public/" + e[0] + "  " + e[1] + "x" + e[1] + "  " + buf.length + " bytes");
});
