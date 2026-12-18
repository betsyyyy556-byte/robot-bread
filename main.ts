// A friendly robot proudly holding a hilariously lopsided sourdough loaf.
// Original poster illustration rendered from scratch: SDF shapes, gradients,
// soft shadows, 2x supersampling. No dependencies, deterministic.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const W = 1024, H = 1024, SS = 2;
const CW = W * SS, CH = H * SS;
const buf = new Float32Array(CW * CH * 4);

type RGBA = [number, number, number, number];
const C = (hex: string, a = 1): RGBA => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255, a];
const mix = (a: RGBA, b: RGBA, t: number): RGBA =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

// Paint every pixel in bbox where sdf(x,y) <= feather, AA by distance.
function paint(x0: number, y0: number, x1: number, y1: number,
  sdf: (x: number, y: number) => number,
  color: (x: number, y: number) => RGBA, feather = 1.2) {
  const ix0 = Math.max(0, Math.floor(x0 * SS)), ix1 = Math.min(CW - 1, Math.ceil(x1 * SS));
  const iy0 = Math.max(0, Math.floor(y0 * SS)), iy1 = Math.min(CH - 1, Math.ceil(y1 * SS));
  for (let iy = iy0; iy <= iy1; iy++) {
    const y = (iy + 0.5) / SS;
    for (let ix = ix0; ix <= ix1; ix++) {
      const x = (ix + 0.5) / SS;
      const d = sdf(x, y);
      if (d > feather) continue;
      const cov = clamp01(0.5 - d / (2 * feather) + 0.5) * clamp01((feather - d) / feather + 0.5);
      const col = color(x, y);
      const a = col[3] * Math.min(1, cov);
      if (a <= 0) continue;
      const i = (iy * CW + ix) * 4;
      buf[i] = col[0] * a + buf[i]! * (1 - a);
      buf[i + 1] = col[1] * a + buf[i + 1]! * (1 - a);
      buf[i + 2] = col[2] * a + buf[i + 2]! * (1 - a);
      buf[i + 3] = a + buf[i + 3]! * (1 - a);
    }
  }
}

const gradY = (top: RGBA, bot: RGBA, y0: number, y1: number) =>
  (_x: number, y: number) => mix(top, bot, clamp01((y - y0) / (y1 - y0)));
const solid = (c: RGBA) => () => c;
const radial = (inner: RGBA, outer: RGBA, cx: number, cy: number, r: number) =>
  (x: number, y: number) => mix(inner, outer, clamp01(Math.hypot(x - cx, y - cy) / r));

function ellipse(cx: number, cy: number, rx: number, ry: number, color: (x: number, y: number) => RGBA, rot = 0, feather = 1.2) {
  const R = Math.max(rx, ry) + feather + 2;
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  paint(cx - R, cy - R, cx + R, cy + R, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const lx = dx * cos - dy * sin, ly = dx * sin + dy * cos;
    const k = Math.hypot(lx / rx, ly / ry);
    return (k - 1) * Math.min(rx, ry);
  }, color, feather);
}
const circle = (cx: number, cy: number, r: number, color: (x: number, y: number) => RGBA, feather = 1.2) =>
  ellipse(cx, cy, r, r, color, 0, feather);

function rrect(cx: number, cy: number, w: number, h: number, r: number, color: (x: number, y: number) => RGBA, rot = 0, feather = 1.2) {
  const R = Math.hypot(w, h) / 2 + feather + 2;
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  paint(cx - R, cy - R, cx + R, cy + R, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const lx = Math.abs(dx * cos - dy * sin) - (w / 2 - r);
    const ly = Math.abs(dx * sin + dy * cos) - (h / 2 - r);
    return Math.hypot(Math.max(lx, 0), Math.max(ly, 0)) + Math.min(Math.max(lx, ly), 0) - r;
  }, color, feather);
}

function capsule(x1: number, y1: number, x2: number, y2: number, r: number, color: (x: number, y: number) => RGBA, feather = 1.2) {
  const vx = x2 - x1, vy = y2 - y1, len2 = vx * vx + vy * vy;
  paint(Math.min(x1, x2) - r - 3, Math.min(y1, y2) - r - 3, Math.max(x1, x2) + r + 3, Math.max(y1, y2) + r + 3,
    (x, y) => {
      const t = clamp01(((x - x1) * vx + (y - y1) * vy) / len2);
      return Math.hypot(x - (x1 + vx * t), y - (y1 + vy * t)) - r;
    }, color, feather);
}

// Blob: union of circles (metaball-ish via min distance), smooth silhouette.
function blob(circles: [number, number, number][], color: (x: number, y: number) => RGBA, feather = 1.2) {
  const x0 = Math.min(...circles.map(c => c[0] - c[2])) - 3, x1 = Math.max(...circles.map(c => c[0] + c[2])) + 3;
  const y0 = Math.min(...circles.map(c => c[1] - c[2])) - 3, y1 = Math.max(...circles.map(c => c[1] + c[2])) + 3;
  paint(x0, y0, x1, y1, (x, y) => Math.min(...circles.map(c => Math.hypot(x - c[0], y - c[1]) - c[2])), color, feather);
}

function poly(points: [number, number][], color: (x: number, y: number) => RGBA, feather = 1.2) {
  const x0 = Math.min(...points.map(p => p[0])) - 3, x1 = Math.max(...points.map(p => p[0])) + 3;
  const y0 = Math.min(...points.map(p => p[1])) - 3, y1 = Math.max(...points.map(p => p[1])) + 3;
  paint(x0, y0, x1, y1, (x, y) => {
    let d = Infinity, inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i]!, [xj, yj] = points[j]!;
      const vx = xj - xi, vy = yj - yi;
      const t = clamp01(((x - xi) * vx + (y - yi) * vy) / (vx * vx + vy * vy));
      d = Math.min(d, Math.hypot(x - (xi + vx * t), y - (yi + vy * t)));
      if ((yi > y) !== (yj > y) && x < xi + ((y - yi) / (yj - yi)) * vx) inside = !inside;
    }
    return inside ? -d : d;
  }, color, feather);
}

// Soft shadow: repeated feathered ellipse layers.
function shadow(cx: number, cy: number, rx: number, ry: number, strength = 0.28) {
  for (let i = 5; i >= 1; i--) {
    ellipse(cx, cy, rx * (0.7 + i * 0.09), ry * (0.7 + i * 0.12), solid(C('#5a2d16', strength / 5)), 0, 14);
  }
}

// Deterministic pseudo-random for dust/sparkles.
let seed = 1234567;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

// ---------------------------------------------------------------- scene ----
// Background wall: warm cream to peach.
paint(0, 0, W, H, () => -10, gradY(C('#fdeeda'), C('#f6c99b'), 0, H));
// Big arched window glow behind robot.
blob([[512, 430, 330], [512, 640, 330]], radial(C('#fff6dd'), C('#f9d9a8'), 512, 430, 420));
blob([[512, 430, 300], [512, 640, 300]], radial(C('#fffaf0'), C('#fbe3b8'), 512, 400, 400));
// Window mullions (soft, behind subject).
capsule(512, 140, 512, 760, 7, solid(C('#e8b57e', 0.55)));
capsule(235, 430, 790, 430, 7, solid(C('#e8b57e', 0.55)));
// Sun rays.
for (const [x, a] of [[330, 0.10], [512, 0.13], [695, 0.10]] as [number, number][]) {
  poly([[x - 55, 130], [x + 55, 130], [x + 150, 820], [x - 150, 820]], solid(C('#fff3cf', a)), 30);
}
// Bunting across top.
capsule(40, 58, 512, 118, 3.5, solid(C('#b96a44', 0.8)));
capsule(512, 118, 985, 58, 3.5, solid(C('#b96a44', 0.8)));
const buntCols = ['#e4572e', '#f2a03d', '#7fb069', '#4d96ff', '#e4572e', '#f2a03d', '#7fb069', '#4d96ff'];
for (let i = 0; i < 8; i++) {
  const t = (i + 0.5) / 8;
  const x = 40 + (985 - 40) * t;
  const y = 58 + 60 * Math.sin(Math.PI * t) + 4;
  poly([[x - 34, y], [x + 34, y], [x, y + 58]], solid(C(buntCols[i]!, 0.92)));
}
// Hanging lamps.
for (const lx of [150, 875]) {
  capsule(lx, 0, lx, 150, 4, solid(C('#8a5a3b')));
  poly([[lx - 52, 205], [lx + 52, 205], [lx + 24, 148], [lx - 24, 148]], gradY(C('#e4572e'), C('#c2431f'), 148, 205));
  circle(lx, 212, 17, radial(C('#fff6c9'), C('#ffd166', 0.15), lx, 212, 40), 8);
  circle(lx, 212, 55, solid(C('#ffd166', 0.13)), 40);
}
// Side shelves with jars & loaves (kept simple, out of focus feel).
function shelf(x: number, y: number, flip: number) {
  shadow(x, y + 16, 105, 12, 0.18);
  rrect(x, y, 215, 17, 8, gradY(C('#b5794a'), C('#8a5a3b'), y - 8, y + 9));
  const items: [number, string][] = [[-72, '#f2a03d'], [-24, '#e4572e'], [26, '#7fb069'], [74, '#d9a05b']];
  for (const [dx, col] of items) {
    const ix = x + dx * flip;
    if (col === '#d9a05b') { // mini loaf
      ellipse(ix, y - 24, 34, 21, gradY(C('#e8a856'), C('#b96a2e'), y - 45, y - 4));
      capsule(ix - 14, y - 34, ix - 4, y - 26, 3.5, solid(C('#f6d29a')));
      capsule(ix + 2, y - 36, ix + 12, y - 28, 3.5, solid(C('#f6d29a')));
    } else { // jar
      rrect(ix, y - 34, 40, 52, 10, gradY(C(col), C(col), y - 60, y - 8));
      rrect(ix, y - 34, 40, 52, 10, gradY(C('#ffffff', 0.30), C('#ffffff', 0.02), y - 60, y - 8));
      rrect(ix, y - 64, 34, 12, 5, solid(C('#8a5a3b')));
    }
  }
}
shelf(128, 352, 1);
shelf(128, 512, 1);
shelf(898, 560, -1);

// Floor: wooden planks + rug.
paint(0, 812, W, H, () => -10, gradY(C('#c98a56'), C('#9c6238'), 812, H));
for (let i = 0; i < 6; i++) capsule(0, 848 + i * 34, W, 848 + i * 34, 2, solid(C('#7d4e2a', 0.5)));
for (let i = 0; i < 9; i++) capsule(i * 128 + 40, 812, i * 128 - 30, H, 2, solid(C('#7d4e2a', 0.35)));
ellipse(512, 928, 330, 72, gradY(C('#e4572e'), C('#c2431f'), 856, 1000));
ellipse(512, 928, 292, 58, solid(C('#f2a03d', 0.85)));
ellipse(512, 928, 252, 45, solid(C('#fdeeda', 0.9)));
shadow(512, 905, 215, 34, 0.35);

// Flour sack left, bowl of eggs right.
shadow(168, 892, 88, 20, 0.3);
blob([[168, 828, 72], [140, 862, 58], [198, 862, 58]], gradY(C('#f3e2c2'), C('#d9bd8f'), 756, 920));
ellipse(168, 772, 58, 24, gradY(C('#fffaf0'), C('#e8d5ae'), 748, 796));
rrect(168, 838, 92, 46, 10, solid(C('#e4572e', 0.92)));
circle(168, 838, 15, solid(C('#fdeeda')));
capsule(160, 830, 176, 846, 4, solid(C('#e4572e')));
capsule(176, 830, 160, 846, 4, solid(C('#e4572e')));
shadow(862, 898, 92, 20, 0.3);
blob([[862, 852, 78], [862, 884, 66]], gradY(C('#4d96ff'), C('#2f6fd0'), 800, 920));
ellipse(862, 824, 82, 26, gradY(C('#7db4ff'), C('#4d96ff'), 798, 850));
for (const [ex, ey] of [[822, 812], [862, 800], [902, 812]] as [number, number][]) {
  ellipse(ex, ey, 24, 30, gradY(C('#fff6e8'), C('#ecd9b8'), ey - 30, ey + 30));
}

// ------------------------------------------------------------- robot ----
// Tiny robot left-of-center, huge lopsided loaf held high at right.
const RX = 408; // robot centre x
capsule(RX - 48, 806, RX - 60, 876, 20, gradY(C('#9fb4c7'), C('#6e879c'), 800, 890));
capsule(RX + 52, 806, RX + 70, 876, 20, gradY(C('#9fb4c7'), C('#6e879c'), 800, 890));
ellipse(RX - 68, 890, 47, 20, gradY(C('#e4572e'), C('#b93a1a'), 870, 910));
ellipse(RX + 78, 890, 47, 20, gradY(C('#e4572e'), C('#b93a1a'), 870, 910));
ellipse(RX - 82, 882, 17, 8, solid(C('#ffffff', 0.35)));
// Left arm out in a proud ta-da, right arm up to tray.
capsule(RX - 104, 664, 196, 566, 26, gradY(C('#aebfd0'), C('#7d95ab'), 540, 690));
capsule(RX + 104, 650, 636, 478, 26, gradY(C('#aebfd0'), C('#7d95ab'), 460, 680));
circle(RX - 104, 664, 33, gradY(C('#c8d6e2'), C('#93a9bc'), 631, 697));
circle(RX + 104, 650, 33, gradY(C('#c8d6e2'), C('#93a9bc'), 617, 683));
// Body.
blob([[RX, 698, 124], [RX, 788, 108]], gradY(C('#fdf3e3'), C('#e6cfa8'), 575, 900));
blob([[RX, 698, 124], [RX, 788, 108]], radial(C('#ffffff', 0.5), C('#ffffff', 0), RX - 66, 638, 220));
ellipse(RX, 736, 79, 89, gradY(C('#bfe3dd'), C('#7fb5ad'), 647, 825));
const heart = (cx: number, cy: number, s: number, col: RGBA) => {
  blob([[cx - s * 0.42, cy - s * 0.18, s * 0.48], [cx + s * 0.42, cy - s * 0.18, s * 0.48],
        [cx, cy + s * 0.28, s * 0.52]], solid(col));
};
circle(RX, 722, 50, solid(C('#ff8fa3', 0.30)), 34);
heart(RX, 720, 44, C('#ff5d73'));
heart(RX - 11, 707, 19, C('#ffb3c1', 0.8));
circle(RX - 42, 798, 10, solid(C('#e4572e')));
circle(RX, 810, 10, solid(C('#f2a03d')));
circle(RX + 42, 798, 10, solid(C('#4d96ff')));
// Neck + head.
rrect(RX, 588, 60, 42, 15, gradY(C('#93a9bc'), C('#6e879c'), 567, 609));
shadow(RX, 606, 112, 18, 0.20);
blob([[RX, 462, 134], [RX, 534, 114]], gradY(C('#fdf3e3'), C('#e2c69c'), 328, 648));
blob([[RX, 462, 134], [RX, 534, 114]], radial(C('#ffffff', 0.55), C('#ffffff', 0), RX - 80, 394, 240));
circle(RX - 130, 486, 29, gradY(C('#f2a03d'), C('#d97e1e'), 457, 515));
circle(RX + 130, 486, 29, gradY(C('#f2a03d'), C('#d97e1e'), 457, 515));
circle(RX - 130, 486, 13, solid(C('#b96a2e')));
circle(RX + 130, 486, 13, solid(C('#b96a2e')));
// Face screen.
blob([[RX, 472, 102], [RX, 532, 89]], gradY(C('#33475b'), C('#1d2b3a'), 370, 621));
blob([[RX, 472, 102], [RX, 532, 89]], radial(C('#5b7d99', 0.55), C('#5b7d99', 0), RX - 56, 424, 190));
// Eyes looking up-right at the loaf.
for (const ex of [RX - 52, RX + 52]) {
  circle(ex, 476, 33, solid(C('#7fe7dc', 0.35)), 25);
  ellipse(ex, 478, 24, 30, radial(C('#d8fffb'), C('#57c9bd'), ex - 6, 462, 44));
  ellipse(ex + 7, 466, 11, 15, solid(C('#17303a')));
  circle(ex + 12, 458, 6, solid(C('#ffffff')));
  circle(ex - 2, 480, 3.5, solid(C('#ffffff', 0.9)));
}
capsule(RX - 82, 426, RX - 26, 414, 7, solid(C('#7fe7dc')));
capsule(RX + 26, 414, RX + 82, 426, 7, solid(C('#7fe7dc')));
// Open joyful mouth (smile arc + tongue).
for (let i = 0; i < 12; i++) {
  const a0 = Math.PI * (0.15 + 0.7 * (i / 12)), a1 = Math.PI * (0.15 + 0.7 * ((i + 1) / 12));
  capsule(RX + Math.cos(a0) * 34, 536 + Math.sin(a0) * 26, RX + Math.cos(a1) * 34, 536 + Math.sin(a1) * 26, 6, solid(C('#d8fffb')));
}
ellipse(RX, 566, 15, 8, solid(C('#ff8fa3')));
ellipse(RX - 86, 534, 25, 14, solid(C('#ff9e9e', 0.75)), 0, 10);
ellipse(RX + 86, 534, 25, 14, solid(C('#ff9e9e', 0.75)), 0, 10);
// Flour dust: small specks + one cheek smudge.
for (let i = 0; i < 22; i++) {
  const a = rnd() * Math.PI * 2, rr = 96 + rnd() * 38;
  const fx = RX + Math.cos(a) * rr, fy = 472 + Math.sin(a) * rr * 0.92;
  if (fy > 596 || fy < 356) continue;
  circle(fx, fy, 2.5 + rnd() * 6, solid(C('#ffffff', 0.5 + rnd() * 0.4)), 4);
}
blob([[RX + 96, 416, 17], [RX + 112, 432, 12]], solid(C('#ffffff', 0.9)), 6);
blob([[RX - 100, 700, 15], [RX - 86, 716, 10]], solid(C('#ffffff', 0.85)), 6);
blob([[RX + 88, 762, 14], [RX + 102, 778, 10]], solid(C('#ffffff', 0.8)), 6);
// Chef hat tilted.
blob([[RX - 58, 326, 58], [RX, 296, 70], [RX + 58, 326, 58], [RX, 340, 62]],
  gradY(C('#ffffff'), C('#e8ddc9'), 226, 402));
rrect(RX, 376, 190, 56, 23, gradY(C('#ffffff'), C('#e0d2b8'), 348, 404), -0.13);
rrect(RX, 392, 190, 15, 7, solid(C('#e4572e', 0.9)), -0.13);
ellipse(RX - 42, 288, 28, 15, solid(C('#ffffff', 0.8)), -0.5, 12);
for (let i = 0; i < 10; i++) circle(RX - 66 + rnd() * 132, 252 + rnd() * 84, 2.5 + rnd() * 5, solid(C('#ffffff', 0.95)), 3);
// Left mitt waving (ta-da).
blob([[182, 548, 44], [158, 522, 28]], gradY(C('#ef6a4a'), C('#c2431f'), 494, 592));
ellipse(168, 530, 18, 10, solid(C('#ffffff', 0.35)), 0.5, 8);
capsule(152, 556, 212, 556, 4, solid(C('#a83a1c', 0.7)));
capsule(154, 576, 210, 576, 4, solid(C('#a83a1c', 0.7)));
blob([[196, 518, 12]], solid(C('#ffffff', 0.9)), 5);

// ------------------------------------------- tray + lopsided loaf (right) ----
const TX = 716, TY = 488; // tray centre
shadow(TX, TY + 26, 180, 22, 0.18);
// Loaf first (behind tray front lip), hilariously lopsided: huge right bulge.
blob([[TX - 128, TY - 62, 72], [TX - 40, TY - 118, 96], [TX + 66, TY - 104, 98],
      [TX + 142, TY - 48, 64], [TX + 30, TY - 34, 88], [TX - 92, TY - 26, 62]],
  gradY(C('#f0b45e'), C('#b96a2e'), TY - 214, TY + 40));
blob([[TX - 40, TY - 118, 96], [TX + 66, TY - 104, 98], [TX + 30, TY - 34, 88]],
  radial(C('#ffd98f', 0.85), C('#ffd98f', 0), TX - 10, TY - 150, 250));
blob([[TX + 132, TY - 34, 40], [TX + 156, TY - 6, 26]], solid(C('#9c5522', 0.55)), 15);
blob([[TX - 132, TY - 30, 33], [TX - 110, TY - 8, 22]], solid(C('#9c5522', 0.45)), 13);
blob([[TX + 74, TY - 168, 32], [TX + 100, TY - 142, 22]], solid(C('#c97e35', 0.6)), 13);
for (const [sx, sy, rot] of [[TX - 84, TY - 118, -0.5], [TX + 2, TY - 150, -0.42], [TX + 88, TY - 128, -0.35]] as [number, number, number][]) {
  ellipse(sx, sy, 42, 12, gradY(C('#fbe3b8'), C('#eec27f'), sy - 12, sy + 12), rot);
  ellipse(sx, sy - 3, 32, 6, solid(C('#fff3d6', 0.9)), rot);
}
for (let i = 0; i < 24; i++) {
  const fx = TX - 140 + rnd() * 290, fy = TY - 196 + rnd() * 96 - Math.abs(fx - TX) * 0.1;
  circle(fx, fy, 2.5 + rnd() * 6, solid(C('#ffffff', 0.45 + rnd() * 0.4)), 4);
}
// Tray.
ellipse(TX, TY + 8, 196, 30, gradY(C('#c8d6e2'), C('#7d95ab'), TY - 24, TY + 40));
ellipse(TX, TY, 184, 24, gradY(C('#eef4f9'), C('#aebfd0'), TY - 26, TY + 26));
ellipse(TX, TY - 6, 158, 17, solid(C('#8a5a3b', 0.38)), 0, 8);
// Right mitt gripping tray underside.
blob([[TX - 66, TY + 34, 42], [TX - 40, TY + 8, 27]], gradY(C('#ef6a4a'), C('#c2431f'), TY - 8, TY + 76));
ellipse(TX - 76, TY + 18, 18, 10, solid(C('#ffffff', 0.35)), 0.4, 8);
capsule(TX - 96, TY + 42, TX - 36, TY + 42, 4, solid(C('#a83a1c', 0.7)));
capsule(TX - 94, TY + 60, TX - 38, TY + 60, 4, solid(C('#a83a1c', 0.7)));
blob([[TX - 44, TY + 2, 11]], solid(C('#ffffff', 0.9)), 5);
// Steam curls + hearts above loaf.
for (const [sx, ph] of [[TX - 84, 0], [TX + 6, 2], [TX + 96, 4]] as [number, number][]) {
  for (let i = 0; i < 20; i++) {
    const t = i / 19;
    const x = sx + Math.sin(t * 5.2 + ph) * 18 * (0.4 + t);
    const y = TY - 212 - t * 104;
    circle(x, y, 6 + t * 14, solid(C('#ffffff', 0.20 * (1 - t) + 0.05)), 13);
  }
}
heart(TX + 6, TY - 338, 28, C('#ff8fa3', 0.95));
heart(TX - 88, TY - 312, 19, C('#ffb3c1', 0.9));
heart(TX + 102, TY - 316, 21, C('#ffb3c1', 0.9));

// Sparkles + flour motes.
for (let i = 0; i < 30; i++) {
  const x = 70 + rnd() * 884, y = 110 + rnd() * 660;
  if (Math.hypot(x - RX, y - 430) < 260 || Math.hypot(x - TX, y - 380) < 230) continue;
  const s = 5 + rnd() * 10;
  poly([[x, y - s], [x + s * 0.28, y - s * 0.28], [x + s, y], [x + s * 0.28, y + s * 0.28],
        [x, y + s], [x - s * 0.28, y + s * 0.28], [x - s, y], [x - s * 0.28, y - s * 0.28]],
    solid(C('#ffcf6e', 0.75)));
}
for (let i = 0; i < 50; i++) {
  circle(60 + rnd() * 904, 130 + rnd() * 690, 1.6 + rnd() * 3.2, solid(C('#ffffff', 0.3 + rnd() * 0.4)), 3);
}
paint(0, 0, W, H, () => -10, (x, y) => {
  const d = Math.hypot(x - 512, y - 500) / 760;
  return C('#7a3b16', clamp01((d - 0.72) * 0.55));
});


// ------------------------------------------------------------- PNG out ----
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
// Downsample SSxSS (box) to 1024x1024 RGB.
const raw = Buffer.alloc(H * (1 + W * 3));
for (let y = 0; y < H; y++) {
  const row = y * (1 + W * 3);
  raw[row] = 0;
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) {
      const i = ((y * SS + dy) * CW + x * SS + dx) * 4;
      r += buf[i]!; g += buf[i + 1]!; b += buf[i + 2]!;
    }
    const n = SS * SS, o = row + 1 + x * 3;
    raw[o] = Math.round(clamp01(r / n) * 255);
    raw[o + 1] = Math.round(clamp01(g / n) * 255);
    raw[o + 2] = Math.round(clamp01(b / n) * 255);
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'entry.png'), png);
console.log(`entry.png ${W}x${H} ${png.length} bytes`);
