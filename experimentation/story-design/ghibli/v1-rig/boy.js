/* The Sprinter (V1): a cut-out puppet made from his own drawing.
   Every piece is a cut of rp1.png (or a prop sheet in the same style), placed back at its exact
   spot, so the rest pose IS the drawing. Joints rotate about the points where the pieces meet.
   Coordinates are rp1 pixels (the drawing is 1360 x 2048, ground at y 1958).

   BoyRig.create(svg, {mode, base, viewBox, phase, playing, bones, shadow})
     -> { set({mode, playing, bones}), setTimeScale(k), mode(), destroy() }
   modes: stand, sprint, bike, bikeStill, held, back                                     */
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const D2R = Math.PI / 180, TAU = Math.PI * 2;
  // piece boxes in their source sheets [x, y, w, h]
  const B = {
    torso: [459, 611, 442, 826], torsoD: [461, 613, 438, 822], shortsN: [492, 1179, 320, 256], head: [318, 69, 606, 634], scarf: [460, 613, 183, 245],
    upperArm: [504, 690, 241, 393], foreArm: [559, 998, 134, 333],
    thigh: [514, 1248, 179, 300], shin: [491, 1448, 185, 271], boot: [464, 1703, 342, 258],
    helmet: [1700, 280, 920, 520], helmetStrap: [2020, 770, 270, 470],
    canteen: [150, 310, 350, 565], binoculars: [640, 365, 525, 510], compass: [1300, 355, 340, 490],
    dust1: [1740, 400, 405, 435], dust2: [2180, 560, 235, 215], dust3: [2455, 645, 120, 100],
    bikeFrame: [60, 130, 1680, 1140], crank: [895, 1010, 150, 190], pedal: [965, 1178, 177, 82],
    wheel: [1880, 532, 740, 740],
  };
  const HEADS = ['head', 'head-pin', 'head-yell', 'head-blink', 'head-happy', 'head-sulk'];
  // joints
  const HIP = [600, 1260], NECK = [705, 640], SH = [612, 752], EL = [618, 1048];
  const HJ = [602, 1290], KN = [598, 1525], AN = [585, 1722];
  const GROUND = 1958, EYE = [818, 405];
  const L_TH = 235, L_SH = 197.4, R_TH = 90.98, R_SH = 93.77;     // thigh / shin lengths, rest directions
  const L_UA = 296, L_FA = 232, R_UA = 88.84, R_FA = 89.0;
  const BALL = [105, 236];                                         // ankle -> ball of the foot
  // bike, in bp1 sheet units; k scales it to him
  const BK = { k: 0.8, wk: 0.8, seat: [700, 540], at: [660, 1398], rear: [380, 1068], front: [1488, 1068],
    crank: [924, 1058], axle: [1000, 1192], gripN: [1170, 360], gripF: [1105, 252] };

  let uid = 0;
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  const rot = (p, c, deg) => {
    const a = deg * D2R, x = p[0] - c[0], y = p[1] - c[1];
    return [c[0] + x * Math.cos(a) - y * Math.sin(a), c[1] + x * Math.sin(a) + y * Math.cos(a)];
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  const ang = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]) / D2R;
  const smooth = t => t * t * (3 - 2 * t);

  function ik(h, a, l1, l2, bendSign) {          // two-bone: returns [dir1, dir2] (deg)
    let dx = a[0] - h[0], dy = a[1] - h[1], d = Math.hypot(dx, dy);
    d = Math.max(Math.abs(l1 - l2) + 1, Math.min(l1 + l2 - 0.5, d));
    const base = Math.atan2(dy, dx) / D2R;
    const c = Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
    const d1 = base + bendSign * Math.acos(c) / D2R;
    const j = [h[0] + l1 * Math.cos(d1 * D2R), h[1] + l1 * Math.sin(d1 * D2R)];
    return [d1, ang(j, [h[0] + d * Math.cos(base * D2R), h[1] + d * Math.sin(base * D2R)])];
  }

  function create(svg, opts = {}) {
    const id = 'boy' + (++uid);
    const base = opts.base || 'web/';
    const img = (name, parent, box) => {
      const b = box || B[name.startsWith('head') ? 'head' : name];
      return el('image', { href: base + name + '.webp', x: b[0], y: b[1], width: b[2], height: b[3], preserveAspectRatio: 'none' }, parent);
    };
    svg.setAttribute('viewBox', opts.viewBox || '-420 -240 1900 2260');
    svg.setAttribute('overflow', 'visible');
    const defs = el('defs', {}, svg);
    defs.innerHTML =
      `<filter id="${id}-far" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0.72 0 0 0 0.02  0 0.68 0 0 0.01  0 0 0.70 0 0.02  0 0 0 1 0"/></filter>
       <clipPath id="${id}-seat" clipPathUnits="userSpaceOnUse"><path d="M478,-600 L905,-600 L905,1300 L3000,1300 L3000,3000 L-1200,3000 L-1200,1345 L478,1345Z"/></clipPath>
       <filter id="${id}-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="10"/></filter>
       <radialGradient id="${id}-eye"><stop offset=".38" stop-color="#ff8a4a" stop-opacity="0"/><stop offset=".55" stop-color="#ff7a3a" stop-opacity=".55"/><stop offset="1" stop-color="#ff4a20" stop-opacity="0"/></radialGradient>
       <linearGradient id="${id}-streak" gradientUnits="objectBoundingBox" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#ffe2b0" stop-opacity="1"/><stop offset=".12" stop-color="#ff7a3a" stop-opacity=".95"/><stop offset=".65" stop-color="#ff5326" stop-opacity=".55"/><stop offset="1" stop-color="#ff4a20" stop-opacity="0"/></linearGradient>`;

    const root = el('g', {}, svg);
    const shadow = el('ellipse', { cx: 640, cy: GROUND - 4, rx: 230, ry: 26, fill: 'rgba(70,45,25,.13)' }, root);
    if (opts.shadow === false) shadow.style.display = 'none';   // the host draws its own ground shadow
    const fxBack = el('g', {}, root);
    const helmetBackL = el('g', {}, root);
    const bikeBack = el('g', {}, root);
    const bodyBack = el('g', {}, root);
    const bikeMid = el('g', {}, root);
    const bodyFront = el('g', {}, root);
    const helmetTopL = el('g', {}, root);
    const bonesL = el('g', { 'pointer-events': 'none' }, root);

    // ---- bike (world-fixed, scaled bp1 sheet)
    const bikeT = `translate(${BK.at[0]},${BK.at[1]}) scale(${BK.k}) translate(${-BK.seat[0]},${-BK.seat[1]})`;
    const wheelR = el('g', {}, el('g', { transform: bikeT }, bikeBack));
    const wheelF = el('g', {}, wheelR.parentNode);
    const wheelImg = (g, hub) => {
      const w = 740 * BK.wk / BK.k;
      return img('wheel', g, [hub[0] - w / 2, hub[1] - w / 2, w, w]);
    };
    wheelImg(wheelR, BK.rear); wheelImg(wheelF, BK.front);
    const farCrankL = el('g', { transform: bikeT, filter: `url(#${id}-far)` }, bikeBack);
    const farCrank = el('g', {}, farCrankL); img('crank', farCrank);
    const farPedal = el('g', {}, farCrankL); img('pedal', farPedal);
    const frameL = el('g', { transform: bikeT }, bikeMid);
    img('bikeFrame', frameL);
    const nearCrank = el('g', {}, frameL); img('crank', nearCrank);
    const nearPedal = el('g', {}, frameL); img('pedal', nearPedal);
    const bikeToWorld = p => [BK.at[0] + BK.k * (p[0] - BK.seat[0]), BK.at[1] + BK.k * (p[1] - BK.seat[1])];

    // ---- body: back half (far limbs) and front half share one transform
    const backT = el('g', {}, bodyBack), frontT = el('g', {}, bodyFront);
    const far = el('g', { filter: `url(#${id}-far)` }, backT);
    function arm(parent) {
      const sh = el('g', {}, parent), elb = el('g', {}, sh);
      img('foreArm', elb); img('upperArm', sh);
      return { sh, el: elb };
    }
    function leg(parent) {
      const th = el('g', {}, parent), kn = el('g', {}, th), ft = el('g', {}, kn);
      img('shin', kn); img('boot', ft); img('thigh', th);
      kn.appendChild(ft);   // boot over the shin
      th.appendChild(th.querySelector('image[href$="thigh.webp"]'));  // thigh over the knee
      return { th, kn, ft };
    }
    const farArm = arm(el('g', { transform: 'translate(-26,6)' }, far));
    const farLeg = leg(el('g', { transform: 'translate(-30,-4)' }, far));
    // head under the torso
    const headG = el('g', {}, frontT);
    const heads = {};
    HEADS.forEach(n => { heads[n] = img(n, headG); heads[n].style.display = n === 'head' ? '' : 'none'; });
    const glow = el('g', {}, headG);
    const streaks = [0, 1, 2].map(i => el('path', { fill: `url(#${id}-streak)`, filter: `url(#${id}-glow)` }, glow));
    const streakCore = [0, 1].map(i => el('path', { fill: `url(#${id}-streak)` }, glow));
    const eyeGlow = el('circle', { cx: EYE[0], cy: EYE[1], r: 60, fill: `url(#${id}-eye)` }, glow);
    img('torsoD', frontT);
    // the near leg and its shorts leg sit in front of the torso, like the near arm
    const nearLeg = leg(frontT);
    // the untied lace on his near boot
    const laceG = el('g', {}, nearLeg.ft);
    const laceInk = el('path', { fill: 'none', stroke: '#3b2716', 'stroke-width': 15, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, laceG);
    const lace = el('path', { fill: 'none', stroke: '#d9a33f', 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, laceG);
    const laceInk2 = el('path', { fill: 'none', stroke: '#3b2716', 'stroke-width': 15, 'stroke-linecap': 'round' }, laceG);
    const lace2 = el('path', { fill: 'none', stroke: '#d9a33f', 'stroke-width': 8, 'stroke-linecap': 'round' }, laceG);
    const nearShorts = el('g', {}, el('g', { 'clip-path': `url(#${id}-seat)` }, frontT)); img('shortsN', nearShorts);
    // props on the body (pendulums)
    const prop = (name, anchor, at, s, parent) => {
      const outer = el('g', { transform: `translate(${at[0]},${at[1]})` }, parent);
      const sw = el('g', {}, outer);
      el('g', { transform: `scale(${s}) translate(${-anchor[0]},${-anchor[1]})` }, sw).appendChild(img(name));
      return sw;
    };
    const canteen = prop('canteen', [330, 345], [492, 1070], 0.5, frontT);
    const compass = prop('compass', [1470, 380], [700, 1090], 0.27, frontT);
    const binoStrap = el('path', { fill: 'none', stroke: '#6b4428', 'stroke-width': 11, 'stroke-linecap': 'round' }, frontT);
    const bino = prop('binoculars', [900, 420], [842, 905], 0.42, frontT);
    const nearArm = arm(frontT);
    img('scarf', frontT);

    // ---- helmet (lives in the back layer when flying, on top when on his head)
    const helmet = el('g', {}, helmetTopL);
    const hel = el('g', {}, helmet);
    img('helmet', hel);
    const strapG = el('g', {}, hel); img('helmetStrap', strapG);
    const HEL_ANCHOR = [2165, 770];
    const helSpeed = [0, 1, 2, 3].map(i => el('path', { fill: 'none', stroke: '#6d5643', 'stroke-width': 5, 'stroke-linecap': 'round', opacity: 0 }, helmetBackL));

    // ---- speed lines and dust
    const lines = [0, 1, 2, 3, 4, 5].map(i => el('path', { fill: 'none', stroke: '#6d5643', 'stroke-width': 5, 'stroke-linecap': 'round', opacity: 0 }, fxBack));
    const puffs = [];
    for (let i = 0; i < 10; i++) {
      const g = el('g', { opacity: 0 }, fxBack);
      const n = ['dust1', 'dust2', 'dust3'][i % 3], b = B[n];
      el('g', { transform: `translate(${-(b[0] + b[2] / 2)},${-(b[1] + b[3] / 2)})` }, g).appendChild(img(n));
      puffs.push({ g, life: 0, x: 0, y: 0, s: 1, vx: 0, vy: 0, k: n === 'dust1' ? 0.9 : n === 'dust2' ? 1.3 : 1.6 });
    }
    let puffI = 0;
    function puff(x, y, vx, s) {
      const p = puffs[puffI++ % puffs.length];
      Object.assign(p, { life: 1, x, y, vx, vy: -60 - Math.random() * 60, s: s * (0.8 + Math.random() * 0.4), r: (Math.random() - 0.5) * 30 });
    }

    // ---- bones overlay
    const boneDots = [];
    function bone(parent, p, q) {
      const g = el('g', { class: 'bone' }, parent);
      if (q) el('line', { x1: p[0], y1: p[1], x2: q[0], y2: q[1], stroke: '#2f6fd6', 'stroke-width': 7, 'stroke-linecap': 'round', opacity: 0.8 }, g);
      el('circle', { cx: p[0], cy: p[1], r: 14, fill: '#fff', stroke: '#2f6fd6', 'stroke-width': 6 }, g);
      boneDots.push(g); return g;
    }
    bone(frontT, HIP, NECK); bone(headG, NECK, [700, 300]);
    bone(nearArm.sh, SH, EL); bone(nearArm.el, EL, [620, 1290]);
    bone(nearLeg.th, HJ, KN); bone(nearLeg.kn, KN, AN); bone(nearLeg.ft, AN, [690, 1950]);

    // ---- state
    const S = { mode: opts.mode || 'stand', playing: opts.playing !== false, ts: 1, bones: !!opts.bones };
    let t = opts.phase || 0, phase = opts.phase || 0, crank = 0.3, wheelA = 0, helU = null, last = null;
    let blinkAt = 1.5 + Math.random() * 2, yellAt = 2.5, face = 'head';
    const P = {};          // current pose (blended)
    const bones = on => boneDots.forEach(g => g.style.display = on ? '' : 'none');
    bones(S.bones);

    function target(mode, tt) {
      const s = Math.sin, c = Math.cos;
      const o = { lean: 0, head: 0, y: 0, x: 0, nT: 0, nK: 0, nF: 0, fT: 0, fK: 0, fF: 0,
        nS: 0, nE: 0, fS: 0, fE: 0, helmet: 0, bike: 0, run: 0, propSw: 0 };
      if (mode === 'stand') {
        const b = s(tt * 1.7);
        Object.assign(o, { lean: 0.6 * b, head: -1.2 * s(tt * 1.7 - 0.6), y: 2 * b, nT: 0, fT: 5, fF: -3, nS: 1.5 * b, nE: -2, fS: 8, fE: -6 });
      } else if (mode === 'sprint') {
        const p = phase * TAU, sp = s(p);
        const kneeN = 14 + 100 * Math.pow(Math.max(0, c(p - 0.92 * TAU)), 2);
        const kneeF = 14 + 100 * Math.pow(Math.max(0, c(p + Math.PI - 0.92 * TAU)), 2);
        Object.assign(o, {
          lean: 13 + 2 * s(2 * p), head: -9 - 2 * s(2 * p + 1),
          y: 22 * c(2 * (p - 0.4 * TAU)) - 40, x: 30,
          nT: -48 * sp - 6, nK: kneeN, nF: 22 * Math.max(0, c(p - 0.82 * TAU)) - 12 * Math.max(0, s(p)),
          fT: 48 * sp - 6, fK: kneeF, fF: 22 * Math.max(0, c(p + Math.PI - 0.82 * TAU)) - 12 * Math.max(0, -s(p)),
          nS: 58 * sp + 6, nE: -96 + 26 * sp, fS: -58 * sp + 10, fE: -96 - 26 * sp,
          helmet: 1, run: 1, propSw: 1,
        });
      } else if (mode === 'held') {
        const k = s(tt * 9), k2 = s(tt * 9 + 2);
        Object.assign(o, { lean: -3 + 2 * s(tt * 2.2), head: -6, y: -150 + 8 * s(tt * 4.5),
          nT: -22 + 26 * k, nK: 40 + 34 * k2, nF: 14, fT: -16 - 26 * k, fK: 46 - 30 * k2, fF: 18,
          nS: -62 + 16 * s(tt * 7), nE: -48 + 14 * s(tt * 7 + 1), fS: -40 + 16 * s(tt * 7 + 2), fE: -60, propSw: 0.6 });
      } else if (mode === 'back') {
        const j = s(tt * 38) * 1.2;
        Object.assign(o, { lean: -14 + j, head: 6 + j, y: 58, x: 0,
          nT: -32, nK: 6, nF: -26, fT: -20, fK: 10, fF: -22,
          nS: -78 + 6 * s(tt * 11), nE: -14, fS: -64 + 6 * s(tt * 11 + 2), fE: -20, propSw: 0.4 });
      } else if (mode === 'bike' || mode === 'bikeStill') {
        Object.assign(o, { lean: mode === 'bike' ? 22 + 1.5 * s(crank * 2) : 14, head: mode === 'bike' ? -16 : -9,
          helmet: mode === 'bike' ? 1 : 0, bike: 1, run: mode === 'bike' ? 0.7 : 0, propSw: mode === 'bike' ? 0.5 : 0 });
      }
      return o;
    }

    function headFace(mode, tt) {
      if (mode === 'held') return 'head-happy';
      if (mode === 'back') return 'head-sulk';
      if (mode === 'sprint' || mode === 'bike') {
        if (tt > yellAt) { if (tt > yellAt + 0.55) yellAt = tt + 2.4 + Math.random() * 2.5; else return 'head-yell'; }
        return 'head-pin';
      }
      if (tt > blinkAt) { if (tt > blinkAt + 0.13) blinkAt = tt + 2.2 + Math.random() * 2.6; else return 'head-blink'; }
      return 'head';
    }

    const A = (g, a, p) => g.setAttribute('transform', `rotate(${a.toFixed(2)},${p[0]},${p[1]})`);
    function apply(dt) {
      const mode = S.mode, tt = t;
      const tg = target(mode, tt);
      const k = last === null ? 1 : 1 - Math.exp(-dt * 14);
      for (const key in tg) P[key] = P[key] === undefined ? tg[key] : lerp(P[key], tg[key], key === 'bike' ? 1 : k);
      const onBike = P.bike > 0.5;
      // bike IK overrides the limbs
      if (onBike) {
        const lean = P.lean, cA = crank;
        const hip = rot(HJ, HIP, lean), sh = rot(SH, HIP, lean);
        const C = bikeToWorld(BK.crank), L = BK.k * Math.hypot(BK.axle[0] - BK.crank[0], BK.axle[1] - BK.crank[1]);
        const legTo = (phi, pref) => {
          const ax = [C[0] + L * Math.cos(phi), C[1] + L * Math.sin(phi)];
          const ball = [ax[0], ax[1] - 26];
          const fR = -6 + 14 * Math.sin(phi + 0.6);
          const bo = rot([AN[0] + BALL[0], AN[1] + BALL[1]], AN, fR);
          const ank = [ball[0] - (bo[0] - AN[0]), ball[1] - (bo[1] - AN[1])];
          const [d1, d2] = ik(hip, ank, L_TH, L_SH, -1);
          const th = d1 - R_TH - lean, kn = d2 - R_SH - lean - th;
          P[pref + 'T'] = th; P[pref + 'K'] = kn; P[pref + 'F'] = fR - lean - th - kn;
        };
        legTo(cA, 'n'); legTo(cA + Math.PI, 'f');
        const armTo = (grip, pref, bend) => {
          const g = bikeToWorld(grip);
          const [d1, d2] = ik(pref === 'f' ? [sh[0] - 26, sh[1] + 6] : sh, g, L_UA, L_FA, bend);
          const s1 = d1 - R_UA - lean; P[pref + 'S'] = s1; P[pref + 'E'] = d2 - R_FA - lean - s1;
        };
        armTo(BK.gripN, 'n', 1); armTo(BK.gripF, 'f', 1);
        // crank + wheels
        const deg = cA / D2R;
        const rest = ang(BK.crank, BK.axle);
        A(nearCrank, deg - rest, BK.crank); A(farCrank, deg + 180 - rest, BK.crank);
        const axN = [BK.crank[0] + Math.cos(cA) * (BK.axle[0] - BK.crank[0]) * 0 , 0];
        const Lb = Math.hypot(BK.axle[0] - BK.crank[0], BK.axle[1] - BK.crank[1]);
        const pN = [BK.crank[0] + Lb * Math.cos(cA), BK.crank[1] + Lb * Math.sin(cA)];
        const pF = [BK.crank[0] - Lb * Math.cos(cA), BK.crank[1] - Lb * Math.sin(cA)];
        nearPedal.setAttribute('transform', `translate(${pN[0] - BK.axle[0]},${pN[1] - BK.axle[1]})`);
        farPedal.setAttribute('transform', `translate(${pF[0] - BK.axle[0]},${pF[1] - BK.axle[1]})`);
        A(wheelR, wheelA / D2R, BK.rear); A(wheelF, wheelA / D2R, BK.front);
      }
      [bikeBack, bikeMid].forEach(g => g.style.display = onBike ? '' : 'none');
      // root: on the bike the wheels touch the ground
      const groundBike = bikeToWorld([0, BK.rear[1]])[1] + 358 * BK.wk;
      const ry = onBike ? GROUND - groundBike : P.y;
      root.setAttribute('transform', `translate(${onBike ? 0 : P.x},${ry.toFixed(1)})`);
      shadow.setAttribute('rx', onBike ? 420 : 230 + (P.run || 0) * -40);
      shadow.setAttribute('cx', onBike ? 830 : 640);
      shadow.setAttribute('cy', onBike ? groundBike - 4 : GROUND - 4 - ry);
      // body
      const bt = `rotate(${P.lean.toFixed(2)},${HIP[0]},${HIP[1]})`;
      backT.setAttribute('transform', bt); frontT.setAttribute('transform', bt);
      A(headG, P.head, NECK);
      A(nearLeg.th, P.nT, HJ); A(nearLeg.kn, P.nK, KN); A(nearLeg.ft, P.nF, AN);
      A(farLeg.th, P.fT, HJ); A(farLeg.kn, P.fK, KN); A(farLeg.ft, P.fF, AN);
      // the shorts legs follow their thighs: fully when the knee comes up, less when the leg trails
      A(nearShorts, P.nT < 0 ? 0.92 * P.nT : 0.62 * P.nT, [602, 1272]);
      A(nearArm.sh, P.nS, SH); A(nearArm.el, P.nE, EL);
      A(farArm.sh, P.fS, SH); A(farArm.el, P.fE, EL);
      // face
      const f = headFace(mode, tt);
      if (f !== face) { heads[face].style.display = 'none'; heads[f].style.display = ''; face = f; }
      const manic = f === 'head-pin' || f === 'head-yell';
      glow.style.display = manic ? '' : 'none';
      if (manic) {
        const ex = f === 'head-yell' ? [825, 400] : EYE;
        const fl = 0.85 + 0.15 * Math.sin(tt * 31) * Math.sin(tt * 17);
        eyeGlow.setAttribute('cx', ex[0]); eyeGlow.setAttribute('cy', ex[1]); eyeGlow.setAttribute('r', 74 * fl);
        const len = (P.run > 0.3 ? 640 : 300) * fl;
        const sh = [[-12, 34, 0.9], [14, 24, 0.75], [-34, 18, 0.55]];
        streaks.forEach((p, i) => {
          const [dy, w, o] = sh[i], L = len * (1 - i * 0.18), y = ex[1] + dy;
          p.setAttribute('d', `M${ex[0] + 6},${y - w * 0.5} L${ex[0] - L},${y - 2 + dy * 0.6} L${ex[0] - L},${y + 2 + dy * 0.6} L${ex[0] + 6},${y + w * 0.5}Z`);
          p.setAttribute('opacity', o);
        });
        streakCore.forEach((p, i) => {
          const y = ex[1] + (i ? 12 : -10), L = len * (0.95 - i * 0.2);
          p.setAttribute('d', `M${ex[0] - 14},${y - 6} L${ex[0] - L},${y} L${ex[0] - 14},${y + 6}Z`);
        });
      }
      // props swing
      const sw = P.propSw, ph = phase * TAU;
      canteen.setAttribute('transform', `rotate(${(sw * 22 * Math.sin(ph * 2 + 0.8) - P.lean * 0.9 + 4 * Math.sin(tt * 1.7)).toFixed(1)})`);
      compass.setAttribute('transform', `rotate(${(sw * 30 * Math.sin(ph * 2 + 1.6) - P.lean * 0.9 + 3 * Math.sin(tt * 2)).toFixed(1)})`);
      const bA = sw * 24 * Math.sin(ph * 2 + 0.3) - P.lean * 0.9 + (onBike ? 10 : 0);
      bino.setAttribute('transform', `rotate(${bA.toFixed(1)})`);
      const bt0 = rot([842, 905 + 30], [842, 905], bA);
      binoStrap.setAttribute('d', `M770,700 Q${(820 + bt0[0]) / 2 + 20},${(700 + bt0[1]) / 2} ${bt0[0]},${bt0[1]}`);
      // lace: hangs when still, streams back when running
      const run = Math.max(P.run, 0), flap = Math.sin(tt * 22), flap2 = Math.sin(tt * 19 + 1);
      const k0 = [648, 1748];
      const end1 = [lerp(612, 470, run), lerp(1950, 1830 + 30 * flap, run)];
      const mid1 = [lerp(640, 560, run), lerp(1860, 1790 - 30 * flap2, run)];
      const end2 = [lerp(680, 520, run), lerp(1930, 1880 + 30 * flap2, run)];
      const mid2 = [lerp(675, 600, run), lerp(1850, 1820 + 20 * flap, run)];
      const d1 = `M${k0[0]},${k0[1]} Q${mid1[0]},${mid1[1]} ${end1[0]},${end1[1]}`;
      const d2 = `M${k0[0] + 8},${k0[1] + 4} Q${mid2[0]},${mid2[1]} ${end2[0]},${end2[1]}`;
      laceInk.setAttribute('d', d1); lace.setAttribute('d', d1); laceInk2.setAttribute('d', d2); lace2.setAttribute('d', d2);
      // helmet: on his head (u=0) or flying behind on its strap (u=1)
      const want = P.helmet > 0.5 ? 1 : 0;
      if (helU === null) helU = want;
      helU += Math.sign(want - helU) * Math.min(Math.abs(want - helU), dt / 0.45);
      const u = smooth(helU);
      const leanBack = mode === 'back' ? 14 : 0;
      const onAt = rot(rot([628, 262], NECK, P.head), HIP, P.lean);
      const onRot = P.lean + P.head - 8 + leanBack;
      const flyAt = onBike ? [330 + 18 * Math.sin(tt * 5), 300 + 22 * Math.sin(tt * 3.3)] : [170 + 24 * Math.sin(tt * 4.2), 190 + 30 * Math.sin(tt * 3.1)];
      const flyRot = -24 + 9 * Math.sin(tt * 4.7);
      const hx = lerp(onAt[0], flyAt[0], u), hy = lerp(onAt[1], flyAt[1], u) - 260 * Math.sin(Math.PI * u) * (want ? 1 : 0.5);
      const hr = lerp(onRot, flyRot, u) + (want ? -40 : 30) * Math.sin(Math.PI * u);
      hel.setAttribute('transform', `translate(${(hx + (onBike ? 0 : 0)).toFixed(1)},${(hy).toFixed(1)}) rotate(${hr.toFixed(1)}) scale(0.72) translate(${-HEL_ANCHOR[0]},${-HEL_ANCHOR[1]})`);
      A(strapG, u * (-28 + 30 * Math.sin(tt * 9)) + (1 - u) * (2 * Math.sin(tt * 1.7) - onRot * 0.8), [2225, 786]);
      const layer = u > 0.5 ? helmetBackL : helmetTopL;
      if (helmet.parentNode !== layer) layer.appendChild(helmet);
      helSpeed.forEach((p, i) => {
        const yy = flyAt[1] - 40 + i * 46, xx = flyAt[0] - 300 - i * 30;
        p.setAttribute('d', `M${xx},${yy} q -120,${-18 + i * 6} -${240 - i * 30},${-6 + i * 8}`);
        p.setAttribute('opacity', (u > 0.9 ? 0.55 - i * 0.1 : 0) * (0.6 + 0.4 * Math.sin(tt * 13 + i)));
      });
      // speed lines
      lines.forEach((p, i) => {
        const on = P.run > 0.3;
        const yy = [520, 760, 1000, 1240, 1480, 1700][i] + (onBike ? 40 : 0);
        const cyc = ((tt * 2.8 + i * 0.37) % 1);
        const xx = 300 - cyc * 900 - (i % 2) * 80;
        p.setAttribute('d', `M${xx},${yy} q -110,${(i % 2 ? -1 : 1) * 10} -${220 + (i % 3) * 40},${(i % 2 ? 6 : -6)}`);
        p.setAttribute('opacity', on ? (0.42 * Math.sin(Math.PI * cyc)).toFixed(2) : 0);
      });
      // dust
      puffs.forEach(p => {
        if (p.life <= 0) { p.g.setAttribute('opacity', 0); return; }
        p.life -= dt / 0.75; p.x += p.vx * dt; p.y += p.vy * dt; p.vy *= 0.96;
        const a = Math.max(0, p.life), sc = p.s * p.k * (0.35 + (1 - a) * 0.5);
        p.g.setAttribute('opacity', Math.min(1, a * 1.6).toFixed(2));
        p.g.setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)}) rotate(${p.r.toFixed(1)}) scale(${sc.toFixed(3)})`);
      });
      bonesL.style.display = 'none';
    }

    let prevPhase = phase;
    function step(dt) {
      t += dt;
      const mode = S.mode;
      if (mode === 'sprint') phase = (phase + dt / 0.46) % 1;
      if (mode === 'bike') { crank += dt * TAU / 0.62; wheelA += dt * TAU / 0.62 * 1.6; }
      // dust: feet strike in the sprint, heels drag going back, a little spray behind the bike
      if (mode === 'sprint') {
        for (const at of [0.38, 0.88]) {
          const crossed = prevPhase < at ? (phase >= at || phase < prevPhase) : (phase >= at && phase < prevPhase);
          if (crossed) { puff(420 + Math.random() * 60, GROUND - 60 - P.y, -1100, 1.2); if (Math.random() < 0.7) puff(300, GROUND - 120 - P.y, -900, 0.8); }
        }
      } else if (mode === 'back' && Math.random() < dt * 9) puff(880 + Math.random() * 60, GROUND - 40, 700, 0.6);
      else if (mode === 'bike' && Math.random() < dt * 5) puff(440, GROUND - 120, -900, 0.6);
      prevPhase = phase;
    }

    let raf = 0, dead = false;
    function frame(now) {
      if (dead || (!svg.isConnected && last !== null)) return;
      const dt = last === null ? 0 : Math.min(0.05, (now - last) / 1000) * S.ts;
      last = now;
      if (S.playing) step(dt);
      apply(S.playing ? dt : 0.5);
      raf = requestAnimationFrame(frame);
    }
    // first frame drawn synchronously, so a paused rig is posed immediately
    if (!S.playing && S.mode === 'sprint') phase = opts.phase || 0.15;
    if (!S.playing && S.mode === 'bike') crank = (opts.phase || 0.1) * TAU;
    apply(0); last = null;
    raf = requestAnimationFrame(frame);

    return {
      set(o) {
        if (o.mode && o.mode !== S.mode) { S.mode = o.mode; if (o.mode === 'sprint' || o.mode === 'bike') yellAt = t + 1.6; }
        if (o.playing !== undefined) S.playing = o.playing;
        if (o.bones !== undefined) { S.bones = o.bones; bones(o.bones); }
      },
      setTimeScale(k) { S.ts = k; },
      destroy() { dead = true; cancelAnimationFrame(raf); },
      mode: () => S.mode,
      svg,
    };
  }
  window.BoyRig = { create };
})();
