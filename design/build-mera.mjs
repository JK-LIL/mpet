/**
 * Mera concept sheet v2 — generated as a standalone, editable SVG.
 * Run: node design/build-mera.mjs  ->  design/mera-v2.svg
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'mera-v2.svg');

const W = 1280, H = 900;
const CX = 400, CY = 552, RX = 226, RY = 238;
const MIRROR_X = 800;

/* ---------------- seeded random ---------------- */
let seed = 20261214;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const rr = (a, b) => a + (b - a) * rand();
const DEG = 180 / Math.PI;

/* ---------------- helpers ---------------- */
const fmt = (n) => (Math.round(n * 10) / 10).toString();
const P = (x, y) => `${fmt(x)} ${fmt(y)}`;

function smoothClosedD(pts) {
  const n = pts.length;
  let d = `M ${P(pts[0].x, pts[0].y)}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    d += ` C ${P(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6)} ${P(p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6)} ${P(p2.x, p2.y)}`;
  }
  return d + ' Z';
}

// soft fur lock: base at origin, pointing +x, blunt rounded tip, bent sideways by `bend`
function lockD(len, w, bend) {
  const ty = bend * len * 0.5;
  return (
    `M 0 ${fmt(-w / 2)} ` +
    `C ${fmt(len * 0.32)} ${fmt(-w * 0.6)} ${fmt(len * 0.78)} ${fmt(-w * 0.44 + ty * 0.25)} ${fmt(len - w * 0.24)} ${fmt(ty - w * 0.3)} ` +
    `Q ${fmt(len + w * 0.14)} ${fmt(ty)} ${fmt(len - w * 0.24)} ${fmt(ty + w * 0.3)} ` +
    `C ${fmt(len * 0.78)} ${fmt(w * 0.44 + ty * 0.25)} ${fmt(len * 0.32)} ${fmt(w * 0.6)} 0 ${fmt(w / 2)} Z`
  );
}
function lock(x, y, angleRad, len, w, bend, fill, extra = '') {
  return `<path d="${lockD(len, w, bend)}" transform="translate(${P(x, y)}) rotate(${fmt(angleRad * DEG)})" fill="${fill}"${extra}/>`;
}

function furD(x, y, angleRad, len, bend) {
  const cos = Math.cos(angleRad), sin = Math.sin(angleRad);
  const cx = x + len * 0.5 * cos - bend * len * sin;
  const cy = y + len * 0.5 * sin + bend * len * cos;
  const ex = x + len * cos - bend * len * 0.2 * sin;
  const ey = y + len * sin + bend * len * 0.2 * cos;
  return `M ${P(x, y)} Q ${P(cx, cy)} ${P(ex, ey)}`;
}

function starD(x, y, r) {
  return (
    `M ${P(x, y - r)} Q ${P(x + r * 0.18, y - r * 0.18)} ${P(x + r, y)} ` +
    `Q ${P(x + r * 0.18, y + r * 0.18)} ${P(x, y + r)} ` +
    `Q ${P(x - r * 0.18, y + r * 0.18)} ${P(x - r, y)} ` +
    `Q ${P(x - r * 0.18, y - r * 0.18)} ${P(x, y - r)} Z`
  );
}

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/* ================================================================ geometry */
// body blob: round, a touch heavier at the bottom
const bodyPts = [];
for (let i = 0; i < 60; i++) {
  const a = (i / 60) * Math.PI * 2;
  const sy = Math.sin(a), cx_ = Math.cos(a);
  bodyPts.push({
    x: CX + RX * cx_ * (1 + 0.03 * sy),
    y: CY + RY * sy * (1 - 0.02 * Math.max(0, sy)),
  });
}
const bodyD = smoothClosedD(bodyPts);

/* ---------------- tail centerline ---------------- */
const tailCtl = [
  { x: 520, y: 745, w: 168 },
  { x: 650, y: 764, w: 212 },
  { x: 762, y: 714, w: 236 },
  { x: 822, y: 592, w: 222 },
  { x: 814, y: 468, w: 182 },
  { x: 770, y: 368, w: 120 },
  { x: 714, y: 284, w: 32 },
];
const tailSamples = [];
for (let i = 0; i < tailCtl.length - 1; i++) {
  const c0 = tailCtl[Math.max(0, i - 1)], c1 = tailCtl[i], c2 = tailCtl[i + 1], c3 = tailCtl[Math.min(tailCtl.length - 1, i + 2)];
  for (let k = 0; k < 16; k++) {
    const t = k / 16;
    tailSamples.push({
      x: catmull(c0.x, c1.x, c2.x, c3.x, t),
      y: catmull(c0.y, c1.y, c2.y, c3.y, t),
      w: catmull(c0.w, c1.w, c2.w, c3.w, t),
    });
  }
}
tailSamples.push({ x: 714, y: 284, w: 32 });
const tailLeft = [], tailRight = [];
for (let i = 0; i < tailSamples.length; i++) {
  const p = tailSamples[i];
  const a = tailSamples[Math.max(0, i - 1)], b = tailSamples[Math.min(tailSamples.length - 1, i + 1)];
  let tx = b.x - a.x, ty = b.y - a.y;
  const tl = Math.hypot(tx, ty) || 1;
  tx /= tl; ty /= tl;
  const nx = -ty, ny = tx;
  tailLeft.push({ x: p.x + nx * p.w / 2, y: p.y + ny * p.w / 2 });
  tailRight.push({ x: p.x - nx * p.w / 2, y: p.y - ny * p.w / 2 });
}
const tailD = smoothClosedD(tailLeft.concat(tailRight.slice().reverse()));

/* ---------------- ear outlines ---------------- */
const eyeShapeD = 'M -43 4 C -40 -24 -22 -47 0 -47 C 22 -47 39 -30 43 -4 L 43 8 C 37 32 19 47 0 47 C -20 47 -37 30 -43 4 Z';

const earOuterD = 'M 252 505 C 228 418 196 272 176 158 C 172 136 194 124 208 146 C 262 206 330 296 396 366 C 392 432 338 482 252 505 Z';
const earInnerD = 'M 276 462 C 252 392 222 280 200 200 Q 194 176 214 190 C 262 242 318 312 364 372 C 350 422 312 452 276 462 Z';

/* ================================================================ defs */
const defs = `
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="0" y2="${H}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#E5DDF6"/>
    <stop offset="0.55" stop-color="#F0E9F7"/>
    <stop offset="1" stop-color="#F8EFF1"/>
  </linearGradient>
  <radialGradient id="blobA"><stop offset="0" stop-color="#CCC2F3" stop-opacity="0.55"/><stop offset="1" stop-color="#CCC2F3" stop-opacity="0"/></radialGradient>
  <radialGradient id="blobB"><stop offset="0" stop-color="#FFD8E0" stop-opacity="0.6"/><stop offset="1" stop-color="#FFD8E0" stop-opacity="0"/></radialGradient>
  <radialGradient id="blobC"><stop offset="0" stop-color="#D3E2FF" stop-opacity="0.5"/><stop offset="1" stop-color="#D3E2FF" stop-opacity="0"/></radialGradient>
  <radialGradient id="blobD"><stop offset="0" stop-color="#FFFFFF" stop-opacity="0.45"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>

  <radialGradient id="shadowGrad"><stop offset="0" stop-color="#6C5894" stop-opacity="0.28"/><stop offset="0.55" stop-color="#6C5894" stop-opacity="0.13"/><stop offset="1" stop-color="#6C5894" stop-opacity="0"/></radialGradient>

  <radialGradient id="bodyGrad" cx="${CX - 30}" cy="${CY - 30}" r="492" fx="${CX - 92}" fy="${CY - 122}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFFFF"/>
    <stop offset="0.42" stop-color="#FDFBF9"/>
    <stop offset="0.74" stop-color="#F4EFF6"/>
    <stop offset="0.92" stop-color="#E4DDF0"/>
    <stop offset="1" stop-color="#D3CAE4"/>
  </radialGradient>
  <linearGradient id="pearlGrad" x1="${CX - 190}" y1="${CY + 245}" x2="${CX + 175}" y2="${CY - 235}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFD8CC" stop-opacity="0.34"/>
    <stop offset="0.46" stop-color="#FFFFFF" stop-opacity="0"/>
    <stop offset="1" stop-color="#C9DCFF" stop-opacity="0.32"/>
  </linearGradient>
  <radialGradient id="shadeGlow" cx="${CX + 70}" cy="${CY + 255}" r="300" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#9384BC" stop-opacity="0.26"/><stop offset="1" stop-color="#9384BC" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="hlGlow" cx="${CX - 140}" cy="${CY - 180}" r="260" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.4"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="bodyTuftGrad" x1="0" y1="640" x2="0" y2="845" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FBF8F6"/><stop offset="1" stop-color="#E2DBEE"/>
  </linearGradient>

  <linearGradient id="tailGrad" x1="690" y1="290" x2="905" y2="850" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFEFC"/>
    <stop offset="0.4" stop-color="#FCF9F7"/>
    <stop offset="0.74" stop-color="#EFE9F5"/>
    <stop offset="1" stop-color="#D6CDE7"/>
  </linearGradient>
  <radialGradient id="tailTipGlow" cx="720" cy="290" r="150" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#F6C2B8" stop-opacity="0.4"/><stop offset="1" stop-color="#F6C2B8" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="tailShade" cx="690" cy="850" r="260" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#74649E" stop-opacity="0.22"/><stop offset="1" stop-color="#74649E" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="tailBaseShade" cx="610" cy="760" r="180" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#6C5C98" stop-opacity="0.2"/><stop offset="1" stop-color="#6C5C98" stop-opacity="0"/>
  </radialGradient>

  <linearGradient id="earGrad" x1="0.1" y1="1" x2="0.7" y2="0">
    <stop offset="0" stop-color="#DAD2EA"/><stop offset="0.22" stop-color="#ECE7F4"/>
    <stop offset="0.58" stop-color="#FBF8F7"/><stop offset="1" stop-color="#FFFEFB"/>
  </linearGradient>
  <linearGradient id="innerEarGrad" x1="0" y1="1" x2="0.8" y2="0">
    <stop offset="0" stop-color="#E7A9A4"/><stop offset="0.45" stop-color="#F5CCC5"/><stop offset="1" stop-color="#FBE6E0"/>
  </linearGradient>
  <radialGradient id="innerEarShade"><stop offset="0" stop-color="#C57E7C" stop-opacity="0.35"/><stop offset="1" stop-color="#C57E7C" stop-opacity="0"/></radialGradient>

  <linearGradient id="lockGrad" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#E3DCEF"/><stop offset="0.45" stop-color="#F6F2F7"/><stop offset="1" stop-color="#FFFEFC"/>
  </linearGradient>
  <linearGradient id="lockGradCool" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#D6CEE6"/><stop offset="0.5" stop-color="#F0ECF6"/><stop offset="1" stop-color="#FDFBF9"/>
  </linearGradient>
  <radialGradient id="ruffShadow"><stop offset="0" stop-color="#74629E" stop-opacity="0.22"/><stop offset="1" stop-color="#74629E" stop-opacity="0"/></radialGradient>
  <radialGradient id="cheekShade"><stop offset="0" stop-color="#7C6AA8" stop-opacity="0.2"/><stop offset="1" stop-color="#7C6AA8" stop-opacity="0"/></radialGradient>

  <linearGradient id="haunchGrad" x1="0.15" y1="0.05" x2="0.8" y2="1">
    <stop offset="0" stop-color="#FFFEFC"/><stop offset="0.4" stop-color="#FAF6F8"/>
    <stop offset="0.72" stop-color="#ECE6F3"/><stop offset="1" stop-color="#D8CFE9"/>
  </linearGradient>
  <linearGradient id="legGrad" x1="0" y1="676" x2="0" y2="832" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#E9E3F2"/><stop offset="0.16" stop-color="#F9F6F8"/>
    <stop offset="0.52" stop-color="#FFFEFC"/><stop offset="0.82" stop-color="#F4EFF6"/><stop offset="1" stop-color="#D9D0E9"/>
  </linearGradient>

  <linearGradient id="legTopShade" x1="0" y1="682" x2="0" y2="744" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#6E5A96" stop-opacity="0.28"/><stop offset="1" stop-color="#6E5A96" stop-opacity="0"/>
  </linearGradient>
  <linearGradient id="eyeGrad" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#2A1650"/>
    <stop offset="0.3" stop-color="#45298A"/>
    <stop offset="0.58" stop-color="#6E49C0"/>
    <stop offset="0.82" stop-color="#9E7AE6"/>
    <stop offset="1" stop-color="#C9ACF9"/>
  </linearGradient>
  <radialGradient id="eyeGlow"><stop offset="0" stop-color="#E9D8FF" stop-opacity="0.55"/><stop offset="1" stop-color="#E9D8FF" stop-opacity="0"/></radialGradient>
  <linearGradient id="eyeShade" x1="0" y1="-48" x2="0" y2="6" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#150830" stop-opacity="0.62"/><stop offset="1" stop-color="#150830" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="pupilGrad"><stop offset="0" stop-color="#0E051E"/><stop offset="0.62" stop-color="#1B0B38" stop-opacity="0.96"/><stop offset="1" stop-color="#1B0B38" stop-opacity="0"/></radialGradient>
  <radialGradient id="haunchShade"><stop offset="0" stop-color="#6C5A96" stop-opacity="0.24"/><stop offset="1" stop-color="#6C5A96" stop-opacity="0"/></radialGradient>
  <radialGradient id="earBaseShade"><stop offset="0" stop-color="#8A6A9A" stop-opacity="0.22"/><stop offset="1" stop-color="#8A6A9A" stop-opacity="0"/></radialGradient>
  <radialGradient id="blushGrad"><stop offset="0" stop-color="#FF9CAF" stop-opacity="0.42"/><stop offset="1" stop-color="#FF9CAF" stop-opacity="0"/></radialGradient>
  <radialGradient id="muzzleGlow"><stop offset="0" stop-color="#FFFFFF" stop-opacity="0.5"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>
  <linearGradient id="noseGrad" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#F0B8B2"/><stop offset="1" stop-color="#CF8D88"/>
  </linearGradient>

  <linearGradient id="ahogeGrad" x1="430" y1="205" x2="395" y2="325" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFFFF"/><stop offset="0.55" stop-color="#F9F6F8"/><stop offset="1" stop-color="#E7E0F1"/>
  </linearGradient>

  <radialGradient id="skinGrad"><stop offset="0" stop-color="#FAE0DA"/><stop offset="1" stop-color="#EDC3BD"/></radialGradient>
  <radialGradient id="calloutGrad"><stop offset="0" stop-color="#FFFDFB" stop-opacity="0.95"/><stop offset="1" stop-color="#F5EFF6" stop-opacity="0.9"/></radialGradient>

  <filter id="fuzzy" x="-6%" y="-6%" width="112%" height="112%">
    <feTurbulence type="fractalNoise" baseFrequency="0.038" numOctaves="2" seed="7" result="n"/>
    <feDisplacementMap in="SourceGraphic" in2="n" scale="6" xChannelSelector="R" yChannelSelector="G"/>
  </filter>
  <filter id="blur2" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2"/></filter>
  <filter id="blur4" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4"/></filter>
  <filter id="blur8" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="8"/></filter>

  <clipPath id="bodyClip"><path d="${bodyD}"/></clipPath>
  <clipPath id="tailClip"><path d="${tailD}"/></clipPath>
  <clipPath id="innerEarClipL"><path d="${earInnerD}"/></clipPath>
  <clipPath id="eyeClipLocal"><path d="${eyeShapeD}"/></clipPath>
</defs>`;

/* ================================================================ background */
let bg = `<rect width="${W}" height="${H}" fill="url(#bg)"/>`;
bg += `<circle cx="1110" cy="140" r="520" fill="url(#blobA)"/>`;
bg += `<circle cx="1070" cy="820" r="460" fill="url(#blobB)"/>`;
bg += `<circle cx="215" cy="90" r="380" fill="url(#blobC)"/>`;
bg += `<circle cx="640" cy="470" r="430" fill="url(#blobD)"/>`;
for (let i = 0; i < 44; i++) {
  const x = rr(0, W), y = rr(0, H), s = rr(0.8, 2.3);
  bg += `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(s)}" fill="${i % 3 === 0 ? '#FFFFFF' : '#D7CCEF'}" opacity="${fmt(rr(0.22, 0.6))}"/>`;
}
bg += `<path d="${starD(760, 118, 12)}" fill="#FFFFFF" opacity="0.85"/>`;
bg += `<path d="${starD(980, 296, 8)}" fill="#FFFFFF" opacity="0.7"/>`;
bg += `<path d="${starD(168, 236, 7)}" fill="#FFFFFF" opacity="0.7"/>`;
bg += `<path d="${starD(900, 520, 5.5)}" fill="#FFFFFF" opacity="0.65"/>`;
bg += `<path d="${starD(1160, 640, 6.5)}" fill="#FFFFFF" opacity="0.7"/>`;

/* ================================================================ ground shadow */
const shadow = `<ellipse cx="418" cy="832" rx="322" ry="55" fill="url(#shadowGrad)"/>`;

/* ================================================================ tail */
let tail = `<g filter="url(#fuzzy)">
  <path d="${tailD}" fill="url(#tailGrad)"/>
  <path d="${tailD}" fill="none" stroke="#8F80B5" stroke-opacity="0.24" stroke-width="2.2"/>
</g>`;

let tailIn = `<circle cx="720" cy="290" r="150" fill="url(#tailTipGlow)"/>`;
tailIn += `<circle cx="690" cy="850" r="260" fill="url(#tailShade)"/>`;
tailIn += `<circle cx="610" cy="760" r="180" fill="url(#tailBaseShade)"/>`;

let tailWhite = '', tailLav = '', tailCream = '';
for (let i = 6; i < tailSamples.length - 2; i++) {
  const p = tailSamples[i];
  const a = tailSamples[i - 1], b = tailSamples[i + 1];
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  for (let j = 0; j < 4; j++) {
    const u = rr(-0.42, 0.42);
    const nx = -Math.sin(ang), ny = Math.cos(ang);
    const x = p.x + nx * u * p.w;
    const y = p.y + ny * u * p.w;
    const d = furD(x, y, ang + rr(-0.3, 0.3), rr(14, 34), rr(-0.2, 0.2));
    const c = rand();
    if (c < 0.45) tailWhite += d;
    else if (c < 0.8) tailLav += d;
    else tailCream += d;
  }
}
tailIn += `<path d="${tailWhite}" fill="none" stroke="#FFFFFF" stroke-opacity="0.62" stroke-width="2.1" stroke-linecap="round"/>`;
tailIn += `<path d="${tailLav}" fill="none" stroke="#968ABE" stroke-opacity="0.2" stroke-width="1.9" stroke-linecap="round"/>`;
tailIn += `<path d="${tailCream}" fill="none" stroke="#F8ECE8" stroke-opacity="0.5" stroke-width="1.8" stroke-linecap="round"/>`;

let tailLocks = '';
// big soft clumps first
for (let i = 10; i < tailSamples.length - 8; i += 8) {
  for (let side = 0; side < 2; side++) {
    const p = tailSamples[i];
    const a = tailSamples[i - 1], b = tailSamples[i + 1];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const nx = -Math.sin(ang), ny = Math.cos(ang);
    const sgn = side === 0 ? 1 : -1;
    const bx = p.x + nx * sgn * p.w * 0.36;
    const by = p.y + ny * sgn * p.w * 0.36;
    const angT = Math.atan2(ny * sgn, nx * sgn) + rr(-0.3, 0.3) + (i > 40 ? -0.55 : 0);
    tailLocks += lock(bx, by, angT, rr(24, 36), rr(26, 36), rr(-0.35, 0.35), rand() < 0.5 ? 'url(#lockGrad)' : 'url(#lockGradCool)');
  }
}
// fine fluff along the edge
for (let i = 8; i < tailSamples.length - 6; i += 2) {
  for (let side = 0; side < 2; side++) {
    const p = tailSamples[i];
    const a = tailSamples[i - 1], b = tailSamples[i + 1];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const nx = -Math.sin(ang), ny = Math.cos(ang);
    const sgn = side === 0 ? 1 : -1;
    const bx = p.x + nx * sgn * p.w * 0.41;
    const by = p.y + ny * sgn * p.w * 0.41;
    const angT = Math.atan2(ny * sgn, nx * sgn) + rr(-0.35, 0.35) + (i > 40 ? -0.5 : 0);
    tailLocks += lock(bx, by, angT, rr(14, 26) * (p.w / 220), rr(19, 28), rr(-0.4, 0.4), rand() < 0.5 ? 'url(#lockGrad)' : 'url(#lockGradCool)');
  }
}
tailLocks += lock(712, 288, -1.0, 40, 30, 0.15, 'url(#lockGrad)');
tailLocks += lock(724, 300, -1.35, 44, 28, 0.2, 'url(#lockGradCool)');

tail += `<g clip-path="url(#tailClip)">${tailIn}</g>${tailLocks}`;

/* ================================================================ ears */
let earWispsA = '', earWispsB = '';
for (let i = 0; i < 20; i++) {
  const d = furD(
    272 + i * 5 + rr(-3, 3), 456 - i * 1.1,
    -1.92 + rr(-0.38, 0.38),
    rr(48, 132),
    rr(-0.22, 0.22)
  );
  if (i % 3 === 0) earWispsA += d;
  else earWispsB += d;
}
// a few short hairs rising from the inner edge
let earWispsC = '';
for (let i = 0; i < 7; i++) {
  earWispsC += furD(346 + rr(-8, 8), 410 - i * 6, -1.55 + rr(-0.3, 0.3), rr(22, 44), rr(-0.2, 0.2));
}

const earBaseShadow = `<ellipse cx="320" cy="470" rx="95" ry="42" fill="url(#earBaseShade)" filter="url(#blur8)"/>`;

const earL = `
  <g id="earL">
  <g transform="translate(320 470) scale(1.08 0.96) translate(-320 -470)">
    <g filter="url(#fuzzy)">
      <path d="${earOuterD}" fill="url(#earGrad)"/>
      <path d="${earOuterD}" fill="none" stroke="#8F80B5" stroke-opacity="0.22" stroke-width="2.2"/>
    </g>
    <path d="M 252 505 C 228 418 196 272 176 158 C 172 136 194 124 208 146" fill="none" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="3.5" stroke-linecap="round" filter="url(#blur2)"/>
    <path d="${earInnerD}" fill="url(#innerEarGrad)"/>
    <g clip-path="url(#innerEarClipL)">
      <ellipse cx="270" cy="455" rx="80" ry="60" fill="url(#innerEarShade)" filter="url(#blur8)"/>
      <path d="${earWispsA}" fill="none" stroke="#FFF6F1" stroke-opacity="0.6" stroke-width="3.4" stroke-linecap="round"/>
      <path d="${earWispsB}" fill="none" stroke="#FFFBF8" stroke-opacity="0.42" stroke-width="4" stroke-linecap="round"/>
      <path d="${earWispsC}" fill="none" stroke="#FFF6F1" stroke-opacity="0.5" stroke-width="3" stroke-linecap="round"/>
    </g>
    ${earBaseShadow}
    ${lock(294, 474, -1.42, 52, 24, -0.3, 'url(#lockGrad)')}
    ${lock(322, 464, -1.2, 58, 26, -0.35, 'url(#lockGrad)')}
    ${lock(350, 446, -1.0, 52, 24, -0.32, 'url(#lockGrad)')}
    ${lock(372, 416, -0.86, 44, 22, -0.28, 'url(#lockGrad)')}
  </g></g>`;

const ears = `${earL}<g transform="translate(${MIRROR_X} 0) scale(-1 1)"><use href="#earL"/></g>`;

/* ================================================================ haunches (behind body) */
function haunch() {
  let s = `<ellipse cx="252" cy="702" rx="104" ry="106" fill="url(#haunchGrad)"/>`;
  s += `<ellipse cx="252" cy="702" rx="104" ry="106" fill="none" stroke="#8F80B5" stroke-opacity="0.2" stroke-width="2"/>`;
  s += `<ellipse cx="228" cy="668" rx="52" ry="40" fill="#FFFFFF" fill-opacity="0.4" filter="url(#blur8)"/>`;
  s += `<ellipse cx="270" cy="795" rx="80" ry="40" fill="url(#haunchShade)" filter="url(#blur8)"/>`;
  let w = '', l = '';
  for (let i = 0; i < 34; i++) {
    const a = rr(0, Math.PI * 2), rd = Math.sqrt(rand()) * 0.92;
    const d = furD(252 + 104 * rd * Math.cos(a), 702 + 106 * rd * Math.sin(a), a + Math.PI / 2 + rr(-0.35, 0.35), rr(8, 17), rr(-0.2, 0.2));
    if (i % 2) w += d; else l += d;
  }
  s += `<path d="${w}" fill="none" stroke="#FFFFFF" stroke-opacity="0.4" stroke-width="1.8" stroke-linecap="round"/>`;
  s += `<path d="${l}" fill="none" stroke="#A094C3" stroke-opacity="0.12" stroke-width="1.6" stroke-linecap="round"/>`;
  return `<g id="haunchL">${s}</g>`;
}
const haunches = `${haunch()}<g transform="translate(${MIRROR_X} 0) scale(-1 1)"><use href="#haunchL"/></g>`;

/* ================================================================ body */
let furWhite = '', furLav = '', furClumpW = '', furClumpL = '';
for (let i = 0; i < 820; i++) {
  const a = rr(0, Math.PI * 2);
  const rad = Math.pow(rand(), 0.55) * 0.97;
  const px = CX + RX * Math.cos(a) * rad;
  const py = CY + RY * Math.sin(a) * rad;
  const dir = a + Math.PI / 2 + rr(-0.35, 0.35);
  const len = rr(6, 15) * (0.55 + rad * 0.6);
  const d = furD(px, py, dir, len, rr(-0.2, 0.2));
  if (rand() < 0.5) furWhite += d;
  else furLav += d;
}
for (let i = 0; i < 70; i++) {
  const a = rr(0, Math.PI * 2);
  const rad = Math.pow(rand(), 0.5) * 0.93;
  const px = CX + RX * Math.cos(a) * rad;
  const py = CY + RY * Math.sin(a) * rad;
  const dir = a + Math.PI / 2 + rr(-0.3, 0.3);
  const d = furD(px, py, dir, rr(26, 52), rr(-0.15, 0.15));
  if (rand() < 0.5) furClumpW += d;
  else furClumpL += d;
}

let bodyTufts = '';
for (let i = 0; i < 15; i++) {
  const a = 0.19 * Math.PI + (i / 14) * 0.62 * Math.PI;
  const bx = CX + RX * Math.cos(a) * (1 + 0.03 * Math.sin(a)) * 0.985;
  const by = CY + RY * Math.sin(a) * (1 - 0.02 * Math.max(0, Math.sin(a))) * 0.985;
  bodyTufts += lock(bx, by, a + rr(-0.12, 0.12) + 0.12, rr(20, 32), rr(28, 36), rr(-0.25, 0.25), 'url(#bodyTuftGrad)');
}

const body = `
  <g filter="url(#fuzzy)">
    <path d="${bodyD}" fill="url(#bodyGrad)"/>
    <path d="${bodyD}" fill="none" stroke="#8F80B5" stroke-opacity="0.22" stroke-width="2.2"/>
  </g>
  <path d="${bodyD}" fill="url(#pearlGrad)"/>
  <g clip-path="url(#bodyClip)">
    <circle cx="${CX + 70}" cy="${CY + 255}" r="300" fill="url(#shadeGlow)"/>
    <circle cx="${CX - 140}" cy="${CY - 180}" r="260" fill="url(#hlGlow)"/>
    <path d="${furClumpW}" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="5" stroke-linecap="round" filter="url(#blur2)"/>
    <path d="${furClumpL}" fill="none" stroke="#A094C3" stroke-opacity="0.09" stroke-width="5" stroke-linecap="round" filter="url(#blur2)"/>
    <path d="${furWhite}" fill="none" stroke="#FFFFFF" stroke-opacity="0.36" stroke-width="1.8" stroke-linecap="round"/>
    <path d="${furLav}" fill="none" stroke="#A094C3" stroke-opacity="0.11" stroke-width="1.6" stroke-linecap="round"/>
  </g>
  ${bodyTufts}`;

/* ================================================================ cheek tufts */
let cheekL = '';
cheekL += `<ellipse cx="290" cy="640" rx="92" ry="62" fill="url(#cheekShade)" filter="url(#blur8)"/>`;
cheekL += lock(272, 560, 2.4, 54, 24, 0.3, 'url(#lockGrad)');
cheekL += lock(258, 590, 2.47, 70, 27, 0.3, 'url(#lockGrad)');
cheekL += lock(250, 624, 2.6, 80, 28, 0.3, 'url(#lockGrad)');
cheekL += lock(258, 658, 2.74, 66, 25, 0.3, 'url(#lockGrad)');
cheekL += `<path d="${furD(264, 572, 2.46, 56, 0.15)} ${furD(254, 604, 2.57, 60, 0.15)} ${furD(256, 640, 2.68, 58, 0.15)} ${furD(266, 668, 2.78, 46, 0.15)}" fill="none" stroke="#9A8BC0" stroke-opacity="0.32" stroke-width="2.2" stroke-linecap="round"/>`;
const cheek = `<g id="cheekL">${cheekL}</g><g transform="translate(${MIRROR_X} 0) scale(-1 1)"><use href="#cheekL"/></g>`;

/* ================================================================ chest ruff */
let ruff = `<ellipse cx="${CX}" cy="686" rx="164" ry="48" fill="url(#ruffShadow)"/>`;
for (let i = 0; i < 9; i++) {
  const x = 256 + i * 36;
  const t = (x - CX) / 144;
  const y = 650 + 22 * (1 - t * t);
  ruff += lock(x, y, Math.PI / 2 - t * 0.62, rr(64, 76), 52, 0.12, 'url(#lockGrad)');
}
ruff += `<ellipse cx="400" cy="700" rx="120" ry="24" fill="#7C6AA8" fill-opacity="0.1" filter="url(#blur8)"/>`;
for (let i = 0; i < 7; i++) {
  const x = 300 + i * 33.5;
  const t = (x - CX) / 120;
  ruff += lock(x, 670 + 10 * (1 - t * t), Math.PI / 2 - t * 0.55, rr(58, 70), 46, 0.1, 'url(#lockGrad)');
}
for (let i = 0; i < 3; i++) {
  ruff += lock(370 + i * 30, 692, Math.PI / 2 + (i - 1) * 0.08, 58, 42, 0.08, 'url(#lockGrad)');
}
let ruffShade = '';
for (let i = 0; i < 18; i++) {
  ruffShade += furD(rr(282, 518), rr(674, 740), Math.PI / 2 + rr(-0.3, 0.3), rr(20, 38), rr(-0.15, 0.15));
}
ruff += `<path d="${ruffShade}" fill="none" stroke="#9A8BC0" stroke-opacity="0.26" stroke-width="2" stroke-linecap="round"/>`;

/* ================================================================ legs + paws */
function paw(cx) {
  const x = cx;
  let s = `<g>`;
  // contact shadow
  s += `<ellipse cx="${x}" cy="832" rx="56" ry="12" fill="#6C5894" fill-opacity="0.22" filter="url(#blur4)"/>`;
  // paw base
  s += `<ellipse cx="${x}" cy="796" rx="50" ry="30" fill="url(#legGrad)"/>`;
  // three toe lobes
  s += `<ellipse cx="${x - 27}" cy="812" rx="18" ry="17" fill="url(#legGrad)"/>`;
  s += `<ellipse cx="${x}" cy="817" rx="19" ry="17" fill="url(#legGrad)"/>`;
  s += `<ellipse cx="${x + 27}" cy="812" rx="18" ry="17" fill="url(#legGrad)"/>`;
  // toe-bottom shade
  s += `<ellipse cx="${x - 27}" cy="826" rx="14" ry="7" fill="#6C5C98" fill-opacity="0.16" filter="url(#blur2)"/>`;
  s += `<ellipse cx="${x}" cy="831" rx="15" ry="7" fill="#6C5C98" fill-opacity="0.16" filter="url(#blur2)"/>`;
  s += `<ellipse cx="${x + 27}" cy="826" rx="14" ry="7" fill="#6C5C98" fill-opacity="0.16" filter="url(#blur2)"/>`;
  // clefts between toes
  s += `<path d="M ${x - 15} 830 Q ${x - 20} 816 ${x - 15} 800" fill="none" stroke="#7C64A8" stroke-opacity="0.5" stroke-width="2.6" stroke-linecap="round"/>`;
  s += `<path d="M ${x + 15} 830 Q ${x + 20} 816 ${x + 15} 800" fill="none" stroke="#7C64A8" stroke-opacity="0.5" stroke-width="2.6" stroke-linecap="round"/>`;
  // toe highlights
  s += `<ellipse cx="${x - 27}" cy="806" rx="11" ry="6" fill="#FFFFFF" fill-opacity="0.45" filter="url(#blur2)"/>`;
  s += `<ellipse cx="${x}" cy="809" rx="12" ry="6" fill="#FFFFFF" fill-opacity="0.45" filter="url(#blur2)"/>`;
  s += `<ellipse cx="${x + 27}" cy="806" rx="11" ry="6" fill="#FFFFFF" fill-opacity="0.45" filter="url(#blur2)"/>`;
  // wrist fur tumbling over the paw top
  s += lock(x - 30, 770, 1.3, 36, 28, 0.12, 'url(#lockGrad)');
  s += lock(x - 10, 760, 1.5, 38, 30, 0.08, 'url(#lockGrad)');
  s += lock(x + 12, 760, 1.64, 38, 30, 0.08, 'url(#lockGrad)');
  s += lock(x + 32, 770, 1.86, 34, 28, 0.12, 'url(#lockGrad)');
  s += `</g>`;
  return s;
}
const paws = paw(338) + paw(462);

/* ================================================================ face */
function eye(ex, sx) {
  const ey = 520;
  let s = `<g transform="translate(${ex} ${ey}) scale(${sx} 1)">`;
  s += `<g clip-path="url(#eyeClipLocal)">`;
  s += `<path d="${eyeShapeD}" fill="url(#eyeGrad)"/>`;
  for (let k = 0; k < 30; k++) {
    const a = (k / 30) * Math.PI * 2 + rr(-0.06, 0.06);
    const r1 = rr(0.62, 0.7), r2 = rr(0.86, 0.95);
    s += `<line x1="${fmt(43 * r1 * Math.cos(a))}" y1="${fmt(47 * r1 * Math.sin(a))}" x2="${fmt(43 * r2 * Math.cos(a))}" y2="${fmt(47 * r2 * Math.sin(a))}" stroke="${k % 2 ? '#E4D3FF' : '#170A30'}" stroke-opacity="${k % 2 ? 0.14 : 0.2}" stroke-width="1.1" stroke-linecap="round"/>`;
  }
  s += `<rect x="-52" y="-52" width="104" height="64" fill="url(#eyeShade)"/>`;
  s += `<circle cx="0" cy="28" r="34" fill="url(#eyeGlow)"/>`;
  s += `<ellipse cx="0" cy="2" rx="16.5" ry="25" fill="url(#pupilGrad)"/>`;
  const hx = -sx * 14, hy = -16;
  s += `<ellipse cx="${hx}" cy="${hy}" rx="19" ry="21" fill="#FFFFFF" fill-opacity="0.16"/>`;
  s += `<ellipse cx="${hx}" cy="${hy}" rx="12" ry="14" transform="rotate(${fmt(-14 * sx)} ${hx} ${hy})" fill="#FFFFFF" fill-opacity="0.93"/>`;
  s += `<circle cx="${sx * 17}" cy="17" r="5.4" fill="#FFFFFF" fill-opacity="0.85"/>`;
  s += `<circle cx="${-sx * 23}" cy="8" r="2.1" fill="#FFFFFF" fill-opacity="0.5"/>`;
  s += `</g>`;
  s += `<path d="${eyeShapeD}" fill="none" stroke="#1F103F" stroke-opacity="0.45" stroke-width="2.6"/>`;
  s += `<path d="M -43 4 C -40 -24 -22 -47 0 -47 C 22 -47 39 -30 43 -4" fill="none" stroke="#2B1848" stroke-width="4" stroke-linecap="round"/>`;
  s += `<path d="M 43 8 C 37 32 19 47 0 47 C -20 47 -37 30 -43 4" fill="none" stroke="#6E54A0" stroke-opacity="0.35" stroke-width="1.6" stroke-linecap="round"/>`;
  s += `<path d="M -34 -36 Q -2 -66 34 -34" fill="none" stroke="#A794C8" stroke-opacity="0.4" stroke-width="2" stroke-linecap="round"/>`;
  s += `</g>`;
  return s;
}
const eyes = eye(312, -1) + eye(488, 1);

const face = `
  ${eyes}
  <ellipse cx="284" cy="604" rx="44" ry="24" fill="url(#blushGrad)" filter="url(#blur4)"/>
  <ellipse cx="516" cy="604" rx="44" ry="24" fill="url(#blushGrad)" filter="url(#blur4)"/>
  <ellipse cx="400" cy="606" rx="82" ry="56" fill="url(#muzzleGlow)"/>
  ${[[360, 604], [353, 613], [359, 621], [440, 604], [447, 613], [441, 621]]
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.7" fill="#9E86B5" fill-opacity="0.42"/>`)
    .join('')}
  <ellipse cx="400" cy="636" rx="34" ry="12" fill="#6E5A96" fill-opacity="0.1" filter="url(#blur4)"/>
  <path d="M 385 588 Q 400 578 415 588 Q 417 599 400 607 Q 383 599 385 588 Z" fill="url(#noseGrad)" stroke="#A97070" stroke-opacity="0.35" stroke-width="1.6"/>
  <path d="M 392 594 q 3 3 1 6" fill="none" stroke="#9E6666" stroke-opacity="0.55" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M 408 594 q -3 3 -1 6" fill="none" stroke="#9E6666" stroke-opacity="0.55" stroke-width="1.8" stroke-linecap="round"/>
  <ellipse cx="394" cy="589" rx="4" ry="2.2" transform="rotate(-15 394 589)" fill="#FFFFFF" fill-opacity="0.65"/>
  <path d="M 400 607 L 400 614" fill="none" stroke="#8B6E84" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M 377 614 Q 388.5 626 400 615 Q 411.5 626 423 614" fill="none" stroke="#8B6E84" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`;

/* ================================================================ ahoge */
const ahoge = `
  <path d="M 388 320 C 380 278 392 244 422 218 C 446 198 478 206 492 236 C 474 226 454 232 440 250 C 422 274 414 296 418 320 Z" fill="url(#ahogeGrad)" stroke="#8F80B5" stroke-opacity="0.22" stroke-width="1.8"/>
  <path d="M 428 300 C 424 274 436 248 458 234" fill="none" stroke="#9A8BC0" stroke-opacity="0.3" stroke-width="2" stroke-linecap="round"/>
  <path d="M 382 318 C 368 290 364 266 352 248 C 368 258 380 278 392 304 Z" fill="#FDFBF8" stroke="#8F80B5" stroke-opacity="0.22" stroke-width="1.8"/>`;

/* ================================================================ sheet */
const notes = [
  'violet eyes',
  'pearl-white fur',
  'peach inner ears &amp; paw pads',
  'ahoge · chest ruff · cheek tufts',
  'big fluffy tail',
];
let notesSvg = '';
notes.forEach((n, i) => {
  const y = 302 + i * 30;
  notesSvg += `<circle cx="968" cy="${y - 4}" r="3.4" fill="#9B84D8"/>`;
  notesSvg += `<text x="984" y="${y}" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="13" fill="#6D5A93">${n}</text>`;
});

const swatches = [
  ['#FDFBF7', 'fur'],
  ['#F3ECE4', 'cream'],
  ['#D9D2EC', 'lavender'],
  ['#7C55D0', 'violet'],
  ['#F2BDB7', 'peach'],
];
let paletteSvg = '';
swatches.forEach((s, i) => {
  const x = 964 + i * 47, y = 522;
  paletteSvg += `<circle cx="${x}" cy="${y}" r="17" fill="${s[0]}" stroke="#6E5A96" stroke-opacity="0.22" stroke-width="1.5"/>`;
  paletteSvg += `<text x="${x}" y="${y + 32}" text-anchor="middle" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="10" fill="#8E7FB3">${s[1]}</text>`;
});

const callout = `
  <circle cx="1020" cy="700" r="64" fill="url(#calloutGrad)" stroke="#7864A5" stroke-opacity="0.25" stroke-width="1.5"/>
  <ellipse cx="1020" cy="722" rx="35" ry="31" fill="url(#skinGrad)" stroke="#B27E7E" stroke-opacity="0.28" stroke-width="1.2"/>
  <ellipse cx="1000" cy="710" rx="7.6" ry="9.6" transform="rotate(-18 1000 710)" fill="#E8A6A0"/>
  <ellipse cx="1013" cy="702" rx="7.6" ry="9.8" fill="#E8A6A0"/>
  <ellipse cx="1029" cy="702" rx="7.6" ry="9.8" fill="#E8A6A0"/>
  <ellipse cx="1042" cy="710" rx="7.6" ry="9.6" transform="rotate(18 1042 710)" fill="#E8A6A0"/>
  <path d="M 1002 726 Q 1020 710 1038 726 Q 1035 744 1020 748 Q 1005 744 1002 726 Z" fill="#E8A6A0"/>
  <ellipse cx="996" cy="706" rx="2.4" ry="2.8" fill="#FFFFFF" fill-opacity="0.35"/>
  <ellipse cx="1008" cy="699" rx="2.2" ry="2.6" fill="#FFFFFF" fill-opacity="0.3"/>
  <text x="1020" y="792" text-anchor="middle" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="12" font-weight="600" fill="#8E7FB3">paw pads</text>`;

const sheet = `
  <text x="962" y="196" font-family="'Liberation Serif','DejaVu Serif',serif" font-size="74" font-style="italic" font-weight="700" fill="#5A4292">Mera</text>
  <line x1="962" y1="222" x2="1228" y2="222" stroke="#7864A5" stroke-opacity="0.3" stroke-width="1.5"/>
  <text x="964" y="250" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="12" font-weight="600" letter-spacing="1.8" fill="#8E7FB3">SOFT-BODY PET · BLOB FORM</text>
  ${notesSvg}
  <text x="964" y="490" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="12" font-weight="600" letter-spacing="1.6" fill="#8E7FB3">PALETTE</text>
  ${paletteSvg}
  ${callout}
  <text x="962" y="856" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="11" fill="#7864A5" fill-opacity="0.55">Mpet · character sheet v0.2 · 2026</text>`;

/* ================================================================ assemble */
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
${defs}
<title>Mera — character sheet v0.2</title>
<g id="background">${bg}</g>
<g id="ground-shadow">${shadow}</g>
<g id="tail">${tail}</g>
<g id="haunches">${haunches}</g>
<g id="ears">${ears}</g>
<g id="body">${body}</g>
<g id="cheek-tufts">${cheek}</g>
<g id="paws">${paws}</g>
<g id="chest-ruff">${ruff}</g>
<g id="face">${face}</g>
<g id="ahoge">${ahoge}</g>
<g id="sheet">${sheet}</g>
</svg>
`;

writeFileSync(OUT, svg);
console.log('wrote', OUT, (svg.length / 1024).toFixed(1) + ' KB');
