/**
 * Mera concept sheet generator.
 * Emits a standalone, editable SVG (design/mera-v1.svg).
 * Run: node design/build-mera.mjs
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'mera-v1.svg');

const W = 1280, H = 900;
const CX = 400, CY = 575, RX = 222, RY = 228;
const MIRROR_X = 800; // x' = 800 - x

/* ---------------- seeded random ---------------- */
let seed = 20261214;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const rr = (a, b) => a + (b - a) * rand();
const DEG = 180 / Math.PI;

/* ---------------- path helpers ---------------- */
const fmt = (n) => (Math.round(n * 10) / 10).toString();
const P = (x, y) => `${fmt(x)} ${fmt(y)}`;

function smoothClosedD(pts) {
  const n = pts.length;
  let d = `M ${P(pts[0].x, pts[0].y)}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    const c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${P(c1x, c1y)} ${P(c2x, c2y)} ${P(p2.x, p2.y)}`;
  }
  return d + ' Z';
}

// soft rounded fur lock, base at origin, pointing along +x, tip offset by bend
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

// one fur stroke: quadratic curve in absolute coordinates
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

/* ================================================================ geometry */
// body blob (slightly pear-shaped)
const bodyPts = [];
for (let i = 0; i < 56; i++) {
  const a = (i / 56) * Math.PI * 2;
  bodyPts.push({
    x: CX + RX * Math.cos(a) * (1 + 0.028 * Math.sin(a)),
    y: CY + RY * Math.sin(a) * (1 - 0.012 * Math.cos(a)),
  });
}
const bodyD = smoothClosedD(bodyPts);

/* ---------------- tail ---------------- */
const tailCtl = [
  { x: 520, y: 735, w: 165 },
  { x: 648, y: 752, w: 215 },
  { x: 756, y: 696, w: 238 },
  { x: 816, y: 578, w: 226 },
  { x: 810, y: 462, w: 178 },
  { x: 774, y: 372, w: 112 },
  { x: 726, y: 296, w: 30 },
];

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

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
tailSamples.push({ x: 726, y: 296, w: 30 });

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

/* ================================================================ defs */
const defs = `
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="0" y2="${H}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#E7DFF7"/>
    <stop offset="0.55" stop-color="#F1EAF8"/>
    <stop offset="1" stop-color="#F8F0F2"/>
  </linearGradient>
  <radialGradient id="blobA"><stop offset="0" stop-color="#CEC4F4" stop-opacity="0.6"/><stop offset="1" stop-color="#CEC4F4" stop-opacity="0"/></radialGradient>
  <radialGradient id="blobB"><stop offset="0" stop-color="#FFDAE2" stop-opacity="0.65"/><stop offset="1" stop-color="#FFDAE2" stop-opacity="0"/></radialGradient>
  <radialGradient id="blobC"><stop offset="0" stop-color="#D4E3FF" stop-opacity="0.55"/><stop offset="1" stop-color="#D4E3FF" stop-opacity="0"/></radialGradient>
  <radialGradient id="blobD"><stop offset="0" stop-color="#FFFFFF" stop-opacity="0.5"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>

  <radialGradient id="shadowGrad"><stop offset="0" stop-color="#6C5894" stop-opacity="0.30"/><stop offset="0.6" stop-color="#6C5894" stop-opacity="0.14"/><stop offset="1" stop-color="#6C5894" stop-opacity="0"/></radialGradient>

  <radialGradient id="bodyGrad" cx="${CX - 30}" cy="${CY - 20}" r="480" fx="${CX - 85}" fy="${CY - 115}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFFFF"/>
    <stop offset="0.5" stop-color="#FCF9F7"/>
    <stop offset="0.8" stop-color="#F2EDF6"/>
    <stop offset="1" stop-color="#DDD6EC"/>
  </radialGradient>
  <linearGradient id="pearlGrad" x1="${CX - 190}" y1="${CY + 230}" x2="${CX + 170}" y2="${CY - 220}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFD6CA" stop-opacity="0.30"/>
    <stop offset="0.45" stop-color="#FFFFFF" stop-opacity="0"/>
    <stop offset="1" stop-color="#CBDDFF" stop-opacity="0.30"/>
  </linearGradient>
  <radialGradient id="shadeGlow" cx="${CX + 70}" cy="${CY + 250}" r="300" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#9687BE" stop-opacity="0.24"/><stop offset="1" stop-color="#9687BE" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="hlGlow" cx="${CX - 140}" cy="${CY - 180}" r="260" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.35"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="bodyTuftGrad" x1="0" y1="640" x2="0" y2="845" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FBF8F6"/><stop offset="1" stop-color="#E8E2F1"/>
  </linearGradient>

  <linearGradient id="tailGrad" x1="680" y1="320" x2="900" y2="860" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFEFC"/>
    <stop offset="0.45" stop-color="#FCF9F7"/>
    <stop offset="0.78" stop-color="#EEE9F5"/>
    <stop offset="1" stop-color="#DDD6EC"/>
  </linearGradient>
  <radialGradient id="tailTipGlow" cx="730" cy="300" r="150" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#F7C4BA" stop-opacity="0.42"/><stop offset="1" stop-color="#F7C4BA" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="tailShade" cx="700" cy="850" r="260" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#7868A0" stop-opacity="0.20"/><stop offset="1" stop-color="#7868A0" stop-opacity="0"/>
  </radialGradient>

  <linearGradient id="earGrad" x1="0.1" y1="1" x2="0.7" y2="0">
    <stop offset="0" stop-color="#DDD6EC"/><stop offset="0.2" stop-color="#EDE8F5"/>
    <stop offset="0.55" stop-color="#FBF8F7"/><stop offset="1" stop-color="#FFFEFB"/>
  </linearGradient>
  <linearGradient id="innerEarGrad" x1="0" y1="1" x2="0.8" y2="0">
    <stop offset="0" stop-color="#EDB3AD"/><stop offset="0.5" stop-color="#F7D2CB"/><stop offset="1" stop-color="#FBE7E1"/>
  </linearGradient>

  <linearGradient id="lockGrad" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#E7E1F0"/><stop offset="0.45" stop-color="#F7F3F7"/><stop offset="1" stop-color="#FFFEFC"/>
  </linearGradient>
  <linearGradient id="lockGradCool" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#DCD5EA"/><stop offset="0.5" stop-color="#F2EEF7"/><stop offset="1" stop-color="#FDFBF9"/>
  </linearGradient>
  <radialGradient id="ruffShadow"><stop offset="0" stop-color="#7864A0" stop-opacity="0.20"/><stop offset="1" stop-color="#7864A0" stop-opacity="0"/></radialGradient>

  <linearGradient id="eyeGrad" x1="0" y1="490" x2="0" y2="594" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#3D2370"/><stop offset="0.42" stop-color="#6C44C2"/>
    <stop offset="0.78" stop-color="#A17AEC"/><stop offset="1" stop-color="#CBB0FA"/>
  </linearGradient>
  <radialGradient id="eyeGlow"><stop offset="0" stop-color="#E8D6FF" stop-opacity="0.55"/><stop offset="1" stop-color="#E8D6FF" stop-opacity="0"/></radialGradient>
  <linearGradient id="eyeShade" x1="0" y1="486" x2="0" y2="542" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#1C0A3C" stop-opacity="0.45"/><stop offset="1" stop-color="#1C0A3C" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="blushGrad"><stop offset="0" stop-color="#FF96AA" stop-opacity="0.55"/><stop offset="1" stop-color="#FF96AA" stop-opacity="0"/></radialGradient>

  <linearGradient id="ahogeGrad" x1="430" y1="235" x2="400" y2="365" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#FFFFFF"/><stop offset="0.6" stop-color="#F9F6F8"/><stop offset="1" stop-color="#EAE4F2"/>
  </linearGradient>
  <linearGradient id="pawGrad" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#FFFEFC"/><stop offset="0.65" stop-color="#F8F4F8"/><stop offset="1" stop-color="#E4DEEE"/>
  </linearGradient>

  <filter id="fuzzy" x="-10%" y="-10%" width="120%" height="120%">
    <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="n"/>
    <feDisplacementMap in="SourceGraphic" in2="n" scale="6" xChannelSelector="R" yChannelSelector="G"/>
  </filter>

  <clipPath id="bodyClip"><path d="${bodyD}"/></clipPath>
  <clipPath id="tailClip"><path d="${tailD}"/></clipPath>
  <clipPath id="innerEarClipL"><path d="M 282 462 C 258 392 228 276 206 200 Q 200 176 218 190 C 266 240 320 310 366 372 C 352 420 316 452 282 462 Z"/></clipPath>
  <clipPath id="eyeClip">
    <ellipse cx="${CX - 86}" cy="542" rx="45" ry="52"/>
    <ellipse cx="${CX + 86}" cy="542" rx="45" ry="52"/>
  </clipPath>
  <radialGradient id="calloutGrad"><stop offset="0" stop-color="#FFFDFB" stop-opacity="0.95"/><stop offset="1" stop-color="#F7F1F7" stop-opacity="0.9"/></radialGradient>
</defs>`;

/* ================================================================ background */
let bg = `<rect width="${W}" height="${H}" fill="url(#bg)"/>`;
bg += `<circle cx="1120" cy="140" r="520" fill="url(#blobA)"/>`;
bg += `<circle cx="1060" cy="820" r="460" fill="url(#blobB)"/>`;
bg += `<circle cx="220" cy="90" r="380" fill="url(#blobC)"/>`;
bg += `<circle cx="640" cy="470" r="430" fill="url(#blobD)"/>`;

// tiny dust dots
let dots = '';
for (let i = 0; i < 46; i++) {
  const x = rr(0, W), y = rr(0, H), s = rr(0.8, 2.4);
  dots += `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(s)}" fill="${i % 3 === 0 ? '#FFFFFF' : '#D9CEF2'}" opacity="${fmt(rr(0.25, 0.65))}"/>`;
}
bg += dots;
bg += `<path d="${starD(760, 120, 13)}" fill="#FFFFFF" opacity="0.9"/>`;
bg += `<path d="${starD(980, 300, 9)}" fill="#FFFFFF" opacity="0.8"/>`;
bg += `<path d="${starD(170, 240, 8)}" fill="#FFFFFF" opacity="0.75"/>`;
bg += `<path d="${starD(880, 500, 6)}" fill="#FFFFFF" opacity="0.7"/>`;
bg += `<path d="${starD(1160, 640, 7)}" fill="#FFFFFF" opacity="0.75"/>`;

/* ================================================================ shadow */
const shadow = `<ellipse cx="${CX + 30}" cy="826" rx="330" ry="56" fill="url(#shadowGrad)"/>`;

/* ================================================================ tail */
let tail = `<g filter="url(#fuzzy)"><path d="${tailD}" fill="url(#tailGrad)"/><path d="${tailD}" fill="none" stroke="#AA9ECD" stroke-opacity="0.26" stroke-width="2.4"/></g>`;
let tailIn = '';
tailIn += `<circle cx="730" cy="300" r="150" fill="url(#tailTipGlow)"/>`;
tailIn += `<circle cx="700" cy="850" r="260" fill="url(#tailShade)"/>`;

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
    const d = furD(x, y, ang + rr(-0.3, 0.3), rr(14, 32), rr(-0.2, 0.2));
    const c = rand();
    if (c < 0.45) tailWhite += d;
    else if (c < 0.8) tailLav += d;
    else tailCream += d;
  }
}
tailIn += `<path d="${tailWhite}" fill="none" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="2.2" stroke-linecap="round"/>`;
tailIn += `<path d="${tailLav}" fill="none" stroke="#968ABE" stroke-opacity="0.22" stroke-width="2.0" stroke-linecap="round"/>`;
tailIn += `<path d="${tailCream}" fill="none" stroke="#F8ECE8" stroke-opacity="0.55" stroke-width="1.9" stroke-linecap="round"/>`;

let tailTufts = '';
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
    tailTufts += lock(bx, by, angT, rr(15, 28) * (p.w / 220), rr(20, 30), rr(-0.4, 0.4), rand() < 0.5 ? 'url(#lockGrad)' : 'url(#lockGradCool)');
  }
}
tailTufts += lock(720, 300, -0.95, 42, 32, 0.15, 'url(#lockGrad)');

tail += `<g clip-path="url(#tailClip)">${tailIn}</g>${tailTufts}`;

/* ================================================================ ears */
const earOuterD = 'M 262 505 C 236 420 200 270 180 160 C 176 138 196 128 208 146 C 262 205 330 295 392 368 C 388 430 340 480 262 505 Z';
const earInnerD = 'M 282 462 C 258 392 228 276 206 200 Q 200 176 218 190 C 266 240 320 310 366 372 C 352 420 316 452 282 462 Z';

let earWispsA = '', earWispsB = '';
for (let i = 0; i < 14; i++) {
  const d = furD(
    276 + i * 5 + rr(-3, 3), 452 - i * 1.2,
    -1.95 + rr(-0.35, 0.35),
    rr(55, 130),
    rr(-0.15, 0.15)
  );
  if (i % 3 === 0) earWispsA += d;
  else earWispsB += d;
}

const earTufts =
  lock(300, 470, -1.35, 50, 24, -0.3, 'url(#lockGrad)') +
  lock(330, 462, -1.15, 56, 26, -0.35, 'url(#lockGrad)') +
  lock(360, 440, -0.95, 48, 22, -0.3, 'url(#lockGrad)');

const earL = `
  <g id="earL">
    <path d="${earOuterD}" fill="url(#earGrad)"/>
    <path d="${earInnerD}" fill="url(#innerEarGrad)"/>
    <g clip-path="url(#innerEarClipL)">
      <path d="${earWispsA}" fill="none" stroke="#FFF6F1" stroke-opacity="0.55" stroke-width="3.6" stroke-linecap="round"/>
      <path d="${earWispsB}" fill="none" stroke="#FFFAF7" stroke-opacity="0.4" stroke-width="4" stroke-linecap="round"/>
    </g>
    ${earTufts}
    <path d="${earOuterD}" fill="none" stroke="#AA9ECD" stroke-opacity="0.26" stroke-width="2.4"/>
  </g>`;

const ears = `${earL}<g transform="translate(${MIRROR_X} 0) scale(-1 1)"><use href="#earL"/></g>`;

/* ================================================================ body */
let furWhite = '', furLav = '';
for (let i = 0; i < 950; i++) {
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

let bodyTufts = '';
for (let i = 0; i < 15; i++) {
  const a = 0.19 * Math.PI + (i / 14) * 0.62 * Math.PI;
  const bx = CX + RX * Math.cos(a) * (1 + 0.028 * Math.sin(a)) * 0.985;
  const by = CY + RY * Math.sin(a) * (1 - 0.012 * Math.cos(a)) * 0.985;
  bodyTufts += lock(bx, by, a + rr(-0.12, 0.12) + 0.12, rr(22, 34), rr(28, 36), rr(-0.25, 0.25), 'url(#bodyTuftGrad)');
}

const body = `
  <g filter="url(#fuzzy)">
    <path d="${bodyD}" fill="url(#bodyGrad)"/>
    <path d="${bodyD}" fill="none" stroke="#AA9ECD" stroke-opacity="0.28" stroke-width="2.4"/>
  </g>
  <path d="${bodyD}" fill="url(#pearlGrad)"/>
  <g clip-path="url(#bodyClip)">
    <circle cx="${CX + 70}" cy="${CY + 250}" r="300" fill="url(#shadeGlow)"/>
    <circle cx="${CX - 140}" cy="${CY - 180}" r="260" fill="url(#hlGlow)"/>
    <path d="${furWhite}" fill="none" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="1.9" stroke-linecap="round"/>
    <path d="${furLav}" fill="none" stroke="#A094C3" stroke-opacity="0.13" stroke-width="1.7" stroke-linecap="round"/>
  </g>
  ${bodyTufts}`;

/* ================================================================ cheek tufts */
let cheekL = '';
cheekL += lock(258, 585, 2.42, 72, 28, 0.28, 'url(#lockGrad)');
cheekL += lock(246, 618, 2.55, 84, 29, 0.3, 'url(#lockGrad)');
cheekL += lock(254, 650, 2.68, 72, 27, 0.3, 'url(#lockGrad)');
cheekL += `<path d="${furD(262, 600, 2.5, 58, 0.15)} ${furD(252, 632, 2.6, 62, 0.15)} ${furD(262, 660, 2.7, 50, 0.15)}" fill="none" stroke="#A094C3" stroke-opacity="0.25" stroke-width="2" stroke-linecap="round"/>`;
const cheek = `<g id="cheekL">${cheekL}</g><g transform="translate(${MIRROR_X} 0) scale(-1 1)"><use href="#cheekL"/></g>`;

/* ================================================================ chest ruff */
let ruff = `<ellipse cx="${CX}" cy="700" rx="160" ry="46" fill="url(#ruffShadow)"/>`;
for (let i = 0; i < 9; i++) {
  const x = 256 + i * 36;
  const t = (x - CX) / 144;
  const y = 668 + 24 * (1 - t * t);
  ruff += lock(x, y, Math.PI / 2 - t * 0.62, rr(70, 82), 52, 0.12, 'url(#lockGrad)');
}
for (let i = 0; i < 7; i++) {
  const x = 300 + i * 33.5;
  const t = (x - CX) / 120;
  ruff += lock(x, 692 + 10 * (1 - t * t), Math.PI / 2 - t * 0.55, rr(62, 74), 46, 0.1, 'url(#lockGrad)');
}
for (let i = 0; i < 3; i++) {
  ruff += lock(370 + i * 30, 716, Math.PI / 2 + (i - 1) * 0.08, 62, 42, 0.08, 'url(#lockGrad)');
}
let ruffShade = '';
for (let i = 0; i < 16; i++) {
  ruffShade += furD(rr(285, 515), rr(698, 760), Math.PI / 2 + rr(-0.3, 0.3), rr(20, 38), rr(-0.15, 0.15));
}
ruff += `<path d="${ruffShade}" fill="none" stroke="#A094C3" stroke-opacity="0.22" stroke-width="2" stroke-linecap="round"/>`;

/* ================================================================ paws */
function paw(cx, cy) {
  return `<g>
    <ellipse cx="${cx}" cy="${cy}" rx="40" ry="27" fill="url(#pawGrad)" stroke="#AA9ECD" stroke-opacity="0.3" stroke-width="2"/>
    <ellipse cx="${cx}" cy="${cy + 7}" rx="15" ry="10" fill="#EFB7B1"/>
    <ellipse cx="${cx - 12}" cy="${cy - 9}" rx="5.4" ry="6.4" fill="#F2BFB8"/>
    <ellipse cx="${cx}" cy="${cy - 9}" rx="5.4" ry="6.4" fill="#F2BFB8"/>
    <ellipse cx="${cx + 12}" cy="${cy - 9}" rx="5.4" ry="6.4" fill="#F2BFB8"/>
  </g>`;
}
const paws = paw(300, 798) + paw(500, 798);

/* ================================================================ face */
const eyeX = [CX - 86, CX + 86];
let eyes = '';
for (const ex of eyeX) {
  eyes += `<ellipse cx="${ex}" cy="542" rx="45" ry="52" fill="url(#eyeGrad)"/>`;
}
let eyeInside = '';
for (const ex of eyeX) {
  eyeInside += `<circle cx="${ex}" cy="574" r="34" fill="url(#eyeGlow)"/>`;
  eyeInside += `<ellipse cx="${ex}" cy="546" rx="17" ry="25" fill="#220F42" fill-opacity="0.55"/>`;
}
eyeInside += `<rect x="250" y="485" width="300" height="57" fill="url(#eyeShade)"/>`;
for (const ex of eyeX) {
  eyeInside += `<ellipse cx="${ex - 15}" cy="523" rx="15" ry="18" transform="rotate(-17 ${ex - 15} 523)" fill="#FFFFFF" fill-opacity="0.95"/>`;
  eyeInside += `<circle cx="${ex + 15}" cy="560" r="6.5" fill="#FFFFFF" fill-opacity="0.85"/>`;
  eyeInside += `<path d="${starD(ex - 4, 538, 7)}" fill="#FFFFFF" fill-opacity="0.95"/>`;
}
let eyeOutline = '';
for (const ex of eyeX) {
  eyeOutline += `<ellipse cx="${ex}" cy="542" rx="45" ry="52" fill="none" stroke="#3E2668" stroke-opacity="0.55" stroke-width="3"/>`;
}
const faceEyes = `${eyes}<g clip-path="url(#eyeClip)">${eyeInside}</g>${eyeOutline}`;

const blushes = `<ellipse cx="${CX - 135}" cy="630" rx="44" ry="26" fill="url(#blushGrad)"/><ellipse cx="${CX + 135}" cy="630" rx="44" ry="26" fill="url(#blushGrad)"/>`;

const nose = `
  <path d="M 387 600 Q 400 594 413 600 Q 413 612 400 618 Q 387 612 387 600 Z" fill="#E8A6A0" stroke="#B47878" stroke-opacity="0.35" stroke-width="1.8"/>
  <ellipse cx="396" cy="602" rx="4.5" ry="2.6" transform="rotate(-11 396 602)" fill="#FFFFFF" fill-opacity="0.7"/>`;

const mouth = `<path d="M 386 623 Q 393 635 400 624.5 Q 407 635 414 623" fill="none" stroke="#8E7186" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>`;

/* ================================================================ ahoge */
const ahoge = `
  <path d="M 376 362 C 366 310 380 262 415 236 C 440 218 472 230 480 258 C 464 246 444 246 428 262 C 410 282 400 315 406 360 Z" fill="url(#ahogeGrad)" stroke="#AA9ECD" stroke-opacity="0.26" stroke-width="2"/>
  <path d="M 412 350 C 408 315 420 282 440 266" fill="none" stroke="#A094C3" stroke-opacity="0.28" stroke-width="2" stroke-linecap="round"/>
  <path d="M 372 360 C 356 326 352 302 346 280 C 360 292 372 310 382 342 Z" fill="#FDFBF8" stroke="#AA9ECD" stroke-opacity="0.26" stroke-width="2"/>`;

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
  <circle cx="1032" cy="690" r="62" fill="url(#calloutGrad)" stroke="#7864A5" stroke-opacity="0.25" stroke-width="1.5"/>
  <ellipse cx="1032" cy="704" rx="25" ry="18" fill="#EFB7B1"/>
  <ellipse cx="1010" cy="674" rx="9.5" ry="11.5" transform="rotate(-17 1010 674)" fill="#F2BFB8"/>
  <ellipse cx="1032" cy="670" rx="9.5" ry="11.5" fill="#F2BFB8"/>
  <ellipse cx="1054" cy="674" rx="9.5" ry="11.5" transform="rotate(17 1054 674)" fill="#F2BFB8"/>
  <text x="1032" y="782" text-anchor="middle" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="12" font-weight="600" fill="#8E7FB3">paw pads</text>`;

const sheet = `
  <text x="962" y="200" font-family="'Liberation Serif','DejaVu Serif',serif" font-size="74" font-style="italic" font-weight="700" fill="#5A4292">Mera</text>
  <line x1="962" y1="224" x2="1228" y2="224" stroke="#7864A5" stroke-opacity="0.3" stroke-width="1.5"/>
  <text x="964" y="252" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="12" font-weight="600" letter-spacing="1.8" fill="#8E7FB3">SOFT-BODY PET · BLOB FORM</text>
  ${notesSvg}
  <text x="964" y="490" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="12" font-weight="600" letter-spacing="1.6" fill="#8E7FB3">PALETTE</text>
  ${paletteSvg}
  ${callout}
  <text x="962" y="856" font-family="'DejaVu Sans','Liberation Sans',sans-serif" font-size="11" fill="#7864A5" fill-opacity="0.55">Mpet · character sheet v0.1 · 2026</text>`;

/* ================================================================ assemble */
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
${defs}
<title>Mera — character sheet v0.1</title>
<g id="background">${bg}</g>
<g id="ground-shadow">${shadow}</g>
<g id="tail">${tail}</g>
<g id="ears">${ears}</g>
<g id="body">${body}</g>
<g id="cheek-tufts">${cheek}</g>
<g id="chest-ruff">${ruff}</g>
<g id="paws">${paws}</g>
<g id="face">${faceEyes}${blushes}${nose}${mouth}</g>
<g id="ahoge">${ahoge}</g>
<g id="sheet">${sheet}</g>
</svg>
`;

writeFileSync(OUT, svg);
console.log('wrote', OUT, (svg.length / 1024).toFixed(1) + ' KB');
