/**
 * The Sprinter's motion: a line-for-line port of experimentation/story-design/ghibli/v1-rig/boy.js (the rig the reader
 * artifact uses), with the drawing left to Sprinter.tsx. Coordinates are rig units: rp1 pixels of his drawing, 1360 x
 * 2048, ground at y 1958. Every function here is a worklet: the pose is worked out on the UI thread each frame.
 *
 * Modes: stand, sprint, bike, bikeStill, held, back.
 */
export type Mode = "stand" | "sprint" | "bike" | "bikeStill" | "held" | "back";
export type Pt = readonly [number, number];

const D2R = Math.PI / 180, TAU = Math.PI * 2;
// piece boxes in their source sheets [x, y, w, h] (boy.js B)
export const B = {
  torsoD: [461, 613, 438, 822], shortsN: [492, 1179, 320, 256], head: [318, 69, 606, 634], scarf: [460, 613, 183, 245],
  upperArm: [504, 690, 241, 393], foreArm: [559, 998, 134, 333],
  thigh: [514, 1248, 179, 300], shin: [491, 1448, 185, 271], boot: [464, 1703, 342, 258],
  helmet: [1700, 280, 920, 520], helmetStrap: [2020, 770, 270, 470],
  canteen: [150, 310, 350, 565], binoculars: [640, 365, 525, 510], compass: [1300, 355, 340, 490],
  dust1: [1740, 400, 405, 435], dust2: [2180, 560, 235, 215], dust3: [2455, 645, 120, 100],
  bikeFrame: [60, 130, 1680, 1140], crank: [895, 1010, 150, 190], pedal: [965, 1178, 177, 82],
  wheel: [1880, 532, 740, 740],
} as const;
export const HEADS = ["head", "head-pin", "head-yell", "head-blink", "head-happy", "head-sulk"] as const;
// joints
export const HIP: Pt = [600, 1260], NECK: Pt = [705, 640], SH: Pt = [612, 752], EL: Pt = [618, 1048];
export const HJ: Pt = [602, 1290], KN: Pt = [598, 1525], AN: Pt = [585, 1722];
export const GROUND = 1958, EYE: Pt = [818, 405];
const L_TH = 235, L_SH = 197.4, R_TH = 90.98, R_SH = 93.77;
const L_UA = 296, L_FA = 232, R_UA = 88.84, R_FA = 89.0;
const BALL: Pt = [105, 236];
export const BK = { k: 0.8, wk: 0.8, seat: [700, 540] as Pt, at: [660, 1398] as Pt, rear: [380, 1068] as Pt, front: [1488, 1068] as Pt,
  crank: [924, 1058] as Pt, axle: [1000, 1192] as Pt, gripN: [1170, 360] as Pt, gripF: [1105, 252] as Pt };
export const HEL_ANCHOR: Pt = [2165, 770];
export const SHORTS_PIVOT: Pt = [602, 1272];
export const STRAP_PIVOT: Pt = [2225, 786];
export const PUFFS = 10;

type Pose = { lean: number; head: number; y: number; x: number; nT: number; nK: number; nF: number; fT: number; fK: number; fF: number;
  nS: number; nE: number; fS: number; fE: number; helmet: number; bike: number; run: number; propSw: number };
type Puff = { life: number; x: number; y: number; s: number; vx: number; vy: number; r: number; k: number };
export type RigState = {
  t: number; phase: number; prevPhase: number; crank: number; wheelA: number; helU: number | null;
  blinkAt: number; yellAt: number; mode: Mode; P: Pose | null; puffs: Puff[]; puffI: number;
};
/** Everything Sprinter.tsx draws, for one frame. */
export type RigOut = {
  rootX: number; rootY: number; lean: number; head: number; face: number;
  nT: number; nK: number; nF: number; fT: number; fK: number; fF: number; shorts: number;
  nS: number; nE: number; fS: number; fE: number;
  manic: number; ex: number; ey: number; glowR: number; streak: number;
  canteen: number; compass: number; bino: number; strapX: number; strapY: number;
  lace: number[]; // mid1, end1, mid2, end2 (x, y each)
  hx: number; hy: number; hr: number; strap: number; helBack: number;
  flyX: number; flyY: number; helSpeed: number[];
  lineX: number[]; lineO: number[]; onBike: number;
  puffs: number[]; // x, y, r, scale, opacity per puff
  crankN: number; crankF: number; pedalN: Pt; pedalF: Pt; wheel: number;
};

const rot = (p: Pt, c: Pt, deg: number): Pt => {
  "worklet";
  const a = deg * D2R, x = p[0] - c[0], y = p[1] - c[1];
  return [c[0] + x * Math.cos(a) - y * Math.sin(a), c[1] + x * Math.sin(a) + y * Math.cos(a)];
};
const lerp = (a: number, b: number, t: number) => { "worklet"; return a + (b - a) * t; };
const ang = (a: Pt, b: Pt) => { "worklet"; return Math.atan2(b[1] - a[1], b[0] - a[0]) / D2R; };
const smooth = (t: number) => { "worklet"; return t * t * (3 - 2 * t); };
export const bikeToWorld = (p: Pt): Pt => { "worklet"; return [BK.at[0] + BK.k * (p[0] - BK.seat[0]), BK.at[1] + BK.k * (p[1] - BK.seat[1])]; };

function ik(h: Pt, a: Pt, l1: number, l2: number, bendSign: number): [number, number] {
  "worklet";
  const dx = a[0] - h[0], dy = a[1] - h[1];
  let d = Math.hypot(dx, dy);
  d = Math.max(Math.abs(l1 - l2) + 1, Math.min(l1 + l2 - 0.5, d));
  const base = Math.atan2(dy, dx) / D2R;
  const c = Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
  const d1 = base + bendSign * Math.acos(c) / D2R;
  const j: Pt = [h[0] + l1 * Math.cos(d1 * D2R), h[1] + l1 * Math.sin(d1 * D2R)];
  return [d1, ang(j, [h[0] + d * Math.cos(base * D2R), h[1] + d * Math.sin(base * D2R)])];
}

export function newRig(mode: Mode, phase = 0): RigState {
  "worklet";
  const puffs: Puff[] = [];
  for (let i = 0; i < PUFFS; i++) puffs.push({ life: 0, x: 0, y: 0, s: 1, vx: 0, vy: 0, r: 0, k: i % 3 === 0 ? 0.9 : i % 3 === 1 ? 1.3 : 1.6 });
  return { t: phase, phase, prevPhase: phase, crank: mode === "bike" ? phase * TAU : 0.3, wheelA: 0, helU: null,
    blinkAt: 1.5 + Math.random() * 2, yellAt: 2.5, mode, P: null, puffs, puffI: 0 };
}

/** He changes what he's doing. Starting to sprint or ride, he yells a moment later (boy.js set()). */
export function setMode(s: RigState, mode: Mode) {
  "worklet";
  if (mode === s.mode) return;
  s.mode = mode;
  if (mode === "sprint" || mode === "bike") s.yellAt = s.t + 1.6;
}

function target(s: RigState, mode: Mode, tt: number): Pose {
  "worklet";
  const sn = Math.sin, c = Math.cos;
  const o: Pose = { lean: 0, head: 0, y: 0, x: 0, nT: 0, nK: 0, nF: 0, fT: 0, fK: 0, fF: 0, nS: 0, nE: 0, fS: 0, fE: 0, helmet: 0, bike: 0, run: 0, propSw: 0 };
  if (mode === "stand") {
    const b = sn(tt * 1.7);
    Object.assign(o, { lean: 0.6 * b, head: -1.2 * sn(tt * 1.7 - 0.6), y: 2 * b, nT: 0, fT: 5, fF: -3, nS: 1.5 * b, nE: -2, fS: 8, fE: -6 });
  } else if (mode === "sprint") {
    const p = s.phase * TAU, sp = sn(p);
    const kneeN = 14 + 100 * Math.pow(Math.max(0, c(p - 0.92 * TAU)), 2);
    const kneeF = 14 + 100 * Math.pow(Math.max(0, c(p + Math.PI - 0.92 * TAU)), 2);
    Object.assign(o, {
      lean: 13 + 2 * sn(2 * p), head: -9 - 2 * sn(2 * p + 1),
      y: 22 * c(2 * (p - 0.4 * TAU)) - 40, x: 30,
      nT: -48 * sp - 6, nK: kneeN, nF: 22 * Math.max(0, c(p - 0.82 * TAU)) - 12 * Math.max(0, sn(p)),
      fT: 48 * sp - 6, fK: kneeF, fF: 22 * Math.max(0, c(p + Math.PI - 0.82 * TAU)) - 12 * Math.max(0, -sn(p)),
      nS: 58 * sp + 6, nE: -96 + 26 * sp, fS: -58 * sp + 10, fE: -96 - 26 * sp,
      helmet: 1, run: 1, propSw: 1,
    });
  } else if (mode === "held") {
    const k = sn(tt * 9), k2 = sn(tt * 9 + 2);
    Object.assign(o, { lean: -3 + 2 * sn(tt * 2.2), head: -6, y: -150 + 8 * sn(tt * 4.5),
      nT: -22 + 26 * k, nK: 40 + 34 * k2, nF: 14, fT: -16 - 26 * k, fK: 46 - 30 * k2, fF: 18,
      nS: -62 + 16 * sn(tt * 7), nE: -48 + 14 * sn(tt * 7 + 1), fS: -40 + 16 * sn(tt * 7 + 2), fE: -60, propSw: 0.6 });
  } else if (mode === "back") {
    const j = sn(tt * 38) * 1.2;
    Object.assign(o, { lean: -14 + j, head: 6 + j, y: 58, x: 0,
      nT: -32, nK: 6, nF: -26, fT: -20, fK: 10, fF: -22,
      nS: -78 + 6 * sn(tt * 11), nE: -14, fS: -64 + 6 * sn(tt * 11 + 2), fE: -20, propSw: 0.4 });
  } else {
    const riding = mode === "bike";
    Object.assign(o, { lean: riding ? 22 + 1.5 * sn(s.crank * 2) : 14, head: riding ? -16 : -9,
      helmet: riding ? 1 : 0, bike: 1, run: riding ? 0.7 : 0, propSw: riding ? 0.5 : 0 });
  }
  return o;
}

function headFace(s: RigState, mode: Mode, tt: number): number {
  "worklet";
  if (mode === "held") return 4; // happy
  if (mode === "back") return 5; // sulk
  if (mode === "sprint" || mode === "bike") {
    if (tt > s.yellAt) { if (tt > s.yellAt + 0.55) s.yellAt = tt + 2.4 + Math.random() * 2.5; else return 2; }
    return 1; // map-pin pupils
  }
  if (tt > s.blinkAt) { if (tt > s.blinkAt + 0.13) s.blinkAt = tt + 2.2 + Math.random() * 2.6; else return 3; }
  return 0;
}

function puff(s: RigState, x: number, y: number, vx: number, sc: number) {
  "worklet";
  const p = s.puffs[s.puffI++ % s.puffs.length];
  p.life = 1; p.x = x; p.y = y; p.vx = vx; p.vy = -60 - Math.random() * 60; p.s = sc * (0.8 + Math.random() * 0.4); p.r = (Math.random() - 0.5) * 30;
}

/** Time moves on by `dt` seconds (boy.js step): the stride, the pedals, the dust. */
export function step(s: RigState, dt: number) {
  "worklet";
  s.t += dt;
  const mode = s.mode;
  if (mode === "sprint") s.phase = (s.phase + dt / 0.46) % 1;
  if (mode === "bike") { s.crank += dt * TAU / 0.62; s.wheelA += dt * TAU / 0.62 * 1.6; }
  const y = s.P?.y ?? 0;
  if (mode === "sprint") {
    for (const at of [0.38, 0.88]) {
      const crossed = s.prevPhase < at ? (s.phase >= at || s.phase < s.prevPhase) : (s.phase >= at && s.phase < s.prevPhase);
      if (crossed) { puff(s, 420 + Math.random() * 60, GROUND - 60 - y, -1100, 1.2); if (Math.random() < 0.7) puff(s, 300, GROUND - 120 - y, -900, 0.8); }
    }
  } else if (mode === "back" && Math.random() < dt * 9) puff(s, 880 + Math.random() * 60, GROUND - 40, 700, 0.6);
  else if (mode === "bike" && Math.random() < dt * 5) puff(s, 440, GROUND - 120, -900, 0.6);
  s.prevPhase = s.phase;
}

/** The pose for this frame (boy.js apply). `dt` blends toward the mode's pose; `snap` jumps straight to it. */
export function solve(s: RigState, dt: number, snap = false): RigOut {
  "worklet";
  const mode = s.mode, tt = s.t;
  const tg = target(s, mode, tt);
  const k = snap || !s.P ? 1 : 1 - Math.exp(-dt * 14);
  const P = (s.P ?? { ...tg }) as Pose;
  const keys = Object.keys(tg) as (keyof Pose)[];
  for (const key of keys) P[key] = lerp(P[key], tg[key], key === "bike" ? 1 : k);
  s.P = P;
  const onBike = P.bike > 0.5;
  let crankN = 0, crankF = 0, wheel = 0;
  let pedalN: Pt = [0, 0], pedalF: Pt = [0, 0];
  if (onBike) {
    const lean = P.lean, cA = s.crank;
    const hip = rot(HJ, HIP, lean), sh = rot(SH, HIP, lean);
    const C = bikeToWorld(BK.crank), L = BK.k * Math.hypot(BK.axle[0] - BK.crank[0], BK.axle[1] - BK.crank[1]);
    const legTo = (phi: number, near: boolean) => {
      const ax: Pt = [C[0] + L * Math.cos(phi), C[1] + L * Math.sin(phi)];
      const ball: Pt = [ax[0], ax[1] - 26];
      const fR = -6 + 14 * Math.sin(phi + 0.6);
      const bo = rot([AN[0] + BALL[0], AN[1] + BALL[1]], AN, fR);
      const ank: Pt = [ball[0] - (bo[0] - AN[0]), ball[1] - (bo[1] - AN[1])];
      const [d1, d2] = ik(hip, ank, L_TH, L_SH, -1);
      const th = d1 - R_TH - lean, kn = d2 - R_SH - lean - th;
      if (near) { P.nT = th; P.nK = kn; P.nF = fR - lean - th - kn; } else { P.fT = th; P.fK = kn; P.fF = fR - lean - th - kn; }
    };
    legTo(cA, true); legTo(cA + Math.PI, false);
    const armTo = (grip: Pt, near: boolean) => {
      const g = bikeToWorld(grip);
      const [d1, d2] = ik(near ? sh : [sh[0] - 26, sh[1] + 6], g, L_UA, L_FA, 1);
      const s1 = d1 - R_UA - lean;
      if (near) { P.nS = s1; P.nE = d2 - R_FA - lean - s1; } else { P.fS = s1; P.fE = d2 - R_FA - lean - s1; }
    };
    armTo(BK.gripN, true); armTo(BK.gripF, false);
    const deg = cA / D2R, rest = ang(BK.crank, BK.axle);
    crankN = deg - rest; crankF = deg + 180 - rest;
    const Lb = Math.hypot(BK.axle[0] - BK.crank[0], BK.axle[1] - BK.crank[1]);
    pedalN = [BK.crank[0] + Lb * Math.cos(cA) - BK.axle[0], BK.crank[1] + Lb * Math.sin(cA) - BK.axle[1]];
    pedalF = [BK.crank[0] - Lb * Math.cos(cA) - BK.axle[0], BK.crank[1] - Lb * Math.sin(cA) - BK.axle[1]];
    wheel = s.wheelA / D2R;
  }
  const groundBike = bikeToWorld([0, BK.rear[1]])[1] + 358 * BK.wk;
  const ry = onBike ? GROUND - groundBike : P.y;
  // face and the manic eyes
  const face = headFace(s, mode, tt);
  const manic = face === 1 || face === 2;
  const ex = face === 2 ? 825 : EYE[0], ey = face === 2 ? 400 : EYE[1];
  const fl = 0.85 + 0.15 * Math.sin(tt * 31) * Math.sin(tt * 17);
  // props swing
  const sw = P.propSw, ph = s.phase * TAU;
  const bino = sw * 24 * Math.sin(ph * 2 + 0.3) - P.lean * 0.9 + (onBike ? 10 : 0);
  const bt0 = rot([842, 905 + 30], [842, 905], bino);
  // lace: hangs when still, streams back when running
  const run = Math.max(P.run, 0), flap = Math.sin(tt * 22), flap2 = Math.sin(tt * 19 + 1);
  const lace = [
    lerp(640, 560, run), lerp(1860, 1790 - 30 * flap2, run), lerp(612, 470, run), lerp(1950, 1830 + 30 * flap, run),
    lerp(675, 600, run), lerp(1850, 1820 + 20 * flap, run), lerp(680, 520, run), lerp(1930, 1880 + 30 * flap2, run),
  ];
  // helmet: on his head (u=0) or flying behind on its strap (u=1)
  const want = P.helmet > 0.5 ? 1 : 0;
  if (s.helU === null || snap) s.helU = want;
  s.helU += Math.sign(want - s.helU) * Math.min(Math.abs(want - s.helU), dt / 0.45);
  const u = smooth(s.helU);
  const leanBack = mode === "back" ? 14 : 0;
  const onAt = rot(rot([628, 262], NECK, P.head), HIP, P.lean);
  const onRot = P.lean + P.head - 8 + leanBack;
  const flyAt: Pt = onBike ? [330 + 18 * Math.sin(tt * 5), 300 + 22 * Math.sin(tt * 3.3)] : [170 + 24 * Math.sin(tt * 4.2), 190 + 30 * Math.sin(tt * 3.1)];
  const flyRot = -24 + 9 * Math.sin(tt * 4.7);
  const hx = lerp(onAt[0], flyAt[0], u), hy = lerp(onAt[1], flyAt[1], u) - 260 * Math.sin(Math.PI * u) * (want ? 1 : 0.5);
  const hr = lerp(onRot, flyRot, u) + (want ? -40 : 30) * Math.sin(Math.PI * u);
  const helSpeed = [0, 1, 2, 3].map((i) => (u > 0.9 ? 0.55 - i * 0.1 : 0) * (0.6 + 0.4 * Math.sin(tt * 13 + i)));
  // speed lines
  const lineX: number[] = [], lineO: number[] = [];
  for (let i = 0; i < 6; i++) {
    const cyc = (tt * 2.8 + i * 0.37) % 1;
    lineX.push(300 - cyc * 900 - (i % 2) * 80);
    lineO.push(P.run > 0.3 ? 0.42 * Math.sin(Math.PI * cyc) : 0);
  }
  // dust
  const puffs: number[] = [];
  for (const p of s.puffs) {
    if (p.life <= 0) { puffs.push(0, 0, 0, 0, 0); continue; }
    p.life -= dt / 0.75; p.x += p.vx * dt; p.y += p.vy * dt; p.vy *= 0.96;
    const a = Math.max(0, p.life), sc = p.s * p.k * (0.35 + (1 - a) * 0.5);
    puffs.push(p.x, p.y, p.r, sc, Math.min(1, a * 1.6));
  }
  return {
    rootX: onBike ? 0 : P.x, rootY: ry, lean: P.lean, head: P.head, face,
    nT: P.nT, nK: P.nK, nF: P.nF, fT: P.fT, fK: P.fK, fF: P.fF,
    // the shorts leg follows its thigh: fully when the knee comes up, less when the leg trails
    shorts: P.nT < 0 ? 0.92 * P.nT : 0.62 * P.nT,
    nS: P.nS, nE: P.nE, fS: P.fS, fE: P.fE,
    manic: manic ? 1 : 0, ex, ey, glowR: 74 * fl, streak: (P.run > 0.3 ? 640 : 300) * fl,
    canteen: sw * 22 * Math.sin(ph * 2 + 0.8) - P.lean * 0.9 + 4 * Math.sin(tt * 1.7),
    compass: sw * 30 * Math.sin(ph * 2 + 1.6) - P.lean * 0.9 + 3 * Math.sin(tt * 2),
    bino, strapX: bt0[0], strapY: bt0[1], lace,
    hx, hy, hr, strap: u * (-28 + 30 * Math.sin(tt * 9)) + (1 - u) * (2 * Math.sin(tt * 1.7) - onRot * 0.8), helBack: u > 0.5 ? 1 : 0,
    flyX: flyAt[0], flyY: flyAt[1], helSpeed, lineX, lineO, onBike: onBike ? 1 : 0, puffs,
    crankN, crankF, pedalN, pedalF, wheel,
  };
}
