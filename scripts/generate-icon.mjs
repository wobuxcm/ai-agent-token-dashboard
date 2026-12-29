import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { ensureDir, PROJECT_ROOT } from '../src/core/utils.mjs';

// If high-resolution source artwork exists, delegate to build-icon.ps1 so the custom icon is never overwritten by fallback blocks
const customSource = path.join(PROJECT_ROOT, 'assets', 'app-icon-source.png');
const buildPs1 = path.join(PROJECT_ROOT, 'scripts', 'build-icon.ps1');
if (process.platform === 'win32' && fs.existsSync(customSource) && fs.existsSync(buildPs1) && !process.argv.includes('--fallback')) {
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', buildPs1], { stdio: 'inherit' });
  process.exit(0);
}

// Pure zero-dependency PNG + ICO fallback generator for the desktop shortcut icon (64x64)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter none
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, rx, ry, rw, rh, rad) {
  if (x < rx || x >= rx + rw || y < ry || y >= ry + rh) return false;
  const cx = Math.min(Math.max(x, rx + rad), rx + rw - 1 - rad);
  const cy = Math.min(Math.max(y, ry + rad), ry + rh - 1 - rad);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= rad * rad;
}

function renderIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 64;

  const bars = [
    { x: 12, y: 34, w: 8, h: 17, r: 2.5, c: [56, 189, 248] },   // WorkBuddy blue
    { x: 23, y: 24, w: 8, h: 27, r: 2.5, c: [16, 185, 129] },   // Antigravity green
    { x: 34, y: 14, w: 8, h: 37, r: 2.5, c: [167, 139, 250] },  // OpenCode purple
    { x: 45, y: 27, w: 8, h: 24, r: 2.5, c: [245, 158, 11] },   // Claude amber
  ];

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const ux = px / scale;
      const uy = py / scale;
      const off = (py * size + px) * 4;

      if (!insideRoundedRect(ux, uy, 1, 1, 62, 62, 13)) {
        rgba[off + 3] = 0;
        continue;
      }

      // Subtle dark navy gradient background
      const t = (ux + uy) / 128;
      let r = Math.round(13 + t * 10);
      let g = Math.round(18 + t * 12);
      let b = Math.round(30 + t * 16);
      const a = 255;

      // Inner subtle rim border
      if (!insideRoundedRect(ux, uy, 2.5, 2.5, 59, 59, 11.5)) {
        r = 55;
        g = 72;
        b = 98;
      }

      for (const bar of bars) {
        if (insideRoundedRect(ux, uy, bar.x, bar.y, bar.w, bar.h, bar.r)) {
          r = bar.c[0];
          g = bar.c[1];
          b = bar.c[2];
        }
      }

      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = a;
    }
  }
  return encodePng(size, size, rgba);
}

function buildIco(pngBuffers, sizes) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (let i = 0; i < count; i++) {
    const entry = Buffer.alloc(16);
    const sz = sizes[i];
    entry[0] = sz >= 256 ? 0 : sz;
    entry[1] = sz >= 256 ? 0 : sz;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(pngBuffers[i].length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += pngBuffers[i].length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngBuffers]);
}

const assetsDir = path.join(PROJECT_ROOT, 'assets');
ensureDir(assetsDir);

const sizes = [32, 64, 128];
const pngs = sizes.map((s) => renderIconPng(s));
const icoBuf = buildIco(pngs, sizes);
const icoPath = path.join(assetsDir, 'app.ico');
fs.writeFileSync(icoPath, icoBuf);
console.log(`Generated icon: ${icoPath} (${icoBuf.length} bytes)`);
