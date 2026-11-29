/**
 * The Sprinter, drawn from the pieces cut out of his own drawing (assets/sprinter, baked by scripts/sprinter-assets.py)
 * and posed every frame by rig.ts on the UI thread. Same layers, pivots and order as boy.js, so he looks as he does in
 * the reader artifact: each SVG group is a zero-size view rotated about the joint it hangs from, in rig units, and the
 * whole of him is scaled down to `height` points.
 *
 * The frame loop only runs while `active` (on screen, app in the foreground) and motion isn't reduced; otherwise he's
 * posed once, still, in the pose for `mode`.
 */
import { memo, useEffect, type ReactNode } from "react";
import { Image, StyleSheet, View, type ImageSourcePropType } from "react-native";
import Animated, { useAnimatedStyle, useFrameCallback, useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnUI } from "react-native-worklets";
import { AN, B, BK, EL, HEL_ANCHOR, HIP, HJ, KN, NECK, SH, SHORTS_PIVOT, STRAP_PIVOT, newRig, setMode, solve, step, type Mode, type Pt, type RigOut, type RigState } from "./rig";

const P = {
  torsoD: require("../../assets/sprinter/torsoD.png"), shortsN: require("../../assets/sprinter/shortsN.png"), scarf: require("../../assets/sprinter/scarf.png"),
  upperArm: require("../../assets/sprinter/upperArm.png"), foreArm: require("../../assets/sprinter/foreArm.png"),
  thigh: require("../../assets/sprinter/thigh.png"), shin: require("../../assets/sprinter/shin.png"), boot: require("../../assets/sprinter/boot.png"),
  upperArmFar: require("../../assets/sprinter/upperArm-far.png"), foreArmFar: require("../../assets/sprinter/foreArm-far.png"),
  thighFar: require("../../assets/sprinter/thigh-far.png"), shinFar: require("../../assets/sprinter/shin-far.png"), bootFar: require("../../assets/sprinter/boot-far.png"),
  helmet: require("../../assets/sprinter/helmet.png"), helmetStrap: require("../../assets/sprinter/helmetStrap.png"),
  canteen: require("../../assets/sprinter/canteen.png"), binoculars: require("../../assets/sprinter/binoculars.png"), compass: require("../../assets/sprinter/compass.png"),
  dust1: require("../../assets/sprinter/dust1.png"), dust2: require("../../assets/sprinter/dust2.png"), dust3: require("../../assets/sprinter/dust3.png"),
  bikeFrame: require("../../assets/sprinter/bikeFrame.png"), crank: require("../../assets/sprinter/crank.png"), crankFar: require("../../assets/sprinter/crank-far.png"),
  pedal: require("../../assets/sprinter/pedal.png"), pedalFar: require("../../assets/sprinter/pedal-far.png"), wheel: require("../../assets/sprinter/wheel.png"),
  eyeGlow: require("../../assets/sprinter/eyeGlow.png"), streakGlow: require("../../assets/sprinter/streakGlow.png"), streakCore: require("../../assets/sprinter/streakCore.png"),
};
const HEADS: ImageSourcePropType[] = [
  require("../../assets/sprinter/head.png"), require("../../assets/sprinter/head-pin.png"), require("../../assets/sprinter/head-yell.png"),
  require("../../assets/sprinter/head-blink.png"), require("../../assets/sprinter/head-happy.png"), require("../../assets/sprinter/head-sulk.png"),
];

/** The reader artifact's frame: viewBox -260 -160 1760 2170, drawn 73.1 pt tall; he stands 60 pt from helmet to soles. */
export const VIEW = { x: -260, y: -160, w: 1760, h: 2170 };
export const SPRINTER_H = 73.1, SPRINTER_W = (SPRINTER_H * VIEW.w) / VIEW.h;

type Out = SharedValue<RigOut>;
type Box = readonly [number, number, number, number];
const BIKE_T = [{ translateX: BK.at[0] }, { translateY: BK.at[1] }, { scale: BK.k }, { translateX: -BK.seat[0] }, { translateY: -BK.seat[1] }];

const Piece = ({ src, box, style }: { src: ImageSourcePropType; box: Box; style?: object }) => (
  <Image source={src} resizeMode="stretch" fadeDuration={0} style={[{ position: "absolute", left: box[0], top: box[1], width: box[2], height: box[3] }, style]} />
);
const G = ({ style, children }: { style?: object; children?: ReactNode }) => <Animated.View pointerEvents="none" style={[st.g, style]}>{children}</Animated.View>;

function rotAbout(deg: number, c: Pt) {
  "worklet";
  return { transform: [{ translateX: c[0] }, { translateY: c[1] }, { rotate: `${deg}deg` }, { translateX: -c[0] }, { translateY: -c[1] }] };
}
type Key = "nT" | "nK" | "nF" | "fT" | "fK" | "fF" | "nS" | "nE" | "fS" | "fE" | "head" | "lean" | "shorts" | "crankN" | "crankF" | "wheel";
/** A group rotated about `c` by the pose's `k`. */
function Joint({ out, k, c, children }: { out: Out; k: Key; c: Pt; children?: ReactNode }) {
  const style = useAnimatedStyle(() => rotAbout(out.value[k], c));
  return <G style={style}>{children}</G>;
}
/** A stroke from (x1,y1) to (x2,y2), `w` units wide (the SVG paths: speed lines, laces, straps). */
function Seg({ out, get, w, color }: { out: Out; get: (o: RigOut) => readonly [number, number, number, number, number]; w: number; color: string }) {
  const style = useAnimatedStyle(() => {
    const [x1, y1, x2, y2, o] = get(out.value);
    const len = Math.hypot(x2 - x1, y2 - y1);
    return { opacity: o, transform: [{ translateX: x1 }, { translateY: y1 }, { rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }, { scaleX: Math.max(0.001, len / 100) }] };
  });
  return <G style={style}><View style={{ position: "absolute", left: 0, top: -w / 2, width: 100, height: w, backgroundColor: color, borderRadius: w / 2 }} /></G>;
}
/** A quadratic curve as two strokes through its midpoint (close enough at 0.034 pt per unit). */
const quad = (p0: Pt, c: Pt, p1: Pt): [Pt, Pt, Pt] => {
  "worklet";
  return [p0, [0.25 * p0[0] + 0.5 * c[0] + 0.25 * p1[0], 0.25 * p0[1] + 0.5 * c[1] + 0.25 * p1[1]], p1];
};

function Leg({ out, near }: { out: Out; near: boolean }) {
  const [T, K, F] = (near ? ["nT", "nK", "nF"] : ["fT", "fK", "fF"]) as Key[];
  return (
    <Joint out={out} k={T} c={HJ}>
      <Joint out={out} k={K} c={KN}>
        <Piece src={near ? P.shin : P.shinFar} box={B.shin} />
        <Joint out={out} k={F} c={AN}>
          <Piece src={near ? P.boot : P.bootFar} box={B.boot} />
          {near && <Lace out={out} />}
        </Joint>
      </Joint>
      <Piece src={near ? P.thigh : P.thighFar} box={B.thigh} />
    </Joint>
  );
}
function Arm({ out, near }: { out: Out; near: boolean }) {
  return (
    <Joint out={out} k={near ? "nS" : "fS"} c={SH}>
      <Joint out={out} k={near ? "nE" : "fE"} c={EL}>
        <Piece src={near ? P.foreArm : P.foreArmFar} box={B.foreArm} />
      </Joint>
      <Piece src={near ? P.upperArm : P.upperArmFar} box={B.upperArm} />
    </Joint>
  );
}
/** The untied lace: two strands from the eyelet, ink under gold. */
function Lace({ out }: { out: Out }) {
  const k0: Pt = [648, 1748], k1: Pt = [656, 1752];
  const strand = (n: 0 | 1, half: 0 | 1) => (o: RigOut) => {
    "worklet";
    const L = o.lace, q = n === 0 ? quad(k0, [L[0], L[1]], [L[2], L[3]]) : quad(k1, [L[4], L[5]], [L[6], L[7]]);
    return [q[half][0], q[half][1], q[half + 1][0], q[half + 1][1], 1] as const;
  };
  return (
    <>
      {([0, 1] as const).flatMap((n) => ([0, 1] as const).map((h) => <Seg key={`i${n}${h}`} out={out} get={strand(n, h)} w={15} color="#3b2716" />))}
      {([0, 1] as const).flatMap((n) => ([0, 1] as const).map((h) => <Seg key={`g${n}${h}`} out={out} get={strand(n, h)} w={8} color="#d9a33f" />))}
    </>
  );
}
/** A prop on a pendulum: hangs from `anchor` (in its sheet) at `at` on him, drawn at scale `s`. */
function Prop({ out, k, src, box, anchor, at, s }: { out: Out; k: "canteen" | "compass" | "bino"; src: ImageSourcePropType; box: Box; anchor: Pt; at: Pt; s: number }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: at[0] }, { translateY: at[1] }, { rotate: `${out.value[k]}deg` }, { scale: s }] }));
  return <G style={style}><Piece src={src} box={[box[0] - anchor[0], box[1] - anchor[1], box[2], box[3]]} /></G>;
}
function Face({ out, i }: { out: Out; i: number }) {
  const style = useAnimatedStyle(() => ({ opacity: out.value.face === i ? 1 : 0 }));
  return <Animated.Image source={HEADS[i]} resizeMode="stretch" fadeDuration={0} style={[{ position: "absolute", left: B.head[0], top: B.head[1], width: B.head[2], height: B.head[3] }, style]} />;
}
/** The light streaks from his manic pupils (boy.js paths, as baked tapers anchored at the eye). */
function Streak({ out, i, core }: { out: Out; i: number; core: boolean }) {
  const SH_ = [[-12, 34, 0.9], [14, 24, 0.75], [-34, 18, 0.55]] as const;
  const style = useAnimatedStyle(() => {
    const o = out.value, len = o.streak;
    if (core) {
      const y = o.ey + (i ? 12 : -10), L = len * (0.95 - i * 0.2);
      return { transform: [{ translateX: o.ex - 14 }, { translateY: y }, { scaleX: Math.max(0.001, (L - 14) / 100) }] };
    }
    const [dy, , ] = SH_[i], L = len * (1 - i * 0.18), y = o.ey + dy;
    return { transform: [{ translateX: o.ex + 6 }, { translateY: y }, { rotate: `${-Math.atan2(dy * 0.6, L + 6)}rad` }, { scaleX: Math.max(0.001, (L + 6) / 100) }] };
  });
  const h = core ? (64 * 12) / 34 : (64 * SH_[i][1]) / 34;
  return (
    <G style={style}>
      <Image source={core ? P.streakCore : P.streakGlow} resizeMode="stretch" fadeDuration={0}
        style={{ position: "absolute", left: -100, top: -h / 2, width: 100, height: h, opacity: core ? 1 : SH_[i][2] }} />
    </G>
  );
}
function Glow({ out }: { out: Out }) {
  const on = useAnimatedStyle(() => ({ opacity: out.value.manic }));
  const eye = useAnimatedStyle(() => ({ transform: [{ translateX: out.value.ex }, { translateY: out.value.ey }, { scale: out.value.glowR / 48 }] }));
  return (
    <G style={on}>
      {[0, 1, 2].map((i) => <Streak key={`s${i}`} out={out} i={i} core={false} />)}
      {[0, 1].map((i) => <Streak key={`c${i}`} out={out} i={i} core />)}
      <G style={eye}><Image source={P.eyeGlow} fadeDuration={0} style={{ position: "absolute", left: -48, top: -48, width: 96, height: 96 }} /></G>
    </G>
  );
}
/** The near shorts leg swings with his thigh, clipped to the seat as in boy.js (its clip path as three rectangles). */
function Shorts({ out }: { out: Out }) {
  const R = [[478, -600, 905, 3000], [905, 1300, 3000, 3000], [-1200, 1345, 478, 3000]] as const;
  return (
    <>
      {R.map(([x0, y0, x1, y1], i) => (
        <View key={i} pointerEvents="none" style={{ position: "absolute", left: x0, top: y0, width: x1 - x0, height: y1 - y0, overflow: "hidden" }}>
          <View style={[st.g, { transform: [{ translateX: -x0 }, { translateY: -y0 }] }]}>
            <Joint out={out} k="shorts" c={SHORTS_PIVOT}><Piece src={P.shortsN} box={B.shortsN} /></Joint>
          </View>
        </View>
      ))}
    </>
  );
}
function Helmet({ out, back }: { out: Out; back: boolean }) {
  const style = useAnimatedStyle(() => {
    const o = out.value;
    return { opacity: back ? o.helBack : 1 - o.helBack,
      transform: [{ translateX: o.hx }, { translateY: o.hy }, { rotate: `${o.hr}deg` }, { scale: 0.72 }, { translateX: -HEL_ANCHOR[0] }, { translateY: -HEL_ANCHOR[1] }] };
  });
  const strap = useAnimatedStyle(() => rotAbout(out.value.strap, STRAP_PIVOT));
  return (
    <G style={style}>
      <Piece src={P.helmet} box={B.helmet} />
      <G style={strap}><Piece src={P.helmetStrap} box={B.helmetStrap} /></G>
    </G>
  );
}
function Puff({ out, i }: { out: Out; i: number }) {
  const b = B[(["dust1", "dust2", "dust3"] as const)[i % 3]];
  const style = useAnimatedStyle(() => {
    const p = out.value.puffs, j = i * 5;
    return { opacity: p[j + 4], transform: [{ translateX: p[j] }, { translateY: p[j + 1] }, { rotate: `${p[j + 2]}deg` }, { scale: Math.max(0.001, p[j + 3]) }] };
  });
  return <G style={style}><Image source={[P.dust1, P.dust2, P.dust3][i % 3]} fadeDuration={0} resizeMode="stretch" style={{ position: "absolute", left: -b[2] / 2, top: -b[3] / 2, width: b[2], height: b[3] }} /></G>;
}
function Pedal({ out, near }: { out: Out; near: boolean }) {
  const style = useAnimatedStyle(() => { const p = near ? out.value.pedalN : out.value.pedalF; return { transform: [{ translateX: p[0] }, { translateY: p[1] }] }; });
  return <G style={style}><Piece src={near ? P.pedal : P.pedalFar} box={B.pedal} /></G>;
}

const LINE_Y = [520, 760, 1000, 1240, 1480, 1700];
function Figure({ out }: { out: Out }) {
  const root = useAnimatedStyle(() => ({ transform: [{ translateX: out.value.rootX }, { translateY: out.value.rootY }] }));
  const bike = useAnimatedStyle(() => ({ opacity: out.value.onBike }));
  const body = useAnimatedStyle(() => rotAbout(out.value.lean, HIP));
  const body2 = useAnimatedStyle(() => rotAbout(out.value.lean, HIP));
  return (
    <G style={root}>
      {/* fx: speed lines and dust */}
      {LINE_Y.map((_, i) => (
        <Seg key={`l${i}`} out={out} w={5} color="#6d5643" get={(o) => {
          "worklet";
          const y = LINE_Y[i] + (o.onBike ? 40 : 0), x = o.lineX[i];
          return [x, y, x - (220 + (i % 3) * 40), y + (i % 2 ? 6 : -6), o.lineO[i]] as const;
        }} />
      ))}
      {Array.from({ length: 10 }, (_, i) => <Puff key={`p${i}`} out={out} i={i} />)}
      {/* the helmet flying behind on its strap, with its own speed lines */}
      {[0, 1, 2, 3].map((i) => (
        <Seg key={`h${i}`} out={out} w={5} color="#6d5643" get={(o) => {
          "worklet";
          const yy = o.flyY - 40 + i * 46, xx = o.flyX - 300 - i * 30;
          return [xx, yy, xx - (240 - i * 30), yy - 6 + i * 8, o.helSpeed[i]] as const;
        }} />
      ))}
      <Helmet out={out} back />
      {/* bike: wheels and the far crank behind him */}
      <G style={bike}>
        <View style={[st.g, { transform: BIKE_T }]}>
          <Joint out={out} k="wheel" c={BK.rear}><Piece src={P.wheel} box={[BK.rear[0] - 370, BK.rear[1] - 370, 740, 740]} /></Joint>
          <Joint out={out} k="wheel" c={BK.front}><Piece src={P.wheel} box={[BK.front[0] - 370, BK.front[1] - 370, 740, 740]} /></Joint>
        </View>
        <View style={[st.g, { transform: BIKE_T }]}>
          <Joint out={out} k="crankF" c={BK.crank}><Piece src={P.crankFar} box={B.crank} /></Joint>
          <Pedal out={out} near={false} />
        </View>
      </G>
      {/* far limbs */}
      <G style={body}>
        <View style={[st.g, { transform: [{ translateX: -26 }, { translateY: 6 }] }]}><Arm out={out} near={false} /></View>
        <View style={[st.g, { transform: [{ translateX: -30 }, { translateY: -4 }] }]}><Leg out={out} near={false} /></View>
      </G>
      {/* bike frame and near crank between his far and near halves */}
      <G style={bike}>
        <View style={[st.g, { transform: BIKE_T }]}>
          <Piece src={P.bikeFrame} box={B.bikeFrame} />
          <Joint out={out} k="crankN" c={BK.crank}><Piece src={P.crank} box={B.crank} /></Joint>
          <Pedal out={out} near />
        </View>
      </G>
      {/* near half */}
      <G style={body2}>
        <Joint out={out} k="head" c={NECK}>
          {HEADS.map((_, i) => <Face key={i} out={out} i={i} />)}
          <Glow out={out} />
        </Joint>
        <Piece src={P.torsoD} box={B.torsoD} />
        <Leg out={out} near />
        <Shorts out={out} />
        <Prop out={out} k="canteen" src={P.canteen} box={B.canteen} anchor={[330, 345]} at={[492, 1070]} s={0.5} />
        <Prop out={out} k="compass" src={P.compass} box={B.compass} anchor={[1470, 380]} at={[700, 1090]} s={0.27} />
        <Seg out={out} w={11} color="#6b4428" get={(o) => { "worklet"; const q = quad([770, 700], [(820 + o.strapX) / 2 + 20, (700 + o.strapY) / 2], [o.strapX, o.strapY]); return [q[0][0], q[0][1], q[1][0], q[1][1], 1] as const; }} />
        <Seg out={out} w={11} color="#6b4428" get={(o) => { "worklet"; const q = quad([770, 700], [(820 + o.strapX) / 2 + 20, (700 + o.strapY) / 2], [o.strapX, o.strapY]); return [q[1][0], q[1][1], q[2][0], q[2][1], 1] as const; }} />
        <Prop out={out} k="bino" src={P.binoculars} box={B.binoculars} anchor={[900, 420]} at={[842, 905]} s={0.42} />
        <Arm out={out} near />
        <Piece src={P.scarf} box={B.scarf} />
      </G>
      <Helmet out={out} back={false} />
    </G>
  );
}
const MemoFigure = memo(Figure);

export type SprinterProps = { mode: Mode; active: boolean; still?: boolean; height?: number };

/** The rig itself, `height` points tall (73.1 by default: the artifact's size). No touch handling: the reader wraps it. */
export function SprinterRig({ mode, active, still = false, height = SPRINTER_H }: SprinterProps) {
  const sc = height / VIEW.h;
  const want = useSharedValue<Mode>(mode);
  const rig = useSharedValue<RigState>(newRig(mode, mode === "sprint" ? 0.15 : 0.1));
  const out = useSharedValue<RigOut>(solve(newRig(mode, 0.15), 0, true));
  const running = active && !still;
  const frame = useFrameCallback((f) => {
    "worklet";
    const dt = Math.min(0.05, (f.timeSincePreviousFrame ?? 16) / 1000);
    rig.modify((s) => {
      "worklet";
      setMode(s, want.value);
      step(s, dt);
      out.value = solve(s, dt);
      return s;
    }, false);
  }, false);
  useEffect(() => {
    want.set(mode);
    if (running) return;
    // not animating: pose him once, at rest in this mode (a paused rig in boy.js is posed the same way)
    scheduleOnUI(() => {
      "worklet";
      rig.modify((s) => { "worklet"; setMode(s, want.value); out.value = solve(s, 0, true); return s; }, false);
    });
  }, [mode, running, want, rig, out]);
  useEffect(() => { frame.setActive(running); return () => frame.setActive(false); }, [running, frame]);
  return (
    <View pointerEvents="none" style={{ width: (height * VIEW.w) / VIEW.h, height }}>
      <View style={[st.g, { left: -VIEW.x * sc, top: -VIEW.y * sc, transform: [{ scale: sc }] }]}>
        <MemoFigure out={out} />
      </View>
    </View>
  );
}

const st = StyleSheet.create({ g: { position: "absolute", left: 0, top: 0, width: 0, height: 0 } });
