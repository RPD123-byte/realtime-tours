/* Lantern: a rigged 2D character, drawn in SVG from the image-gen reference (l1.png).
   Units are the reference's side-view pixels: ground at y=660, the hips rest at (275,505).
   Legs and arms are two-bone IK chains; the boot rolls heel-to-toe; the lantern is a damped
   pendulum hung from the stick; the hood tip and pom-pom are a spring; the scarf tails are
   ribbons in a wind field that rises with speed. The robe and hood are traced point by point from the first
   draft (ref-lantern.png), with its graded halftone: the fold from the back shoulder to the hem, the scarf's
   shadow, the creases, the dark lining under the lifted hem and the two shaded lobes on the back of the hood.
   The robe moves as one cloth through robeWarp; the near arm stays under it unless it reaches out. */
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const C = {
    robe: '#F07A20', robeEdge: '#DC6416', robeTint: '#C9480E', dotA: '#6E1C04',
    scarf: '#F8BE2C', scarfTint: '#F0A020', dotB: '#E8641E', pom: '#F8E68A',
    hair: '#2B2824', skin: '#FAC296', blush: '#FC9F7B', mouth: '#A8452F',
    tights: '#2E2B26', boot: '#24221E', bootCuff: '#3B3731', stick: '#533A22',
    lantern: '#F9E28A', lanternDark: '#EFE2C4', rib: '#E8B430', cap: '#5A3A1E',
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
    [['lr-grain', 4, 0.6], ['lr-dot-s', 6, 1.05], ['lr-dot-m', 6, 1.65], ['lr-dot-l', 6, 2.35]].forEach(([pid, sz, r]) => {
      const pp = el('pattern', { id: pid, width: sz, height: sz, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, d);
      el('circle', { cx: sz / 2, cy: sz / 2, r, fill: C.dotA }, pp);
    });
    const pb = el('pattern', { id: 'lr-dot-b', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(28)' }, d);
    el('circle', { cx: 3, cy: 3, r: 1.35, fill: C.dotB }, pb);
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

  // Robe and hood traced point by point from the first draft's standing pose (ref-lantern.png, 1:1).
  const ROBE = [[262,296],[296,292],[330,300],[340,322],[346,345],[350,370],[352,395],[358,420],[365,445],[370,470],[373,495],[376,514],[371,529],[350,535],[320,538],[282,541],[232,542],[190,540],[160,534],[138,526],[116,518],[94,516],[76,520],[67,515],[72,505],[87,493],[100,480],[113,466],[127,453],[141,440],[156,424],[170,399],[183,376],[196,355],[211,334],[228,316],[246,302]];
  // the inside of the cloak, seen under the hem where it lifts
  const LINING = [[120,470],[90,488],[70,505],[62,520],[70,535],[90,550],[114,560],[144,567],[174,569],[204,566],[234,565],[279,560],[324,548],[354,539],[372,531],[382,515],[362,470],[240,470]];
  const ROBE_SHADE = [
    // shadow the scarf casts on the back of the shoulders
    { pts: [[188,322],[246,320],[254,334],[238,348],[224,364],[206,380],[186,385],[176,366],[182,344]], tint: 0.38, dots: 'l', op: 0.9 },
    // the long fold from the back shoulder down to the hem: a soft band with a dark core
    { pts: [[230,346],[246,348],[254,394],[248,425],[238,450],[225,475],[214,500],[216,526],[186,530],[156,526],[164,500],[186,475],[209,450],[226,425],[236,394]], tint: 0.2, dots: 'm', op: 0.8 },
    { pts: [[238,362],[245,395],[239,425],[229,450],[216,476],[206,500],[202,522],[184,522],[188,500],[200,476],[219,450],[233,424],[239,395]], tint: 0.18, dots: 'l', op: 0.9 },
    // a short crease under the scarf, and the crease along the front opening
    { pts: [[261,334],[271,334],[276,358],[271,382],[264,360]], tint: 0.15, dots: 'm', op: 0.75 },
    { pts: [[333,318],[343,318],[347,400],[350,470],[351,522],[341,522],[339,470],[337,400]], tint: 0.12, dots: 's', op: 0.85 },
    // under the lantern arm's sleeve
    { pts: [[342,382],[366,382],[370,400],[364,421],[350,430],[340,410]], tint: 0.3, dots: 'l', op: 0.9 },
    // the hem's edge rolling under at the back corner
    { pts: [[60,500],[110,508],[150,522],[190,534],[150,545],[90,540],[60,530]], tint: 0.22, dots: 'm', op: 0.7 }
  ];
  const HOOD = [[158,72],[196,55],[232,51],[262,53],[300,60],[334,71],[352,80],[368,92],[386,108],[399,126],[405,142],[380,147],[352,152],[350,207],[348,262],[305,282],[262,284],[226,272],[200,272],[182,262],[170,248],[162,230],[162,212],[166,195],[172,178],[178,163],[182,148],[183,136],[180,124],[172,106],[164,88]];
  const HOOD_TIP = [158, 72];
  const HOOD_SHADE = [
    // two shaded lobes on the back of the hood with a lighter ridge of fabric between them
    { pts: [[172,80],[206,76],[238,80],[234,98],[220,116],[206,134],[197,148],[186,151],[178,122],[171,98]], tint: 0.2, dots: 'm', op: 0.75 },
    { pts: [[178,128],[192,140],[195,186],[185,198],[176,170]], tint: 0.12, dots: 's', op: 0.8 },
    { pts: [[194,182],[214,192],[231,210],[243,236],[251,256],[266,266],[244,278],[204,278],[178,262],[170,236],[173,208],[182,192]], tint: 0.24, dots: 'm', op: 0.85 },
    { pts: [[210,222],[232,226],[245,250],[258,266],[232,274],[206,270],[196,250],[200,232]], tint: 0.2, dots: 'l', op: 0.9 }
  ];
  // closed Catmull-Rom spline through points, as cubic Beziers
  function spline(P) {
    const n = P.length, g = i => P[(i + n) % n];
    let d = 'M' + pt(P[0]);
    for (let i = 0; i < n; i++) {
      const p0 = g(i - 1), p1 = g(i), p2 = g(i + 1), p3 = g(i + 2);
      d += ` C${pt([p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6])} ${pt([p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6])} ${pt(p2)}`;
    }
    return d + 'Z';
  }
  // the robe moves as one cloth: the further down and the further back (or forward) a point is, the more it follows
  // the pose's back (bx, by) or front (fx, fy) offset; w ripples the hem
  function robeWarp(c) {
    return p => {
      const t = Math.pow(clamp((p[1] - 300) / 235, 0, 1), 1.25);
      const wb = clamp((300 - p[0]) / 230, 0, 1), wf = clamp((p[0] - 250) / 130, 0, 1);
      return [p[0] + t * (wb * c.bx + wf * c.fx), p[1] + t * (wb * c.by + wf * c.fy) + c.w * t * Math.sin(p[0] * 0.025)];
    };
  }
  // bike geometry (world units)
  const BK = { rw: [150, 586], fw: [440, 586], r: 74, c: [272, 590], cr: 24, seat: [236, 486], grip: [364, 424], hip: [240, 474], stem: [402, 444], lamp: [452, 430] };

  function poseFor(mode, t, ph) {
    // ph: {walk, bike, idle, kick} phases in [0,1)
    const P = { mode, root: [0, 0], lift: 0, flip: 1, hip: [HIP[0], HIP[1]], lean: 0, head: 0,
      ank: [[250, 615], [290, 615]], footA: [0, 0], hand: null, lantHand: [372, 366], lantOn: 1,
      stickA: -32, cape: { fx: 0, fy: 0, bx: 0, by: 0, w: 0 }, wind: 0.2, tipT: [0, 0], armOver: 0, peek: 0,
      face: { eye: 'open', mouth: 'smile' }, glow: 0, bikeOn: 0, crank: 0, speed: 0, bikeLie: 0, lantGround: [450, 546] };
    if (mode === 'walk') {
      const tt = ph.walk;
      const nf = walkFoot(tt), ff = walkFoot((tt + 0.5) % 1);
      P.hip = [HIP[0], HIP[1] + 3.5 * Math.cos(4 * Math.PI * tt)];
      P.lean = 4;
      P.ank = [[258 + ff.x - 4, G - bootDrop(ff.a) + ff.y], [285 + nf.x + 4, G - bootDrop(nf.a) + nf.y]];
      P.footA = [ff.a, nf.a];
      const th = 0.15 - 0.22 * (nf.x / 36); // the hand stays in front, where it comes out through the cloak
      P.handAng = th;
      P.head = -3 + 1.6 * Math.sin(4 * Math.PI * tt - 0.7);
      P.lantHand = [372, 366 + 2.5 * Math.sin(4 * Math.PI * tt - 1)];
      P.cape = { fx: 6 * (nf.x / 36), fy: -2 * Math.abs(nf.x / 36), bx: -20 - 7 * (ff.x / 36), by: -48 + 6 * Math.sin(4 * Math.PI * tt), w: 4 * Math.sin(TAU * tt * 2) };
      P.peek = 1;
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
      P.hand = BK.grip; P.lantOn = 0; P.armOver = 1;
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
      P.wind = sad ? 0.05 : 0.5; P.tipT = sad ? [4, 10] : [-4, -6]; P.armOver = sad ? 0 : 1;
      P.face = sad ? { eye: 'sad', mouth: 'frown' } : { eye: 'happy', mouth: 'open' };
      P.glow = sad ? 0.15 : 1;
    } else if (mode === 'sit' || mode === 'sitBike') {
      // paused: sat on the ground, legs out, holding her feet, the lantern set down beside them (from the Scout rig).
      // sitBike: the same, with the bike lying on the ground behind her
      const b = Math.sin(ph.idle * TAU);
      P.hip = [214, 636 + 0.6 * b]; P.lean = 27 + 1.2 * b;
      P.head = -18 + 1.4 * Math.sin(ph.idle * TAU + 1);
      P.ank = [[P.hip[0] + 92, 626], [P.hip[0] + 112, 630]];
      P.footA = [-74, -80];
      P.hand = [P.hip[0] + 150, 598 + 0.8 * b]; P.armOver = 1;
      P.lantOn = 2; P.lantGround = [P.hip[0] + 236, 546];
      P.cape = { fx: -70, fy: -96, bx: -4 + 1.5 * b, by: -46, w: 1 * b };
      P.wind = 0.1; P.tipT = [2, 4]; P.glow = 0; P.speed = 0;
      if (mode === 'sitBike') { P.bikeOn = 1; P.bikeLie = 1; P.crank = 0.06 * TAU;
        P.pedals = [[BK.c[0] - BK.cr, BK.c[1]], [BK.c[0] + BK.cr, BK.c[1]]]; }
    } else { // stand
      const b = Math.sin(ph.idle * TAU);
      P.hip = [HIP[0], HIP[1] + 1.4 * b];
      P.head = -1 + 1.6 * Math.sin(ph.idle * TAU + 1);
      P.handAng = 0.03 * b;
      P.lantHand = [372, 366 + 1.2 * Math.sin(ph.idle * TAU + 0.6)];
      P.cape = { fx: 1.5 * b, fy: 0, bx: 2 * b, by: 0, w: 1.5 * b };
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
    const capeClip = el('clipPath', { id: 'lr-cape-' + id }, defs), capeClipP = el('path', null, capeClip);
    const hoodClip = el('clipPath', { id: 'lr-hood-' + id }, defs), hoodClipP = el('path', null, hoodClip);
    const wrapClip = el('clipPath', { id: 'lr-wrap-' + id }, defs);
    const WRAP = 'M236,272 C276,258 322,258 348,268 C357,283 356,300 347,313 C312,321 272,319 240,312 C229,300 229,284 236,272Z';
    el('path', { d: WRAP }, wrapClip);

    const root = el('g', null, svg);
    const glow = el('circle', { r: 135, fill: 'url(#lr-glow)', opacity: 0 }, root);
    const tails = [0, 1].map(() => { const g = el('g', null, root); return { g, main: el('path', { fill: C.scarf }, g), shade: el('path', { fill: C.scarfTint, opacity: 0.45 }, g), dots: el('path', { fill: 'url(#lr-dot-b)', opacity: 0.7 }, g) }; });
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

    const legN = el('path', { fill: 'none', stroke: C.tights, 'stroke-width': 34, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, root);
    const bootN = el('g', null, root);
    [bootF, bootN].forEach(b => {
      el('path', { d: 'M-18,-16 H17 V12 C24,17 34,19 41,25 C47,31 47,39 45,45 H-21 C-23,36 -21,25 -18,17Z', fill: C.boot }, b);
      el('rect', { x: -19, y: -18, width: 38, height: 9, rx: 3, fill: C.bootCuff }, b);
    });

    // torso back layer: cape
    const torsoB = el('g', null, root);
    el('ellipse', { cx: 268, cy: 494, rx: 36, ry: 26, fill: C.tights }, torsoB); // seat: joins the thighs to the body when the cape lifts
    // riso: the yellow plate printed a hair off the orange, so a sliver of yellow shows along the edges
    const capeMis = el('path', { fill: C.scarf, transform: 'translate(-3,2.5)' }, torsoB);
    const lining = el('path', { fill: C.robeTint }, torsoB);
    const liningDots = el('path', { fill: 'url(#lr-dot-l)', opacity: 0.95 }, torsoB);
    const cape = el('path', { fill: C.robe }, torsoB);
    const capeShade = el('g', { 'clip-path': `url(#lr-cape-${id})` }, torsoB);
    const capeGrain = el('rect', { x: -100, y: 150, width: 700, height: 600, fill: 'url(#lr-grain)', opacity: 0.12 }, capeShade);
    const shadeLayers = (list, g) => list.map(sh => ({ sh,
      fringe: el('path', { fill: 'none', stroke: 'url(#lr-dot-s)', 'stroke-width': sh.dots === 's' ? 6 : 14, 'stroke-linejoin': 'round', opacity: sh.op * 0.75 }, g),
      tint: el('path', { fill: C.robeTint, opacity: sh.tint }, g), dots: el('path', { fill: `url(#lr-dot-${sh.dots})`, opacity: sh.op }, g) }));
    const setShade = (l, d) => { l.fringe.setAttribute('d', d); l.tint.setAttribute('d', d); l.dots.setAttribute('d', d); };
    const robeShade = shadeLayers(ROBE_SHADE, capeShade);

    // near arm (world)
    const armG = el('g', null, root);
    const armEdge = el('path', { fill: 'none', stroke: C.robeEdge, 'stroke-width': 44, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, armG);
    const arm = el('path', { fill: 'none', stroke: C.robe, 'stroke-width': 38, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, armG);
    const sleeveEdge = el('path', { fill: C.robeEdge, stroke: C.robeEdge, 'stroke-width': 6, 'stroke-linejoin': 'round' }, armG);
    const sleeve = el('path', { fill: C.robe }, armG);
    const sleeveDots = el('path', { fill: 'url(#lr-dot-a)', opacity: 0.5 }, armG);
    const cuff = el('ellipse', { fill: C.dotA }, armG);
    const hand = el('circle', { r: 16, fill: C.skin }, armG);
    // the hand coming out through the front of the cloak while walking
    const peek = el('g', null, root);
    const peekCuff = el('path', { fill: C.robe, stroke: C.robeEdge, 'stroke-width': 4, 'stroke-linejoin': 'round' }, peek);
    const peekHand = el('circle', { r: 15, fill: C.skin }, peek);

    root.insertBefore(peek, torsoB.nextSibling);
    // torso front layer: collar, head, scarf wrap, lantern sleeve
    const torsoF = el('g', null, root);
    el('rect', { x: 330, y: 246, width: 26, height: 30, rx: 6, fill: C.hair }, torsoF);
    const head = el('g', null, torsoF);
    const hoodMis = el('path', { fill: C.scarf, transform: 'translate(-3,2.5)' }, head);
    const hood = el('path', { fill: C.robe }, head);
    const hoodShadeG = el('g', { 'clip-path': `url(#lr-hood-${id})` }, head);
    el('rect', { x: 60, y: -20, width: 400, height: 340, fill: 'url(#lr-grain)', opacity: 0.12 }, hoodShadeG);
    const hoodShade = shadeLayers(HOOD_SHADE, hoodShadeG);
    const pom = el('g', null, head);
    el('circle', { r: 30, fill: C.pom }, pom);
    el('path', { d: 'M-4,28 A30,30 0 0 0 28,-6 A26,26 0 0 1 -4,28Z', fill: 'url(#lr-dot-b)', opacity: 0.45 }, pom);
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
    const wrap = el('path', { d: WRAP, fill: C.scarf }, torsoF);
    const wrapShade = el('g', { 'clip-path': `url(#lr-wrap-${id})` }, torsoF);
    el('path', { d: 'M226,297 Q290,310 362,292 L362,328 L226,328Z', fill: C.scarfTint, opacity: 0.45 }, wrapShade);
    el('path', { d: 'M226,297 Q290,310 362,292 L362,328 L226,328Z', fill: 'url(#lr-dot-b)', opacity: 0.6 }, wrapShade);
    const lSleeve = el('g', null, torsoF);
    const SLEEVE = spline([[336,326],[352,334],[366,348],[377,362],[381,377],[376,389],[362,391],[349,386],[342,370],[337,348]]);
    el('path', { d: SLEEVE, fill: C.scarf, transform: 'translate(-2.5,2)' }, lSleeve);
    el('path', { d: SLEEVE, fill: C.robe }, lSleeve);
    el('path', { d: SLEEVE, fill: 'url(#lr-grain)', opacity: 0.12 }, lSleeve);
    const SLEEVE_SH = spline([[342,366],[356,380],[374,386],[362,391],[349,386]]);
    el('path', { d: SLEEVE_SH, fill: C.robeTint, opacity: 0.3 }, lSleeve);
    el('path', { d: SLEEVE_SH, fill: 'url(#lr-dot-m)', opacity: 0.8 }, lSleeve);
    el('path', { d: 'M339,334 C346,352 350,372 352,386', fill: 'none', stroke: 'url(#lr-dot-s)', 'stroke-width': 6, opacity: 0.8 }, lSleeve);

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
      hipPrevY: null, hipV: 0, blinkAt: 1 + Math.random() * 3, glow: 0,
      bones: !!opts.bones, playing: opts.playing !== false
    };

    function frameMat(P) { // torso frame: rotate rest points by lean about the hips, then move hips
      const a = P.lean * D, ca = Math.cos(a), sa = Math.sin(a);
      return p => { const x = p[0] - HIP[0], y = p[1] - HIP[1]; return [P.hip[0] + x * ca - y * sa, P.hip[1] + x * sa + y * ca]; };
    }
    // a bell sleeve from s to its cuff c: narrow at s, wide at the cuff, fuller on the side that hangs down
    function bellD(s, c, w0, wt, wb) {
      const L = Math.hypot(c[0] - s[0], c[1] - s[1]) || 1, u = [(c[0] - s[0]) / L, (c[1] - s[1]) / L];
      let n = [-u[1], u[0]]; if (n[1] < 0) n = [-n[0], -n[1]];
      const at = (p, k) => [p[0] + n[0] * k, p[1] + n[1] * k];
      const m = [lerp(s[0], c[0], 0.55), lerp(s[1], c[1], 0.55)];
      const full = `M${pt(at(s, -w0))} L${pt(at(c, -wt))} L${pt(at(c, wb))} Q${pt(at(m, wb * 0.9))} ${pt(at(s, w0))}Z`;
      const half = `M${pt(s)} L${pt(c)} L${pt(at(c, wb))} Q${pt(at(m, wb * 0.9))} ${pt(at(s, w0))}Z`;
      const o = at(c, (wb - wt) / 2);
      return { full, half, o, ang: Math.atan2(n[1], n[0]) / D, r: (wb + wt) / 2 };
    }
    function ribbon(base, ang, len, width, amp, freq, phase, droop, time) {
      const N = 18, P = [], dir = [Math.cos(ang), Math.sin(ang)], nrm = [-dir[1], dir[0]];
      for (let i = 0; i <= N; i++) {
        const s = i / N, wav = amp * Math.pow(s, 1.2) * Math.sin(TAU * (0.85 * s - freq * time) + phase);
        P.push([base[0] + dir[0] * len * s + nrm[0] * wav, base[1] + dir[1] * len * s + nrm[1] * wav + droop * s * s]);
      }
      const L = [], R = [], M = [];
      for (let i = 0; i <= N; i++) {
        const a = P[Math.max(0, i - 1)], b = P[Math.min(N, i + 1)];
        let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
        const s = i / N, w = width * (1 - 0.35 * s) / 2;
        L.push([P[i][0] - ty * w, P[i][1] + tx * w]); R.push([P[i][0] + ty * w, P[i][1] - tx * w]); M.push(P[i]);
      }
      const tipPt = [P[N][0] + (P[N][0] - P[N - 1][0]) * 1.6, P[N][1] + (P[N][1] - P[N - 1][1]) * 1.6];
      const main = 'M' + L.map(pt).join(' L') + ' L' + pt(tipPt) + ' L' + R.reverse().map(pt).join(' L') + 'Z';
      const half = 'M' + M.map(pt).join(' L') + ' L' + pt(tipPt) + ' L' + R.map(pt).join(' L') + 'Z';
      return { main, half, spine: P };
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
      const tw = p => { const k = Math.pow(clamp(1 - Math.hypot(p[0] - HOOD_TIP[0], p[1] - HOOD_TIP[1]) / 130, 0, 1), 1.4); return [p[0] + st.tip[0] * k, p[1] + st.tip[1] * k]; };
      const hd = spline(HOOD.map(tw));
      hood.setAttribute('d', hd); hoodClipP.setAttribute('d', hd); hoodMis.setAttribute('d', hd);
      hoodShade.forEach(l => setShade(l, spline(l.sh.pts.map(tw))));
      pom.setAttribute('transform', `translate(${f1(146 + st.tip[0] * 1.15)},${f1(60 + st.tip[1] * 1.15)})`);
      head.setAttribute('transform', `rotate(${f1(P.head)},330,262)`);

      // cape
      const rw = robeWarp(P.cape);
      const cd = spline(ROBE.map(rw)); cape.setAttribute('d', cd); capeClipP.setAttribute('d', cd); capeMis.setAttribute('d', cd);
      const ld = spline(LINING.map(robeWarp({ fx: P.cape.fx * 1.05, fy: P.cape.fy * 1.05, bx: P.cape.bx * 1.1, by: P.cape.by * 1.05, w: P.cape.w * 0.6 })));
      lining.setAttribute('d', ld); liningDots.setAttribute('d', ld);
      robeShade.forEach(l => setShade(l, spline(l.sh.pts.map(rw))));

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
      const ad = `M${pt(sh)} L${pt(elb)}`;
      armEdge.setAttribute('d', ad); arm.setAttribute('d', ad);
      const cf = [lerp(elb[0], wr[0], 0.8), lerp(elb[1], wr[1], 0.8)], s0 = [lerp(elb[0], sh[0], 0.18), lerp(elb[1], sh[1], 0.18)];
      const bl = bellD(s0, cf, 19, 26, 50);
      sleeveEdge.setAttribute('d', bl.full); sleeve.setAttribute('d', bl.full); sleeveDots.setAttribute('d', bl.half);
      cuff.setAttribute('cx', f1(bl.o[0])); cuff.setAttribute('cy', f1(bl.o[1])); cuff.setAttribute('rx', f1(bl.r)); cuff.setAttribute('ry', 7);
      cuff.setAttribute('transform', `rotate(${f1(bl.ang)},${f1(bl.o[0])},${f1(bl.o[1])})`);
      const over = P.armOver > 0.5;
      if (over && armG.previousSibling !== torsoB) root.insertBefore(armG, torsoB.nextSibling);
      if (!over && armG.nextSibling !== torsoB) root.insertBefore(armG, torsoB);
      const po = over ? 0 : clamp(P.peek, 0, 1);
      peek.setAttribute('opacity', f1(po * 100) / 100);
      if (po > 0) {
        const pc = bellD([lerp(elb[0], wr[0], 0.5), lerp(elb[1], wr[1], 0.5)], [lerp(elb[0], wr[0], 0.82), lerp(elb[1], wr[1], 0.82)], 12, 15, 22);
        peekCuff.setAttribute('d', pc.full); peekHand.setAttribute('cx', f1(wr[0])); peekHand.setAttribute('cy', f1(wr[1]));
      }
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

      // scarf
      st.wind = lerp(st.wind, P.wind, clamp(dt * 2.5, 0, 1));
      const W = st.wind, b1 = F([248, 286]), b2 = F([252, 304]);
      const r1 = ribbon(b1, (156 + 11 * W) * D, 186 + 50 * W, 52, 7 + 10 * W, 0.4 + 0.9 * W, 0, 40 * (1 - W / 2.4), st.time);
      const r2 = ribbon(b2, (166 + 9 * W) * D, 160 + 44 * W, 46, 6 + 9 * W, 0.4 + 0.9 * W, 1.9, 46 * (1 - W / 2.4), st.time);
      [r1, r2].forEach((r, i) => { tails[i].main.setAttribute('d', r.main); tails[i].shade.setAttribute('d', r.half); tails[i].dots.setAttribute('d', r.half); });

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
        const sp = r1.spine.filter((_, i) => i % 3 === 0);
        boneLines.setAttribute('d', `M${pt(hips[0])} L${pt(legs[0][0])} L${pt(legs[0][1])} M${pt(hips[1])} L${pt(legs[1][0])} L${pt(legs[1][1])} M${pt(P.hip)} L${pt(neck)} L${pt(headC)} M${pt(sh)} L${pt(elb)} L${pt(wr)} M${pt(tip)} L${pt(lc)} M${sp.map(pt).join(' L')}`);
        const J = [hips[0], legs[0][0], legs[0][1], hips[1], legs[1][0], legs[1][1], P.hip, neck, headC, sh, elb, wr, tip, lc, b1, sp[sp.length - 1]];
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
  let last = 0, running = false, halted = false, raf = 0, timeScale = 1;
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(es => es.forEach(e => { e.target.__lrVisible = e.isIntersecting; }), { rootMargin: '120px' }) : null;
  function loop(t) {
    const dt = last ? (t - last) / 1000 : 0.016; last = t;
    live.forEach(r => { if (r.svg.__lrVisible !== false) r.tick(reduce ? 0 : dt, timeScale); });
    raf = requestAnimationFrame(loop);
  }
  function start() { if (!running && !halted) { running = true; last = 0; raf = requestAnimationFrame(loop); } }
  window.LanternRig = {
    create(svg, opts) {
      const r = create(svg, opts); live.add(r);
      if (io) { svg.__lrVisible = true; io.observe(svg); }
      start();
      return r;
    },
    setTimeScale(s) { timeScale = s; },
    // stop the clock entirely (nothing is drawn until it runs again), e.g. while the page is hidden or the
    // figure only needs to stand still; settle() poses each figure at rest in its current mode first
    run(on) {
      halted = !on;
      if (on) start(); else if (running) { running = false; cancelAnimationFrame(raf); }
    },
    settle() { live.forEach(r => { for (let i = 0; i < 80; i++) r.tick(0.05, 1); }); },
    colors: C
  };
})();
