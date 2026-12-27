#!/usr/bin/env node
/**
 * Deterministic 100% original Surf Slide penguin crest icon generator.
 * Zero external dependencies: encodes RGBA PNGs directly and invokes `tauri icon`
 * to produce all desktop, mobile, and web icon assets.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(APP_DIR, "public");
const TAURI_ICONS_DIR = path.join(APP_DIR, "src-tauri", "icons");

// Precomputed CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function mixColor(c0, c1, t) {
  return [
    mix(c0[0], c1[0], t),
    mix(c0[1], c1[1], t),
    mix(c0[2], c1[2], t),
    mix(c0[3], c1[3], t),
  ];
}

// Alpha-over premultiplied/straight blend (src over dst, 0..1 floats)
function over(dst, src, alphaScale = 1) {
  const sa = clamp01(src[3] * alphaScale);
  if (sa <= 0) return dst;
  const da = dst[3];
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    (src[0] * sa + dst[0] * da * (1 - sa)) / outA,
    (src[1] * sa + dst[1] * da * (1 - sa)) / outA,
    (src[2] * sa + dst[2] * da * (1 - sa)) / outA,
    outA,
  ];
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdEllipse(px, py, cx, cy, rx, ry, angleRad = 0) {
  const dx = px - cx;
  const dy = py - cy;
  const cos = Math.cos(-angleRad);
  const sin = Math.sin(-angleRad);
  const lx = (dx * cos - dy * sin) / rx;
  const ly = (dx * sin + dy * cos) / ry;
  const k = Math.hypot(lx, ly);
  // Approximate Euclidean distance scaled by min radius
  return (k - 1) * Math.min(rx, ry);
}

function sdRoundedBox(px, py, cx, cy, hx, hy, r) {
  const dx = Math.abs(px - cx) - hx + r;
  const dy = Math.abs(py - cy) - hy + r;
  return (
    Math.min(Math.max(dx, dy), 0) +
    Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) -
    r
  );
}

function sdTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const e0x = bx - ax;
  const e0y = by - ay;
  const e1x = cx - bx;
  const e1y = cy - by;
  const e2x = ax - cx;
  const e2y = ay - cy;

  const v0x = px - ax;
  const v0y = py - ay;
  const v1x = px - bx;
  const v1y = py - by;
  const v2x = px - cx;
  const v2y = py - cy;

  const t0 = clamp01((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y));
  const t1 = clamp01((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y));
  const t2 = clamp01((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y));

  const pq0x = v0x - e0x * t0;
  const pq0y = v0y - e0y * t0;
  const pq1x = v1x - e1x * t1;
  const pq1y = v1y - e1y * t1;
  const pq2x = v2x - e2x * t2;
  const pq2y = v2y - e2y * t2;

  const s = Math.sign(e0x * e2y - e0y * e2x);
  const d0x = pq0x * pq0x + pq0y * pq0y;
  const d0y = s * (v0x * e0y - v0y * e0x);
  const d1x = pq1x * pq1x + pq1y * pq1y;
  const d1y = s * (v1x * e1y - v1y * e1x);
  const d2x = pq2x * pq2x + pq2y * pq2y;
  const d2y = s * (v2x * e2y - v2y * e2x);

  const minX = Math.min(d0x, d1x, d2x);
  const minY = Math.min(d0y, d1y, d2y);
  return -Math.sqrt(minX) * Math.sign(minY);
}

function sdSegment(px, py, ax, ay, bx, by, radius) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = clamp01((wx * vx + wy * vy) / (vx * vx + vy * vy));
  return Math.hypot(wx - vx * t, wy - vy * t) - radius;
}

/**
 * Sample the Surf Slide crest at normalized coordinates (u, v) in [0, 1]^2.
 * @param {number} u
 * @param {number} v
 * @param {{ opaqueBackground?: boolean }} options
 */
function sampleCrest(u, v, options = {}) {
  const px = u - 0.5;
  const py = v - 0.5;
  const aa = 0.0032; // crisp anti-aliasing edge width

  const cov = (sd) => 1 - smoothstep(-aa, aa, sd);

  let col = [0, 0, 0, 0];

  // Background badge: either full-bleed opaque Arctic sky (for iOS / Apple Touch)
  // or glossy squircle crest with transparent outer corners.
  const badgeDist = options.opaqueBackground
    ? -1
    : sdRoundedBox(px, py, 0, 0, 0.46, 0.46, 0.145);

  const badgeCov = options.opaqueBackground ? 1 : cov(badgeDist);
  if (badgeCov > 0) {
    // Rich Arctic sky-to-abyss gradient
    const gradT = clamp01(0.55 * u + 0.75 * v - 0.15);
    const skyTop = [0.055, 0.647, 0.914, 1]; // #0ea5e9
    const skyMid = [0.047, 0.35, 0.62, 1];
    const skyBot = [0.035, 0.16, 0.31, 1]; // #09294f
    let bg =
      gradT < 0.5
        ? mixColor(skyTop, skyMid, gradT * 2)
        : mixColor(skyMid, skyBot, (gradT - 0.5) * 2);

    // Subtle radial arctic glow behind penguin
    const glow = Math.exp(-((px * px + (py + 0.04) * (py + 0.04)) / 0.11));
    bg = mixColor(bg, [0.22, 0.74, 0.97, 1], glow * 0.38);

    // Top-left glossy specular sheen
    const sheenDist = sdEllipse(px, py, -0.14, -0.26, 0.42, 0.22, -0.35);
    const sheenCov = cov(sheenDist) * (1 - smoothstep(-0.38, 0.02, py));
    bg = mixColor(bg, [0.88, 0.97, 1.0, 1], sheenCov * 0.22);

    // Frost rim border inside squircle
    if (!options.opaqueBackground) {
      const rim =
        smoothstep(-0.022, -0.012, badgeDist) *
        (1 - smoothstep(-0.004, 0.004, badgeDist));
      bg = mixColor(bg, [0.86, 0.96, 1.0, 1], rim * 0.85);
    }

    col = over(col, bg, badgeCov);
  }

  if (badgeCov <= 0.001) {
    return col;
  }

  // Sweeping glossy ice-slide wave at bottom
  const waveY =
    0.16 + 0.055 * Math.sin(u * Math.PI * 2.1 - 0.4) - 0.03 * (u - 0.5);
  const waveTopDist = waveY - py;
  const waveCov = cov(waveTopDist) * badgeCov;
  if (waveCov > 0) {
    const waveGrad = clamp01((py - waveY) / 0.28);
    const waveCol = mixColor(
      [0.42, 0.88, 1.0, 1],
      [0.12, 0.56, 0.88, 1],
      waveGrad,
    );
    col = over(col, waveCol, waveCov * 0.95);

    // Bright icy crest line along wave edge
    const crestLine = Math.exp(-Math.pow((py - waveY) / 0.014, 2));
    col = over(col, [0.92, 0.99, 1.0, 1], crestLine * badgeCov * 0.85);
  }

  // Soft shadow on ice under penguin
  const iceShadowCov = cov(sdEllipse(px, py, 0.0, 0.225, 0.22, 0.045));
  col = over(col, [0.02, 0.14, 0.3, 1], iceShadowCov * 0.32 * badgeCov);

  // Penguin flippers (behind/side of body)
  const leftFlipper = cov(sdEllipse(px, py, -0.225, 0.045, 0.068, 0.145, 0.42));
  const rightFlipper = cov(sdEllipse(px, py, 0.225, 0.045, 0.068, 0.145, -0.42));
  const navyDark = [0.09, 0.14, 0.25, 1];
  const navyBody = [0.122, 0.176, 0.29, 1]; // #1f2d4a
  const navyHighlight = [0.22, 0.31, 0.48, 1];

  col = over(col, navyDark, Math.max(leftFlipper, rightFlipper) * badgeCov);

  // Cute orange feet
  const leftFoot = cov(sdEllipse(px, py, -0.095, 0.22, 0.068, 0.032, -0.1));
  const rightFoot = cov(sdEllipse(px, py, 0.095, 0.22, 0.068, 0.032, 0.1));
  col = over(col, [0.984, 0.573, 0.235, 1], Math.max(leftFoot, rightFoot) * badgeCov);

  // Penguin main torso + head silhouette
  const torsoDist = sdEllipse(px, py, 0, 0.025, 0.21, 0.235);
  const headDist = sdCircle(px, py, 0, -0.155, 0.155);
  const bodyDist = Math.min(torsoDist, headDist);
  const bodyCov = cov(bodyDist) * badgeCov;
  if (bodyCov > 0) {
    const shade = clamp01((px + 0.18) / 0.36);
    let bodyCol = mixColor(navyHighlight, navyBody, shade * 0.85);
    // Subtle top head sheen
    const headSheen = cov(sdEllipse(px, py, -0.05, -0.23, 0.08, 0.045, -0.3));
    bodyCol = mixColor(bodyCol, [0.38, 0.52, 0.72, 1], headSheen * 0.45);
    col = over(col, bodyCol, bodyCov);
  }

  // Snow-white belly
  const bellyDist = sdEllipse(px, py, 0, 0.055, 0.145, 0.175);
  const bellyCov = cov(bellyDist) * badgeCov;
  if (bellyCov > 0) {
    const bellyShade = clamp01((py + 0.12) / 0.36);
    const bellyCol = mixColor(
      [0.98, 0.995, 1.0, 1],
      [0.86, 0.93, 0.99, 1],
      bellyShade * 0.45,
    );
    col = over(col, bellyCol, bellyCov);
  }

  // Coral-orange scarf tail fluttering to the right
  const scarfTailDist = sdSegment(px, py, 0.09, -0.055, 0.26, 0.035, 0.036);
  const scarfTailCov = cov(scarfTailDist) * badgeCov;
  col = over(col, [0.9, 0.31, 0.2, 1], scarfTailCov);

  // Coral-orange scarf collar (exact capsule SDF for razor-sharp edges)
  const scarfCollarDist = sdSegment(px, py, -0.115, -0.06, 0.115, -0.06, 0.038);
  const scarfCollarCov = cov(scarfCollarDist) * badgeCov;
  if (scarfCollarCov > 0) {
    const scarfShade = clamp01((py + 0.09) / 0.07);
    const scarfCol = mixColor(
      [1.0, 0.48, 0.34, 1],
      [0.92, 0.32, 0.2, 1],
      scarfShade,
    );
    col = over(col, scarfCol, scarfCollarCov);
  }

  // Eyes (white sclera + dark pupils + crisp specular catchlights)
  const leftSclera = cov(sdCircle(px, py, -0.065, -0.17, 0.036));
  const rightSclera = cov(sdCircle(px, py, 0.065, -0.17, 0.036));
  col = over(col, [1, 1, 1, 1], Math.max(leftSclera, rightSclera) * badgeCov);

  const leftPupil = cov(sdCircle(px, py, -0.059, -0.17, 0.02));
  const rightPupil = cov(sdCircle(px, py, 0.059, -0.17, 0.02));
  col = over(
    col,
    [0.059, 0.09, 0.165, 1],
    Math.max(leftPupil, rightPupil) * badgeCov,
  );

  const leftCatch = cov(sdCircle(px, py, -0.066, -0.177, 0.0075));
  const rightCatch = cov(sdCircle(px, py, 0.052, -0.177, 0.0075));
  col = over(col, [1, 1, 1, 1], Math.max(leftCatch, rightCatch) * badgeCov);

  // Bright orange beak
  const beakDist = sdTriangle(
    px,
    py,
    -0.048,
    -0.135,
    0.048,
    -0.135,
    0.0,
    -0.072,
  );
  const beakCov = cov(beakDist) * badgeCov;
  if (beakCov > 0) {
    const beakCol =
      py > -0.115
        ? [0.976, 0.451, 0.086, 1]
        : [0.988, 0.59, 0.24, 1];
    col = over(col, beakCol, beakCov);
  }

  return col;
}

/**
 * Render an RGBA PNG buffer using 2x2 supersampling for ultra-clean edges.
 */
function renderIconPng(size, options = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = size <= 256 ? 3 : 2;
  const invTotal = 1 / (ss * ss);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const s = sampleCrest(u, v, options);
          r += s[0] * s[3];
          g += s[1] * s[3];
          b += s[2] * s[3];
          a += s[3];
        }
      }

      const outA = a * invTotal;
      const idx = (y * size + x) * 4;
      if (outA > 0.0001) {
        buf[idx] = Math.round(clamp01((r * invTotal) / outA) * 255);
        buf[idx + 1] = Math.round(clamp01((g * invTotal) / outA) * 255);
        buf[idx + 2] = Math.round(clamp01((b * invTotal) / outA) * 255);
        buf[idx + 3] = Math.round(clamp01(outA) * 255);
      } else {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
      }
    }
  }

  return encodePng(size, size, buf);
}

function buildFaviconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" role="img" aria-label="Surf Slide penguin crest">
  <defs>
    <linearGradient id="crest-ice" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0ea5e9" />
      <stop offset="55%" stop-color="#0b4f8a" />
      <stop offset="100%" stop-color="#09294f" />
    </linearGradient>
    <linearGradient id="crest-wave" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="100%" stop-color="#a5f3fc" />
    </linearGradient>
    <linearGradient id="crest-sheen" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.34" />
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
    </linearGradient>
  </defs>
  <rect x="6" y="6" width="148" height="148" rx="34" fill="url(#crest-ice)" stroke="#e0f2fe" stroke-width="4" />
  <ellipse cx="58" cy="38" rx="54" ry="26" transform="rotate(-18 58 38)" fill="url(#crest-sheen)" />
  <path d="M8 106 Q46 84 82 102 T152 96 L152 124 Q152 152 124 152 L36 152 Q8 152 8 124 Z" fill="url(#crest-wave)" opacity="0.94" />
  <path d="M8 106 Q46 84 82 102 T152 96" fill="none" stroke="#ecfeff" stroke-width="3" stroke-linecap="round" opacity="0.85" />
  <ellipse cx="80" cy="116" rx="34" ry="7" fill="#062348" opacity="0.3" />
  <ellipse cx="44" cy="87" rx="10" ry="22" transform="rotate(24 44 87)" fill="#17233b" />
  <ellipse cx="116" cy="87" rx="10" ry="22" transform="rotate(-24 116 87)" fill="#17233b" />
  <ellipse cx="65" cy="115" rx="11" ry="5" fill="#fb923c" />
  <ellipse cx="95" cy="115" rx="11" ry="5" fill="#fb923c" />
  <ellipse cx="80" cy="84" rx="34" ry="38" fill="#1f2d4a" />
  <circle cx="80" cy="55" r="25" fill="#1f2d4a" />
  <ellipse cx="80" cy="89" rx="23" ry="28" fill="#f7fbff" />
  <path d="M94 71 L122 86" stroke="#e64f33" stroke-width="11" stroke-linecap="round" />
  <ellipse cx="80" cy="70" rx="25" ry="7" fill="#ff6b4a" />
  <circle cx="70" cy="53" r="5.8" fill="#ffffff" />
  <circle cx="90" cy="53" r="5.8" fill="#ffffff" />
  <circle cx="70.8" cy="53" r="3.2" fill="#0f172a" />
  <circle cx="89.2" cy="53" r="3.2" fill="#0f172a" />
  <circle cx="69.5" cy="51.6" r="1.2" fill="#ffffff" />
  <circle cx="88" cy="51.6" r="1.2" fill="#ffffff" />
  <polygon points="72,58 88,58 80,69" fill="#fb923c" />
</svg>
`;
}

function main() {
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  fs.mkdirSync(TAURI_ICONS_DIR, { recursive: true });

  console.log("Generating Surf Slide SVG favicon...");
  fs.writeFileSync(path.join(PUBLIC_DIR, "favicon.svg"), buildFaviconSvg(), "utf8");

  console.log("Rendering 192x192 web favicon.png...");
  fs.writeFileSync(path.join(PUBLIC_DIR, "favicon.png"), renderIconPng(192));

  console.log("Rendering 180x180 opaque apple-touch-icon.png...");
  fs.writeFileSync(
    path.join(PUBLIC_DIR, "apple-touch-icon.png"),
    renderIconPng(180, { opaqueBackground: true }),
  );

  console.log("Rendering 1024x1024 master Surf Slide crest...");
  const masterIconPath = path.join(TAURI_ICONS_DIR, "icon.png");
  fs.writeFileSync(masterIconPath, renderIconPng(1024));

  console.log("Generating Tauri v2 cross-platform icon sets...");
  execFileSync(
    "tauri",
    ["icon", masterIconPath, "-o", TAURI_ICONS_DIR, "--ios-color", "#0c3559"],
    { cwd: APP_DIR, stdio: "inherit" },
  );

  console.log("All Surf Slide icons generated successfully.");
}

main();
