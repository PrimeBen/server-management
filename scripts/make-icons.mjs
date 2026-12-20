// Renders public/icons/*.png: the yellow number plate with "SM". Pure JS, PNG via zlib. Run: node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const YELLOW = [0xf5, 0xc4, 0x00], INK = [0x14, 0x14, 0x14];

// Glyph box 2.2 x 1.6: rectangles [x0,y0,x1,y1] and thick segments [x0,y0,x1,y1] for the M diagonals.
const RECTS = [[0, 0, 1, .28], [0, 0, .28, .94], [0, .66, 1, .94], [.72, .66, 1, 1.6], [0, 1.32, 1, 1.6], [1.2, 0, 1.48, 1.6], [1.92, 0, 2.2, 1.6]];
const SEGS = [[1.34, .14, 1.7, .9], [2.06, .14, 1.7, .9]];
const segDist = (px, py, [ax, ay, bx, by]) => {
  const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay));
};
const inGlyph = (gx, gy) => RECTS.some(([a, b, c, d]) => gx >= a && gx <= c && gy >= b && gy <= d) || SEGS.some(s => segDist(gx, gy, s) <= .14);
const inPlate = (x, y) => { // rounded rectangle 0.06..0.94 x 0.18..0.82, radius 0.1
  const cx = Math.min(Math.max(x, .16), .84), cy = Math.min(Math.max(y, .28), .72);
  return x >= .06 && x <= .94 && y >= .18 && y <= .82 && Math.hypot(x - cx, y - cy) <= .1;
};

// Returns RGBA for a point in 0..1 canvas coordinates; alpha 0 = transparent.
function shade(x, y, maskable) {
  const w = maskable ? .44 : .56, s = w / 2.2; // maskable: everything inside the central safe zone
  const gx = (x - (.5 - w / 2)) / s, gy = (y - (.5 - 1.6 * s / 2)) / s;
  if (!maskable && !inPlate(x, y)) return [0, 0, 0, 0];
  return [...(inGlyph(gx, gy) ? INK : YELLOW), 255];
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};

function png(size, maskable) {
  const SS = 3, raw = Buffer.alloc(size * (size * 4 + 1));
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let i = 0; i < SS * SS; i++) {
        const c = shade((px + ((i % SS) + .5) / SS) / size, (py + (Math.floor(i / SS) + .5) / SS) / size, maskable);
        r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
      }
      const o = py * (size * 4 + 1) + 1 + px * 4;
      if (a) { raw[o] = r / a; raw[o + 1] = g / a; raw[o + 2] = b / a; raw[o + 3] = a / (SS * SS); }
    }
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(OUT, { recursive: true });
for (const [name, size, maskable] of [['icon-192', 192, false], ['icon-512', 512, false], ['icon-maskable-512', 512, true]]) {
  writeFileSync(path.join(OUT, `${name}.png`), png(size, maskable));
}
