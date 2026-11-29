/* Scout: the Lantern rig re-dressed. A yellow hoodie instead of the coat, a huge brown pack that
   runs from her shoulders to her calves (and rides up above her head on the bike), and binoculars
   on a neck strap where the scarf was. Units are the reference's side-view pixels: ground at y=660,
   the hips rest at (275,505). Legs and arms are two-bone IK chains; the boot rolls heel-to-toe;
   the lantern and the binoculars are damped pendulums; the hood tip and pom-pom are a spring.
   Paused she sits on the ground holding her feet ('sit'), or with the bike lying behind her ('sitBike'). */
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const C = {
    robe: '#FDC22A', robeEdge: '#E9A517', robeTint: '#D98E12', dotA: '#B5680D',
    pom: '#FFE590', pack: '#8C5A32', packDark: '#6F4425', packLight: '#A8703F', strap: '#4E3019', buckle: '#E9A517',
    bino: '#2E2B26', binoRim: '#5A4A3A', lens: '#9FB0A8',
    hair: '#2B2824', skin: '#FAC296', blush: '#FC9F7B', mouth: '#A8452F',
    tights: '#2E2B26', boot: '#24221E', bootCuff: '#3B3731', stick: '#533A22',
    lantern: '#FEE9A8', lanternDark: '#EFE2C4', rib: '#EDB54A', cap: '#5A3A1E',
    bike: '#24221E', bone: '#3B5BDB'
  };
  const G = 660, HIP = [275, 505];
  const LEG = [56, 56], ARM = [64, 60];
  const el = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = s => s * s * (3 - 2 * s);
  const TAU = Math.PI * 2, D = Math.PI / 180;
  const f1 = n => Math.round(n * 10) / 10;
  const pt = p => f1(p[0]) + ',' + f1(p[1]);

  let defsReady = false, uid = 0;
  function ensureDefs() {
    if (defsReady) return; defsReady = true;
    const s = el('svg', { width: 0, height: 0, 'aria-hidden': 'true', focusable: 'false', style: 'position:absolute;width:0;height:0;overflow:hidden' });
    document.body.appendChild(s);
    const d = el('defs', null, s);
    const pa = el('pattern', { id: 'lr-dot-a', width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(28)' }, d);
    el('circle', { cx: 3.5, cy: 3.5, r: 1.75, fill: C.dotA }, pa);
    const pb = el('pattern', { id: 'lr-dot-b', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(28)' }, d);
    el('circle', { cx: 3, cy: 3, r: 1.35, fill: C.strap }, pb);
    const g = el('radialGradient', { id: 'lr-glow' }, d);
    el('stop', { offset: 0, 'stop-color': '#FFF6C4', 'stop-opacity': 0.95 }, g);
    el('stop', { offset: 0.42, 'stop-color': '#FCEFA1', 'stop-opacity': 0.5 }, g);
    el('stop', { offset: 1, 'stop-color': '#FCEFA1', 'stop-opacity': 0 }, g);
  }

  // two-bone IK. dir +1 bends the middle joint toward +x when the chain points down (knees), -1 the other way (elbows)
  function ik(h, t, a, b, dir) {
    const dx = t[0] - h[0], dy = t[1] - h[1];
    let d = Math.hypot(dx, dy) || 0.001;
    const base = Math.atan2(dy, dx);
    d = clamp(d, Math.abs(a - b) + 0.5, a + b - 0.4);
    const A = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
    const ang = base - dir * A;
    const mid = [h[0] + a * Math.cos(ang), h[1] + a * Math.sin(ang)];
    const end = [h[0] + d * Math.cos(base), h[1] + d * Math.sin(base)];
    return [mid, end];
  }
  // how far below the ankle the boot's lowest point sits when the boot is rotated by a (deg)
  function bootDrop(a) {
    const r = a * D;
    return Math.max(40 * Math.sin(r) + 45 * Math.cos(r), -20 * Math.sin(r) + 45 * Math.cos(r));
  }
  function walkFoot(u) {
    const S = 36, LIFT = 28, ST = 0.6;
    let x, y, a;
    if (u < ST) {
      const s = u / ST; x = S - 2 * S * s; y = 0;
      a = s < 0.16 ? -15 * (1 - s / 0.16) : s > 0.72 ? 26 * ((s - 0.72) / 0.28) : 0;
    } else {
      const s = (u - ST) / (1 - ST), e = smooth(s);
      x = -S + 2 * S * e; y = -LIFT * Math.sin(Math.PI * s); a = lerp(26, -15, e);
    }
    return { x, y, a };
  }

  // bike geometry (world units)
  const BK = { rw: [150, 586], fw: [440, 586], r: 74, c: [272, 590], cr: 24, seat: [236, 486], grip: [364, 424], hip: [240, 474], stem: [402, 444], lamp: [452, 430] };

  function poseFor(mode, t, ph) {
    // ph: {walk, bike, idle, kick} phases in [0,1)
    const P = { mode, root: [0, 0], lift: 0, flip: 1, hip: [HIP[0], HIP[1]], lean: 0, head: 0,
      ank: [[250, 615], [290, 615]], footA: [0, 0], hand: null, lantHand: [372, 366], lantOn: 1,
      stickA: -32, cape: { fx: 0, fy: 0, bx: -6, by: 0, w: 0 }, wind: 0.2, tipT: [0, 0],
      face: { eye: 'open', mouth: 'smile' }, glow: 0, bikeOn: 0, crank: 0, speed: 0,
      pack: [0, 0], packRot: 0, bikeLie: 0, lantGround: [440, 546] };
    if (mode === 'walk') {
      const tt = ph.walk;
      const nf = walkFoot(tt), ff = walkFoot((tt + 0.5) % 1);
      P.hip = [HIP[0], HIP[1] + 3.5 * Math.cos(4 * Math.PI * tt)];
      P.lean = 4;
      P.ank = [[258 + ff.x - 4, G - bootDrop(ff.a) + ff.y], [285 + nf.x + 4, G - bootDrop(nf.a) + nf.y]];
      P.footA = [ff.a, nf.a];
      const th = -0.34 * (nf.x / 36);
      P.handAng = th;
      P.head = -3 + 1.6 * Math.sin(4 * Math.PI * tt - 0.7);
      P.lantHand = [372, 366 + 2.5 * Math.sin(4 * Math.PI * tt - 1)];
      P.cape = { fx: 6 * (nf.x / 36), fy: -2 * Math.abs(nf.x / 36), bx: -16 - 7 * (ff.x / 36), by: -12 + 4 * Math.sin(4 * Math.PI * tt), w: 4 * Math.sin(TAU * tt * 2) };
      P.wind = 1; P.tipT = [-8, 3]; P.glow = 1; P.speed = 1;
    } else if (mode === 'bike' || mode === 'bikeStill') {
      // bikeStill: stopped on the bike (story paused), cranks level, lantern dark
      const still = mode === 'bikeStill', a = still ? 0.06 * TAU : ph.bike * TAU;
      P.bikeOn = 1; P.crank = a;
      P.hip = [BK.hip[0], BK.hip[1] + 1.6 * Math.abs(Math.sin(a))];
      P.lean = 17; P.head = -13 + 1.2 * Math.sin(2 * a);
      const pn = [BK.c[0] + BK.cr * Math.cos(a), BK.c[1] + BK.cr * Math.sin(a)];
      const pf = [BK.c[0] + BK.cr * Math.cos(a + Math.PI), BK.c[1] + BK.cr * Math.sin(a + Math.PI)];
      const fa = 6 + 10 * Math.sin(a + Math.PI), na = 6 + 10 * Math.sin(a);
      P.ank = [[pf[0] - 6, pf[1] - 40], [pn[0] - 6, pn[1] - 40]];
      P.footA = [fa, na]; P.pedals = [pf, pn];
      P.hand = BK.grip; P.lantOn = 0; P.pack = [-30, -205]; P.packRot = -4;
      P.cape = { fx: -22, fy: -58, bx: -70, by: -104 + 8 * Math.sin(2 * a), w: 6 * Math.sin(3 * a) };
      P.wind = 2.1; P.tipT = [-16, 6]; P.glow = 1; P.speed = 2;
      if (still) {
        const b = Math.sin(ph.idle * TAU);
        P.hip = [BK.hip[0], BK.hip[1] + 1.2 * b]; P.lean = 12; P.head = -6 + 1.4 * Math.sin(ph.idle * TAU + 1);
        P.cape = { fx: -12, fy: -36, bx: -16 + 2 * b, by: -34, w: 1.5 * b };
        P.wind = 0.22; P.tipT = [0, 0]; P.glow = 0; P.speed = 0;
      }
    } else if (mode === 'held' || mode === 'back') {
      const k = ph.kick * TAU, sad = mode === 'back';
      P.lift = sad ? 34 : 48; P.flip = sad ? -1 : 1;
      P.hip = [HIP[0], HIP[1]];
      const sw = sad ? 4 : 13;
      P.ank = [[258 - 6 - sw * Math.sin(k), HIP[1] + 106 - (sad ? 0 : 5 * Math.cos(k))], [285 + 8 + sw * Math.sin(k), HIP[1] + 104 + (sad ? 0 : 5 * Math.cos(k))]];
      P.footA = sad ? [18, 18] : [16 + 10 * Math.sin(k), 16 - 10 * Math.sin(k)];
      P.lean = sad ? 3 : -3;
      P.head = sad ? 15 : -6 + 2 * Math.sin(k);
      P.handAng = sad ? 0.05 : 2.35 + 0.28 * Math.sin(2 * k);
      P.lantHand = sad ? [366, 384] : [376, 340];
      P.stickA = sad ? 10 : -42;
      P.cape = sad ? { fx: -2, fy: 4, bx: 6, by: 6, w: 0 } : { fx: -6, fy: 6, bx: 10, by: 4, w: 3 * Math.sin(k) };
      P.wind = sad ? 0.05 : 0.5; P.tipT = sad ? [4, 10] : [-4, -6];
      P.face = sad ? { eye: 'sad', mouth: 'frown' } : { eye: 'happy', mouth: 'open' };
      P.glow = sad ? 0.15 : 1;
    } else if (mode === 'sit' || mode === 'sitBike') {
      // paused: sat on the ground, legs out, holding her feet. The pack rests on the ground behind her.
      const b = Math.sin(ph.idle * TAU);
      P.hip = [214, 636 + 0.6 * b]; P.lean = 27 + 1.2 * b;
      P.head = -18 + 1.4 * Math.sin(ph.idle * TAU + 1);
      P.ank = [[P.hip[0] + 92, 626], [P.hip[0] + 112, 630]];
      P.footA = [-74, -80];
      P.hand = [P.hip[0] + 150, 598 + 0.8 * b];
      P.lantOn = 2; P.lantGround = [P.hip[0] + 236, 546];
      P.pack = [-14, -112]; P.packRot = -22;
      P.wind = 0.1; P.tipT = [2, 4]; P.glow = 0; P.speed = 0;
      P.face = { eye: 'open', mouth: 'smile' };
      if (mode === 'sitBike') { P.bikeOn = 1; P.bikeLie = 1; P.crank = 0.06 * TAU;
        P.pedals = [[BK.c[0] - BK.cr, BK.c[1]], [BK.c[0] + BK.cr, BK.c[1]]]; }
    } else { // stand
      const b = Math.sin(ph.idle * TAU);
      P.hip = [HIP[0], HIP[1] + 1.4 * b];
      P.head = -1 + 1.6 * Math.sin(ph.idle * TAU + 1);
      P.handAng = 0.03 * b;
      P.lantHand = [372, 366 + 1.2 * Math.sin(ph.idle * TAU + 0.6)];
      P.cape = { fx: 1.5 * b, fy: 0, bx: -6 + 2 * b, by: 0, w: 1.5 * b };
      P.wind = 0.22; P.tipT = [0, 0];
      P.glow = 0;
    }
    return P;
  }
  function mix(a, b, t) {
    if (typeof a === 'number' && typeof b === 'number') return lerp(a, b, t);
    if (Array.isArray(a) && Array.isArray(b)) return a.map((v, i) => mix(v, b[i], t));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const o = {}; for (const k in b) o[k] = k in a ? mix(a[k], b[k], t) : b[k]; return o;
    }
    return t < 0.5 ? a : b;
  }

  function create(svg, opts) {
    ensureDefs();
    opts = opts || {};
    const id = ++uid;
    svg.setAttribute('viewBox', '0 -40 550 700');
    svg.setAttribute('overflow', 'visible');
    svg.style.overflow = 'visible';
    const defs = el('defs', null, svg);
    const TUNIC = 'M246,292 C276,284 326,286 350,296 C360,330 363,380 364,430 C365,460 365,486 363,510 C326,522 264,522 236,512 C232,480 233,460 235,430 C236,380 238,330 246,292Z';
    const PACK = 'M150,238 C176,222 236,220 258,234 C268,250 271,300 271,420 C271,520 269,590 259,608 C232,626 160,628 139,608 C126,584 123,500 123,420 C123,320 127,262 150,238Z';
    const tunicClip = el('clipPath', { id: 'lr-tunic-' + id }, defs); el('path', { d: TUNIC }, tunicClip);
    const packClip = el('clipPath', { id: 'lr-pack-' + id }, defs); el('path', { d: PACK }, packClip);
    const hoodClip = el('clipPath', { id: 'lr-hood-' + id }, defs), hoodClipP = el('path', null, hoodClip);
    const wrapClip = el('clipPath', { id: 'lr-wrap-' + id }, defs);
    const WRAP = 'M240,274 C280,262 328,264 352,276 C357,288 355,298 348,305 C315,309 275,307 244,301 C235,293 235,282 240,274Z';
    el('path', { d: WRAP }, wrapClip);

    const root = el('g', null, svg);
    const glow = el('circle', { r: 135, fill: 'url(#lr-glow)', opacity: 0 }, root);
    const legF = el('path', { fill: 'none', stroke: C.tights, 'stroke-width': 33, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, root);
    const bootF = el('g', null, root);
    // bike, between the far and near legs
    const bike = el('g', { opacity: 0 }, root);
    const wheels = [BK.rw, BK.fw].map(c => {
      const g = el('g', null, bike);
      el('circle', { cx: c[0], cy: c[1], r: BK.r, fill: 'none', stroke: C.bike, 'stroke-width': 13 }, g);
      const sp = el('g', null, g);
      for (let i = 0; i < 6; i++) { const a = i * Math.PI / 6; el('line', { x1: c[0] - Math.cos(a) * 68, y1: c[1] - Math.sin(a) * 68, x2: c[0] + Math.cos(a) * 68, y2: c[1] + Math.sin(a) * 68, stroke: C.bike, 'stroke-width': 3 }, sp); }
      el('circle', { cx: c[0], cy: c[1], r: 10, fill: C.bike }, g);
      return { sp, c };
    });
    const frame = el('path', { fill: 'none', stroke: C.bike, 'stroke-width': 11, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      d: `M${pt(BK.rw)} L${pt(BK.c)} L228,480 M${pt(BK.rw)} L236,506 L404,494 M${pt(BK.c)} L408,512 M404,490 L414,524 L${pt(BK.fw)} M404,492 L400,446 M402,446 Q400,424 364,424 M404,440 L452,430` }, bike);
    el('path', { d: 'M212,476 C222,468 252,468 262,474 C258,482 222,484 212,476Z', fill: C.bike }, bike); // saddle
    el('circle', { cx: BK.c[0], cy: BK.c[1], r: 17, fill: C.bike }, bike);
    const crankF = el('line', { stroke: C.bike, 'stroke-width': 8, 'stroke-linecap': 'round' }, bike);
    const pedalF = el('rect', { width: 24, height: 7, rx: 2, fill: C.bike }, bike);
    const crankN = el('line', { stroke: C.bike, 'stroke-width': 8, 'stroke-linecap': 'round', opacity: 0 }, root);
    const pedalN = el('rect', { width: 24, height: 7, rx: 2, fill: C.bike, opacity: 0 }, root);

    // the pack: drawn in its own frame, hung from the top of her back (262,300)
    const packG = el('g', null, root), packIn = el('g', { transform: 'translate(-262,-300)' }, packG);
    el('path', { d: PACK, fill: C.pack }, packIn);
    const packSh = el('g', { 'clip-path': `url(#lr-pack-${id})` }, packIn);
    el('path', { d: 'M100,200 H170 C160,330 158,480 166,640 H100Z', fill: C.packDark, opacity: 0.55 }, packSh);
    el('path', { d: 'M100,200 H170 C160,330 158,480 166,640 H100Z', fill: 'url(#lr-dot-a)', opacity: 0.5 }, packSh);
    el('path', { d: 'M100,584 C160,596 220,596 290,582 V640 H100Z', fill: C.packDark, opacity: 0.5 }, packSh);
    el('path', { d: 'M140,250 C168,226 238,224 262,240 C270,262 271,298 270,328 C232,344 166,346 125,330 C124,300 128,266 140,250Z', fill: C.packDark }, packIn); // lid
    el('path', { d: 'M150,262 C176,246 230,244 252,256', fill: 'none', stroke: C.packLight, 'stroke-width': 5, 'stroke-linecap': 'round', opacity: 0.7 }, packIn);
    [174, 228].forEach(x => {
      el('path', { d: `M${x},318 V392`, stroke: C.strap, 'stroke-width': 11, 'stroke-linecap': 'round' }, packIn);
      el('rect', { x: x - 9, y: 376, width: 18, height: 14, rx: 3, fill: 'none', stroke: C.buckle, 'stroke-width': 4 }, packIn);
    });
    el('path', { d: 'M156,446 H238 Q256,446 256,464 V548 Q256,566 238,566 H156 Q138,566 138,548 V464 Q138,446 156,446Z', fill: C.packLight }, packIn); // pocket
    el('path', { d: 'M138,476 Q197,492 256,476 V464 Q256,446 238,446 H156 Q138,446 138,464Z', fill: C.packDark, opacity: 0.85 }, packIn);
    el('circle', { cx: 197, cy: 486, r: 6, fill: C.buckle }, packIn);
    el('path', { d: 'M180,224 C184,196 212,196 216,224', fill: 'none', stroke: C.strap, 'stroke-width': 8, 'stroke-linecap': 'round' }, packIn); // grab loop

    const legN = el('path', { fill: 'none', stroke: C.tights, 'stroke-width': 34, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, root);
    const bootN = el('g', null, root);
    [bootF, bootN].forEach(b => {
      el('path', { d: 'M-18,-16 H17 V12 C24,17 34,19 41,25 C47,31 47,39 45,45 H-21 C-23,36 -21,25 -18,17Z', fill: C.boot }, b);
      el('rect', { x: -19, y: -18, width: 38, height: 9, rx: 3, fill: C.bootCuff }, b);
    });

    // torso back layer: the hoodie, short, to the top of her thighs, and the pack straps over it
    const torsoB = el('g', null, root);
    el('ellipse', { cx: 270, cy: 506, rx: 34, ry: 24, fill: C.tights }, torsoB); // seat: joins the thighs to the body
    el('path', { d: TUNIC, fill: C.robe }, torsoB);
    const tunicSh = el('g', { 'clip-path': `url(#lr-tunic-${id})` }, torsoB);
    el('path', { d: 'M200,280 H270 C262,380 262,460 266,560 H200Z', fill: C.robeTint, opacity: 0.3 }, tunicSh);
    el('path', { d: 'M200,280 H270 C262,380 262,460 266,560 H200Z', fill: 'url(#lr-dot-a)', opacity: 0.55 }, tunicSh);
    el('path', { d: 'M220,496 C270,506 330,506 380,494 V540 H220Z', fill: C.robeEdge }, tunicSh); // ribbed hem
    el('path', { d: 'M220,496 C270,506 330,506 380,494 V540 H220Z', fill: 'url(#lr-dot-a)', opacity: 0.45 }, tunicSh);
    el('path', { d: 'M318,410 Q340,408 356,416 L357,462 Q338,468 318,462Z', fill: C.robeTint, opacity: 0.35 }, tunicSh); // pouch pocket
    el('path', { d: 'M254,296 C292,284 322,298 333,328 C341,356 343,392 339,428', fill: 'none', stroke: C.strap, 'stroke-width': 14, 'stroke-linecap': 'round' }, torsoB);
    el('path', { d: 'M339,428 C320,446 292,454 262,456', fill: 'none', stroke: C.strap, 'stroke-width': 10, 'stroke-linecap': 'round' }, torsoB);
    el('rect', { x: 330, y: 396, width: 18, height: 12, rx: 3, fill: 'none', stroke: C.buckle, 'stroke-width': 4, transform: 'rotate(-6,339,402)' }, torsoB);

    // binoculars on a strap round her neck: a short damped pendulum (where the scarf tails used to fly)
    const binoStrap = el('path', { fill: 'none', stroke: C.strap, 'stroke-width': 4.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, root);
    const bino = el('g', null, root), binoIn = el('g', { transform: 'scale(1.18)' }, bino);
    el('rect', { x: -34, y: 11, width: 12, height: 20, rx: 3, fill: C.binoRim }, binoIn);
    el('rect', { x: -26, y: 6, width: 48, height: 30, rx: 8, fill: C.bino }, binoIn);
    el('rect', { x: 18, y: 1, width: 13, height: 40, rx: 5, fill: C.binoRim }, binoIn);
    el('ellipse', { cx: 31, cy: 21, rx: 3.2, ry: 14, fill: C.lens }, binoIn);
    el('path', { d: 'M-16,13 H10', stroke: '#fff', 'stroke-width': 3.2, 'stroke-linecap': 'round', opacity: 0.28 }, binoIn);
    el('circle', { cx: 0, cy: 4, r: 6, fill: C.binoRim }, binoIn);

    // near arm (world)
    const armEdge = el('path', { fill: 'none', stroke: C.robeEdge, 'stroke-width': 46, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, root);
    const arm = el('path', { fill: 'none', stroke: C.robe, 'stroke-width': 40, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, root);
    const armDots = el('path', { fill: 'none', stroke: 'url(#lr-dot-a)', 'stroke-width': 14, 'stroke-linecap': 'round', opacity: 0.5 }, root);
    const hand = el('circle', { r: 16, fill: C.skin }, root);

    // torso front layer: collar, head, roll neck, lantern sleeve
    const torsoF = el('g', null, root);
    el('rect', { x: 330, y: 246, width: 26, height: 30, rx: 6, fill: C.hair }, torsoF);
    const head = el('g', null, torsoF);
    const hood = el('path', { fill: C.robe }, head);
    const hoodShadeG = el('g', { 'clip-path': `url(#lr-hood-${id})` }, head);
    const HOOD_SHADE = 'M120,20 L268,52 C252,130 248,210 262,300 L110,300Z';
    el('path', { d: HOOD_SHADE, fill: C.robeTint, opacity: 0.26 }, hoodShadeG);
    el('path', { d: HOOD_SHADE, fill: 'url(#lr-dot-a)', opacity: 0.55 }, hoodShadeG);
    const pom = el('g', null, head);
    el('circle', { r: 30, fill: C.pom }, pom);
    el('path', { d: 'M-4,28 A30,30 0 0 0 28,-6 A26,26 0 0 1 -4,28Z', fill: 'url(#lr-dot-a)', opacity: 0.4 }, pom);
    el('path', { d: 'M268,247 L267,150 C268,118 290,96 322,92 C360,89 392,104 402,140 L403,153 L394,151 L389,157 L382,151 L371,154 L364,149 L353,153 L347,247Z', fill: C.hair }, head);
    el('path', { d: 'M346,151 L401,151 C405,166 405,182 403,196 C407,200 411,204 410,208 C408,212 404,213 401,214 C399,230 391,246 377,253 C364,259 352,259 343,256Z', fill: C.skin }, head);
    el('ellipse', { cx: 364, cy: 218, rx: 14.5, ry: 13.5, fill: C.blush, opacity: 0.9 }, head); // inside the face, clear of the hair
    const eyeOpen = el('g', null, head);
    const eyeBall = el('ellipse', { cx: 377, cy: 186, rx: 7.6, ry: 13, fill: C.hair }, eyeOpen);
    const eyeHi = el('circle', { cx: 379.6, cy: 180, r: 2.6, fill: '#fff' }, eyeOpen);
    const eyeHappy = el('path', { d: 'M368,191 Q377,177 386,191', fill: 'none', stroke: C.hair, 'stroke-width': 4.2, 'stroke-linecap': 'round' }, head);
    const eyeSad = el('path', { d: 'M368,185 Q377,194 386,185', fill: 'none', stroke: C.hair, 'stroke-width': 4.2, 'stroke-linecap': 'round' }, head);
    const mSmile = el('path', { d: 'M384,227 Q392,234 400,224', fill: 'none', stroke: C.mouth, 'stroke-width': 2.8, 'stroke-linecap': 'round' }, head);
    const mOpen = el('path', { d: 'M383,224 Q392,242 402,222 Q392,227 383,224Z', fill: C.mouth }, head);
    const mFrown = el('path', { d: 'M385,232 Q392,225 399,231', fill: 'none', stroke: C.mouth, 'stroke-width': 2.8, 'stroke-linecap': 'round' }, head);
    const wrap = el('path', { d: WRAP, fill: C.robeEdge }, torsoF);
    const wrapShade = el('g', { 'clip-path': `url(#lr-wrap-${id})` }, torsoF);
    el('path', { d: 'M228,291 Q290,302 362,288 L362,315 L228,315Z', fill: C.robeTint, opacity: 0.4 }, wrapShade);
    el('path', { d: 'M228,291 Q290,302 362,288 L362,315 L228,315Z', fill: 'url(#lr-dot-a)', opacity: 0.5 }, wrapShade);
    const lSleeve = el('g', null, torsoF);
    el('path', { d: 'M336,333 L361,356', fill: 'none', stroke: C.robeEdge, 'stroke-width': 36, 'stroke-linecap': 'round' }, lSleeve);
    el('path', { d: 'M336,333 L361,356', fill: 'none', stroke: C.robe, 'stroke-width': 30, 'stroke-linecap': 'round' }, lSleeve);

    // lantern (world)
    const lHand = el('circle', { r: 15, fill: C.skin }, root);
    const stick = el('line', { stroke: C.stick, 'stroke-width': 6, 'stroke-linecap': 'round' }, root);
    const lan = el('g', null, root);
    el('line', { x1: 0, y1: 0, x2: 0, y2: 26, stroke: C.stick, 'stroke-width': 2.4 }, lan);
    el('rect', { x: -13, y: 24, width: 26, height: 9, rx: 2, fill: C.cap }, lan);
    const lBody = el('ellipse', { cx: 0, cy: 70, rx: 41, ry: 38, fill: C.lantern }, lan);
    for (let k = -2; k <= 2; k++) { const dy = k * 13, hw = Math.sqrt(1 - (dy / 38) ** 2) * 41 - 3; el('line', { x1: -hw, y1: 70 + dy, x2: hw, y2: 70 + dy, stroke: C.rib, 'stroke-width': 3, 'stroke-linecap': 'round' }, lan); }
    el('path', { d: 'M-30,56 Q-34,70 -30,84', fill: 'none', stroke: '#fff', 'stroke-width': 4, 'stroke-linecap': 'round', opacity: 0.55 }, lan);
    el('rect', { x: -11, y: 106, width: 22, height: 8, rx: 2, fill: C.cap }, lan);

    const bones = el('g', { opacity: 0, fill: 'none', stroke: C.bone, 'stroke-width': 4, 'stroke-linecap': 'round' }, svg);
    const boneLines = el('path', null, bones);
    const boneDots = el('g', { fill: C.bone, stroke: '#fff', 'stroke-width': 2 }, bones);
    const dots = [];
    for (let i = 0; i < 16; i++) dots.push(el('circle', { r: 6 }, boneDots));

    // state
    const st = {
      mode: opts.mode || 'stand', prev: null, blend: 1, time: Math.random() * 10,
      ph: { walk: Math.random(), bike: Math.random(), idle: Math.random(), kick: 0 },
      tip: [0, 0], tipV: [0, 0], th: 0, thV: 0, pivPrev: null, pivV: [0, 0], wind: 0.2,
      bth: 0, bthV: 0, bPrev: null, bV: [0, 0],
      hipPrevY: null, hipV: 0, blinkAt: 1 + Math.random() * 3, glow: 0,
      bones: !!opts.bones, playing: opts.playing !== false
    };

    function frameMat(P) { // torso frame: rotate rest points by lean about the hips, then move hips
      const a = P.lean * D, ca = Math.cos(a), sa = Math.sin(a);
      return p => { const x = p[0] - HIP[0], y = p[1] - HIP[1]; return [P.hip[0] + x * ca - y * sa, P.hip[1] + x * sa + y * ca]; };
    }
    function hoodD(tp) {
      const tx = tp[0], ty = tp[1];
      return `M${f1(156 + tx)},${f1(76 + ty)} C${f1(190 + tx * 0.5)},${f1(48 + ty * 0.5)} 290,38 345,62 C382,80 400,108 406,140 L352,152 L348,262 C305,288 252,288 226,268 C176,236 158,182 158,${f1(136 + ty * 0.25)} C${f1(156 + tx * 0.55)},${f1(116 + ty * 0.55)} ${f1(150 + tx * 0.85)},${f1(94 + ty * 0.85)} ${f1(156 + tx)},${f1(76 + ty)}Z`;
    }
    function render(P, dt) {
      const F = frameMat(P);
      const tf = `translate(${f1(P.hip[0] - HIP[0])},${f1(P.hip[1] - HIP[1])}) rotate(${f1(P.lean)},${HIP[0]},${HIP[1]})`;
      root.setAttribute('transform', `translate(0,${f1(-P.lift)})` + (P.flip < 0 ? ` translate(550,0) scale(-1,1)` : ''));
      bones.setAttribute('transform', root.getAttribute('transform'));
      torsoB.setAttribute('transform', tf); torsoF.setAttribute('transform', tf);

      // secondary motion: hip vertical velocity drives the springs
      const hy = P.hip[1] - P.lift;
      if (st.hipPrevY == null) st.hipPrevY = hy;
      const hv = (hy - st.hipPrevY) / Math.max(dt, 1e-3), ha = (hv - st.hipV) / Math.max(dt, 1e-3);
      st.hipPrevY = hy; st.hipV = hv;
      const sub = Math.max(1, Math.ceil(dt / (1 / 120))), h = dt / sub;
      for (let i = 0; i < sub; i++) {
        for (let k = 0; k < 2; k++) {
          const acc = -140 * (st.tip[k] - P.tipT[k]) - 10 * st.tipV[k] - (k === 1 ? clamp(ha, -4000, 4000) * 0.012 : 0);
          st.tipV[k] += acc * h; st.tip[k] += st.tipV[k] * h;
        }
      }
      st.tip = st.tip.map(v => clamp(v, -30, 30));
      hood.setAttribute('d', hoodD(st.tip)); hoodClipP.setAttribute('d', hoodD(st.tip));
      pom.setAttribute('transform', `translate(${f1(146 + st.tip[0] * 1.15)},${f1(62 + st.tip[1] * 1.15)})`);
      head.setAttribute('transform', `rotate(${f1(P.head)},330,262)`);

      // pack: hung from the top of her back, turned with her body (plus its own tilt), shoved up on the bike
      const pa0 = F([262, 300]);
      packG.setAttribute('transform', `translate(${f1(pa0[0] + P.pack[0])},${f1(pa0[1] + P.pack[1])}) rotate(${f1(P.lean + P.packRot)})`);

      // legs
      const hips = [F([258, 505]), F([285, 505])];
      const legs = [0, 1].map(i => ik(hips[i], P.ank[i], LEG[0], LEG[1], 1));
      [[legF, bootF], [legN, bootN]].forEach(([lp, bt], i) => {
        const [knee, ank] = legs[i];
        lp.setAttribute('d', `M${pt(hips[i])} L${pt(knee)} L${pt(ank)}`);
        bt.setAttribute('transform', `translate(${pt(ank)}) rotate(${f1(P.footA[i])})`);
      });

      // bike
      bike.setAttribute('opacity', P.bikeOn > 0.5 ? 1 : 0);
      bike.setAttribute('transform', P.bikeLie ? 'translate(-150,400) scale(0.64,0.4)' : '');
      const nearOn = P.bikeOn > 0.5 && !P.bikeLie ? 1 : 0;
      crankN.setAttribute('opacity', nearOn); pedalN.setAttribute('opacity', nearOn);
      if (P.bikeOn > 0.5 && P.pedals) {
        const [pf, pn] = P.pedals;
        crankF.setAttribute('x1', BK.c[0]); crankF.setAttribute('y1', BK.c[1]); crankF.setAttribute('x2', f1(pf[0])); crankF.setAttribute('y2', f1(pf[1]));
        crankN.setAttribute('x1', BK.c[0]); crankN.setAttribute('y1', BK.c[1]); crankN.setAttribute('x2', f1(pn[0])); crankN.setAttribute('y2', f1(pn[1]));
        pedalF.setAttribute('x', f1(pf[0] - 12)); pedalF.setAttribute('y', f1(pf[1] - 3.5));
        pedalN.setAttribute('x', f1(pn[0] - 12)); pedalN.setAttribute('y', f1(pn[1] - 3.5));
        wheels.forEach(w => w.sp.setAttribute('transform', `rotate(${f1(P.crank / D * 1.9)},${w.c[0]},${w.c[1]})`));
      }

      // near arm
      const sh = F([300, 330]);
      let target;
      if (P.hand) target = P.hand; else { const a = (P.handAng || 0) + P.lean * D; target = [sh[0] + 120 * Math.sin(a), sh[1] + 120 * Math.cos(a)]; }
      const [elb, wr] = ik(sh, target, ARM[0], ARM[1], P.hand ? 1 : -1);
      const wr2 = [lerp(elb[0], wr[0], 0.86), lerp(elb[1], wr[1], 0.86)];
      const ad = `M${pt(sh)} L${pt(elb)} L${pt(wr2)}`;
      armEdge.setAttribute('d', ad); arm.setAttribute('d', ad);
      armDots.setAttribute('d', `M${pt([lerp(sh[0], elb[0], 0.25) - 8, lerp(sh[1], elb[1], 0.25)])} L${pt([elb[0] - 8, elb[1]])} L${pt([wr2[0] - 6, wr2[1]])}`);
      hand.setAttribute('cx', f1(wr[0])); hand.setAttribute('cy', f1(wr[1]));

      // lantern: stick from the hand (or the handlebar), pendulum in world space
      let base, sa;
      const inHand = P.lantOn > 0.5 && P.lantOn < 1.5, onGround = P.lantOn >= 1.5;
      if (inHand) { base = F(P.lantHand); sa = (P.stickA + P.lean) * D; } else if (onGround) { base = P.lantGround; sa = 0; } else { base = [BK.stem[0], BK.stem[1] - 4]; sa = -11 * D; }
      const tip = inHand ? [base[0] + 78 * Math.cos(sa), base[1] + 78 * Math.sin(sa)] : onGround ? P.lantGround : BK.lamp;
      lHand.setAttribute('opacity', inHand ? 1 : 0); lSleeve.setAttribute('opacity', inHand ? 1 : 0);
      stick.setAttribute('opacity', onGround ? 0 : 1);
      lHand.setAttribute('cx', f1(base[0])); lHand.setAttribute('cy', f1(base[1]));
      stick.setAttribute('x1', f1(base[0])); stick.setAttribute('y1', f1(base[1])); stick.setAttribute('x2', f1(tip[0])); stick.setAttribute('y2', f1(tip[1]));
      const piv = [tip[0], tip[1] - P.lift];
      if (!st.pivPrev) st.pivPrev = piv;
      const pv = [(piv[0] - st.pivPrev[0]) / Math.max(dt, 1e-3), (piv[1] - st.pivPrev[1]) / Math.max(dt, 1e-3)];
      const pa = [clamp((pv[0] - st.pivV[0]) / Math.max(dt, 1e-3), -6000, 6000), clamp((pv[1] - st.pivV[1]) / Math.max(dt, 1e-3), -6000, 6000)];
      st.pivPrev = piv; st.pivV = pv;
      const Lp = 70, g = 2200, windF = -260 * P.speed;
      for (let i = 0; i < sub; i++) {
        const fx = -pa[0] + windF, fy = g - pa[1];
        const acc = (fx * Math.cos(st.th) - fy * Math.sin(st.th)) / Lp - 2.6 * st.thV;
        st.thV += acc * h; st.th += st.thV * h;
      }
      st.th = onGround ? 0 : clamp(st.th, -1.2, 1.2); if (onGround) st.thV = 0;
      lan.setAttribute('transform', `translate(${pt(tip)}) rotate(${f1(-st.th / D)})`);
      const lc = [tip[0] + 70 * Math.sin(st.th), tip[1] + 70 * Math.cos(st.th)];
      st.glow = lerp(st.glow, P.glow, clamp(dt * 4, 0, 1));
      const flick = 0.92 + 0.08 * Math.sin(st.time * 7.3) * Math.sin(st.time * 3.1);
      glow.setAttribute('cx', f1(lc[0])); glow.setAttribute('cy', f1(lc[1])); glow.setAttribute('opacity', f1(st.glow * flick * 100) / 100);
      lBody.setAttribute('fill', st.glow > 0.5 ? C.lantern : C.lanternDark);

      // binoculars: pendulum from the front of her neck; footfalls bounce them, speed swings them back
      st.wind = lerp(st.wind, P.wind, clamp(dt * 2.5, 0, 1));
      const bp = F([344, 300]), bpw = [bp[0], bp[1] - P.lift];
      if (!st.bPrev) st.bPrev = bpw;
      const bv = [(bpw[0] - st.bPrev[0]) / Math.max(dt, 1e-3), (bpw[1] - st.bPrev[1]) / Math.max(dt, 1e-3)];
      const ba = [clamp((bv[0] - st.bV[0]) / Math.max(dt, 1e-3), -6000, 6000), clamp((bv[1] - st.bV[1]) / Math.max(dt, 1e-3), -6000, 6000)];
      st.bPrev = bpw; st.bV = bv;
      const Lb = 84, wb = -150 * P.speed;
      for (let i = 0; i < sub; i++) {
        const fx = -ba[0] + wb, fy = 2200 - ba[1];
        const acc = (fx * Math.cos(st.bth) - fy * Math.sin(st.bth)) / Lb - 3.4 * st.bthV;
        st.bthV += acc * h; st.bth += st.bthV * h;
      }
      st.bth = clamp(st.bth, -0.55, 0.9);
      const be = [bp[0] + Lb * Math.sin(st.bth), bp[1] + Lb * Math.cos(st.bth)];
      bino.setAttribute('transform', `translate(${pt(be)}) rotate(${f1(-st.bth / D * 0.6)})`);
      const s1 = F([326, 300]), s2 = F([352, 296]);
      binoStrap.setAttribute('d', `M${pt(s1)} L${pt(be)} L${pt(s2)}`);

      // face
      const f = P.face;
      eyeOpen.setAttribute('opacity', f.eye === 'open' ? 1 : 0);
      eyeHappy.setAttribute('opacity', f.eye === 'happy' ? 1 : 0);
      eyeSad.setAttribute('opacity', f.eye === 'sad' ? 1 : 0);
      mSmile.setAttribute('opacity', f.mouth === 'smile' ? 1 : 0);
      mOpen.setAttribute('opacity', f.mouth === 'open' ? 1 : 0);
      mFrown.setAttribute('opacity', f.mouth === 'frown' ? 1 : 0);
      let ry = 13;
      const bt = st.time - st.blinkAt;
      if (bt > 0 && bt < 0.15) ry = lerp(13, 1.4, Math.sin(Math.PI * bt / 0.15));
      else if (bt >= 0.15) st.blinkAt = st.time + 2.2 + Math.random() * 3.2;
      eyeBall.setAttribute('ry', f1(ry)); eyeHi.setAttribute('opacity', ry > 8 ? 1 : 0);

      // bones
      bones.setAttribute('opacity', st.bones ? 1 : 0);
      if (st.bones) {
        const neck = F([330, 262]), headC = F([330 + 40 * Math.cos((P.head - 70) * D), 262 + 40 * Math.sin((P.head - 70) * D)]);
        boneLines.setAttribute('d', `M${pt(hips[0])} L${pt(legs[0][0])} L${pt(legs[0][1])} M${pt(hips[1])} L${pt(legs[1][0])} L${pt(legs[1][1])} M${pt(P.hip)} L${pt(neck)} L${pt(headC)} M${pt(sh)} L${pt(elb)} L${pt(wr)} M${pt(tip)} L${pt(lc)} M${pt(bp)} L${pt(be)}`);
        const J = [hips[0], legs[0][0], legs[0][1], hips[1], legs[1][0], legs[1][1], P.hip, neck, headC, sh, elb, wr, tip, lc, bp, be];
        dots.forEach((d, i) => { d.setAttribute('cx', f1(J[i][0])); d.setAttribute('cy', f1(J[i][1])); });
      }
    }

    const api = {
      svg,
      set(o) {
        if (o.mode && o.mode !== st.mode) {
          st.prev = poseFor(st.mode, st.time, st.ph); st.blend = 0; st.mode = o.mode;
          if (o.mode === 'held' || o.mode === 'back') st.ph.kick = 0;
        }
        if ('bones' in o) st.bones = !!o.bones;
        if ('playing' in o) st.playing = !!o.playing;
      },
      get mode() { return st.mode; },
      tick(dt, scale) {
        dt = Math.min(dt, 0.05) * (scale == null ? 1 : scale);
        if (st.playing) {
          st.time += dt;
          st.ph.walk = (st.ph.walk + dt / 1.0) % 1;
          st.ph.bike = (st.ph.bike + dt / 0.78) % 1;
          st.ph.idle = (st.ph.idle + dt / 3.4) % 1;
          st.ph.kick = (st.ph.kick + dt / 0.9) % 1;
        }
        let P = poseFor(st.mode, st.time, st.ph);
        if (st.blend < 1 && st.prev) {
          st.blend = Math.min(1, st.blend + dt / 0.28);
          const k = smooth(st.blend);
          const keep = { face: P.face, bikeOn: P.bikeOn, bikeLie: P.bikeLie, pedals: P.pedals, hand: P.hand, lantOn: P.lantOn, flip: P.flip };
          P = mix(st.prev, P, k); Object.assign(P, keep);
          if (keep.hand == null && st.prev.hand) P.hand = null;
        }
        render(P, Math.max(dt, 1 / 240));
      }
    };
    api.tick(0.016);
    return api;
  }

  // one shared clock for every instance on the page; off-screen ones sleep
  const live = new Set();
  let last = 0, running = false, timeScale = 1;
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(es => es.forEach(e => { e.target.__lrVisible = e.isIntersecting; }), { rootMargin: '120px' }) : null;
  function loop(t) {
    const dt = last ? (t - last) / 1000 : 0.016; last = t;
    live.forEach(r => { if (r.svg.__lrVisible !== false) r.tick(reduce ? 0 : dt, timeScale); });
    requestAnimationFrame(loop);
  }
  window.ScoutRig = {
    create(svg, opts) {
      const r = create(svg, opts); live.add(r);
      if (io) { svg.__lrVisible = true; io.observe(svg); }
      if (!running) { running = true; requestAnimationFrame(loop); }
      return r;
    },
    setTimeScale(s) { timeScale = s; },
    colors: C
  };
})();
