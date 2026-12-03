/**
 * The reader's ground line: the story's progress as a line he runs along, the time left and how fast you're going.
 * Lantern is the only control. A quick tap plays or pauses (or, at the end, plays the story again); paused she sits
 * down holding her feet. Pressing and holding lifts her, kicking, and the audio waits; dragging her moves through the
 * story and she turns round sad when dragged back; letting go plays from there. A cancelled touch puts everything back
 * as it was.
 */
import { MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { GestureDetector, GestureStateManager, useManualGesture } from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSequence, withTiming, cancelAnimation } from "react-native-reanimated";
import { replayStory, scrubBegin, scrubCancel, scrubCommit, seekTo, togglePause } from "../lib/narrator";
import { locate, minutesLeft, progressOf, remainingS, stepSentence, type Pos, type Timeline } from "../lib/timeline";
import { speedLabel } from "../lib/movement";
import { LANTERN_H, LANTERN_W, LanternFigure, type Mode } from "../lantern/Lantern";
import { useStyles, useTheme, type Theme } from "../theme";

export const LINE_INSET = 38; // her bike and her streaming scarf reach ~30 pt either side of her centre
const TAP_MS = 450;
const SAD_MS = 900; // how long Lantern looks back sad after a VoiceOver step-back
const DRAG_PX = 10;
const lift = Easing.bezier(0.34, 1.56, 0.64, 1);
const glide = Easing.bezier(0.32, 0.72, 0, 1);

type Props = {
  tl: Timeline; pos: Pos; finished: boolean; playing: boolean; waiting: string | null; onRetry?: () => void;
  riding: boolean; speedMps: number | null; rate: number; active: boolean; reduce: boolean;
  width: number; base: number; onPreview: (p: Pos | null) => void;
};

export function GroundLine({ tl, pos, finished, playing, waiting, onRetry, riding, speedMps, rate, active, reduce, width, base, onPreview }: Props) {
  const tw = Math.max(1, width - LINE_INSET * 2);
  const target = finished ? 1 : progressOf(tl, pos);
  const prog = useSharedValue(target);
  const [held, setHeld] = useState(false);
  const [back, setBack] = useState(false);
  const [sad, setSad] = useState(false);
  const [dragSeq, setDragSeq] = useState(0);
  const dragging = useRef(false);

  // While the voice plays she walks at its pace, steadily, to the end of the sentence it's saying: each word report
  // only re-aims her (same place, same pace) instead of starting a little dash of its own, so there are no lurches and
  // stops. Paused, a seek or another story: she glides to where the story is.
  useEffect(() => {
    void dragSeq;
    if (dragging.current) return;
    if (reduce || tl.total <= 0) { prog.set(target); return; }
    const off = Math.abs(target - prog.get()) * tl.total; // seconds of story between her and the voice
    const s = tl.parts[pos.part]?.sentences[pos.sentence];
    if (!playing || finished || !s || off > 4) {
      prog.set(withTiming(target, { duration: off > 4 ? 600 : 300, easing: glide }));
      return;
    }
    const end = Math.min(1, (s.start + s.dur) / tl.total);
    // she reaches the sentence's end when the voice does: the time left is the voice's, not her distance
    const secs = Math.max(0.15, ((end - target) * tl.total) / Math.max(0.1, rate));
    prog.set(end > prog.get() ? withTiming(end, { duration: secs * 1000, easing: Easing.linear }) : prog.get());
  }, [target, playing, finished, rate, tl, pos.part, pos.sentence, reduce, prog, dragSeq]);

  const mode: Mode = held ? (back ? "back" : "held") : sad ? "back" : !playing ? (riding ? "bikeStill" : "stand") : riding ? "bike" : "sprint";

  // lifted when pressed, a little squash when he lands
  const y = useSharedValue(0), sx = useSharedValue(1), sy = useSharedValue(1);
  const g = useRef({
    touchId: null as number | null, x0: 0, lastX: 0, p0: 0, moved: false, down: 0, holding: false,
    preview: null as Pos | null, timer: null as ReturnType<typeof setTimeout> | null,
  });
  const sadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tlRef = useRef(tl);
  useEffect(() => { tlRef.current = tl; }, [tl]);
  const state = useRef({ finished, tw, reduce, onPreview });
  useEffect(() => { state.current = { finished, tw, reduce, onPreview }; }, [finished, tw, reduce, onPreview]);

  useEffect(() => () => {
    const s = g.current;
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    if (sadTimer.current) { clearTimeout(sadTimer.current); sadTimer.current = null; }
    if (dragging.current || s.holding) {
      dragging.current = false;
      s.holding = false;
      scrubCancel();
    }
  }, []);

  const gestureConfig = useMemo(() => {
    const up = () => { cancelAnimation(y); y.set(state.current.reduce ? -18 : withTiming(-18, { duration: 320, easing: lift })); sx.set(1); sy.set(1); };
    const land = () => {
      if (state.current.reduce) { y.set(0); sx.set(1); sy.set(1); return; }
      y.set(withSequence(withTiming(0, { duration: 184, easing: Easing.bezier(0.55, 0, 1, 0.45) }), withTiming(0, { duration: 83 }),
        withTiming(-2, { duration: 92 }), withTiming(0, { duration: 101 })));
      sx.set(withSequence(withTiming(1, { duration: 184 }), withTiming(1.08, { duration: 83 }), withTiming(0.98, { duration: 92 }), withTiming(1, { duration: 101 })));
      sy.set(withSequence(withTiming(1, { duration: 184 }), withTiming(0.9, { duration: 83 }), withTiming(1.03, { duration: 92 }), withTiming(1, { duration: 101 })));
    };
    const reset = () => {
      const s = g.current;
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      s.touchId = null;
      const wasDragging = dragging.current;
      dragging.current = false;
      s.holding = false;
      setHeld(false); setBack(false);
      if (wasDragging) setDragSeq((n) => n + 1);
      land();
    };
    return {
      runOnJS: true,
      onTouchesDown: (e: { allTouches: { id: number; absoluteX: number }[]; handlerTag: number }) => {
        const t = e.allTouches[0], s = g.current;
        if (!t || e.allTouches.length > 1 || s.touchId !== null) return;
        GestureStateManager.activate(e.handlerTag);
        if (s.timer) clearTimeout(s.timer);
        Object.assign(s, { touchId: t.id, x0: t.absoluteX, lastX: t.absoluteX, p0: prog.get(), moved: false, down: Date.now(), holding: false, preview: null, timer: null });
        setHeld(true); setBack(false); up();
        void Haptics.selectionAsync();
        // held past a tap: the audio waits while he's up (nothing is paused)
        s.timer = setTimeout(() => { s.timer = null; s.holding = true; scrubBegin(); }, TAP_MS);
      },
      onTouchesMove: (e: { allTouches: { id: number; absoluteX: number }[] }) => {
        const s = g.current;
        if (s.touchId === null) return;
        const t = e.allTouches.find((x) => x.id === s.touchId);
        if (!t) return;
        const dx = t.absoluteX - s.x0;
        if (!s.moved && Math.abs(dx) < DRAG_PX) return;
        if (!s.moved) { s.moved = true; dragging.current = true; if (!s.holding) { s.holding = true; scrubBegin(); } if (s.timer) { clearTimeout(s.timer); s.timer = null; } }
        const step = t.absoluteX - s.lastX;
        if (Math.abs(step) > 2) { setBack(step < 0); s.lastX = t.absoluteX; }
        const f = Math.max(0, Math.min(1, s.p0 + dx / state.current.tw));
        prog.set(f);
        const prev = s.preview;
        const next = locate(tlRef.current, f);
        s.preview = next;
        if (!prev || prev.part !== next.part || prev.sentence !== next.sentence) state.current.onPreview(next);
      },
      onTouchesUp: (e: { changedTouches?: { id: number }[]; numberOfTouches?: number; handlerTag: number }) => {
        const s = g.current;
        if (s.touchId === null) return;
        if (e.changedTouches && !e.changedTouches.some((x) => x.id === s.touchId) && (e.numberOfTouches ?? 0) > 0) return;
        // a press that never moved is a tap however long it took: timed on a busy JS thread, a quick tap could come out
        // longer than TAP_MS, count as a hold, and the story carried on when she was put down
        const tap = !s.moved;
        const wasHolding = s.holding, preview = s.preview;
        reset();
        GestureStateManager.deactivate(e.handlerTag);
        if (tap) {
          if (wasHolding) scrubCancel(); // the hold began a moment before the finger lifted
          if (state.current.finished) replayStory(); else void togglePause();
        } else if (s.moved && preview) {
          scrubCommit(preview);
          state.current.onPreview(null);
        } else if (wasHolding) scrubCancel();
      },
      onTouchesCancel: (e: { handlerTag: number }) => {
        // a cancelled gesture undoes itself: no toggle, and a cancelled drag goes back to where the press began
        const s = g.current;
        const moved = s.moved, wasHolding = s.holding;
        reset();
        if (moved) { state.current.onPreview(null); prog.set(withTiming(s.p0, { duration: 240 })); }
        if (moved || wasHolding) scrubCancel();
        GestureStateManager.fail(e.handlerTag);
      },
      onFinalize: (e: { canceled: boolean }) => {
        if (!e.canceled) return;
        const s = g.current;
        if (!dragging.current && !s.holding && s.touchId === null) return;
        const moved = s.moved, wasHolding = s.holding;
        reset();
        if (moved) { state.current.onPreview(null); prog.set(withTiming(s.p0, { duration: 240 })); }
        if (moved || wasHolding) scrubCancel();
      },
    };
  }, [prog, sx, sy, y]);
  const gesture = useManualGesture(gestureConfig);

  const boy = useAnimatedStyle(() => ({ transform: [{ translateX: LINE_INSET + prog.value * tw - LANTERN_W / 2 }] }), [tw]);
  const lifted = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }, { scaleX: sx.value }, { scaleY: sy.value }] }), []);
  const shadow = useAnimatedStyle(() => {
    const u = Math.min(1, Math.max(0, -y.value / 18));
    return { opacity: 1 - 0.45 * u, transform: [{ scale: 1 - 0.45 * u }] };
  }, []);
  const fill = useAnimatedStyle(() => ({ transform: [{ scaleX: prog.value }] }), []);

  const { C } = useTheme();
  const st = useStyles(make);

  const left = remainingS(tl, pos, rate);
  const label = `Lantern, ${riding ? "on her bike" : "on foot"}. ${finished ? "Play the story again" : playing ? "Pause the story" : "Play the story"}; drag her to move through it.`;
  const a11y = (name: string) => {
    if (name === "activate") { if (finished) replayStory(); else void togglePause(); return; }
    const to = stepSentence(tl, pos, name === "increment" ? 1 : -1);
    if (name === "decrement") {
      setSad(true);
      if (sadTimer.current) clearTimeout(sadTimer.current);
      sadTimer.current = setTimeout(() => { sadTimer.current = null; setSad(false); }, SAD_MS);
    }
    seekTo(to);
  };
  const speed = speedLabel(speedMps);

  return (
    <View pointerEvents="box-none" style={[st.bar, { width }]}>
      <View pointerEvents="none" style={[st.track, { left: LINE_INSET, right: LINE_INSET, bottom: 62 + base }]}>
        <Animated.View style={[st.fill, fill]} />
      </View>
      <Animated.View style={[st.boyAt, { bottom: 61.2 + base }, boy]} pointerEvents="box-none">
        <GestureDetector gesture={gesture}>
          <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
            accessibilityValue={{ text: finished ? "Finished" : `${minutesLeft(left)} left` }}
            accessibilityActions={[{ name: "activate" }, { name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(e) => a11y(e.nativeEvent.actionName)}
            hitSlop={{ top: 10, left: 14, right: 14, bottom: 14 }} style={{ width: LANTERN_W, height: LANTERN_H }}>
            <Animated.View pointerEvents="none" style={[st.shadow, riding && st.shadowRide, !playing && !held && !sad && st.shadowSit, shadow]} />
            <Animated.View pointerEvents="none" style={[{ transformOrigin: "50% 100%" }, lifted]}>
              <LanternFigure mode={mode} active={active} still={reduce} />
            </Animated.View>
          </View>
        </GestureDetector>
      </Animated.View>
      <View pointerEvents="box-none" style={[st.meta, { bottom: 30 + base }]}>
        {waiting ? (
          <Text style={st.metaText} onPress={onRetry} accessibilityRole={onRetry ? "button" : "text"} numberOfLines={1}>{waiting}</Text>
        ) : (
          <Text style={st.metaText}>{finished ? <Text style={st.b}>Finished</Text> : <><Text style={st.b}>{minutesLeft(left)}</Text> left</>}</Text>
        )}
        <View style={st.speed} accessible accessibilityLabel={`${riding ? "Cycling" : "On foot"}${speed ? `, ${speed}` : ""}`}>
          <MaterialCommunityIcons name={riding ? "bike" : "walk"} size={16} color={C.gray} />
          <Text style={st.metaText}>{speed ?? (riding ? "Cycling" : "On foot")}</Text>
        </View>
      </View>
    </View>
  );
}

const make = ({ C, R }: Theme) => StyleSheet.create({
  bar: { position: "absolute", left: 0, bottom: 0, height: 200 },
  track: { position: "absolute", height: 2, borderRadius: 2, backgroundColor: C.line },
  fill: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, borderRadius: 2, backgroundColor: C.ink, transformOrigin: "0% 50%" },
  boyAt: { position: "absolute", left: 0, width: LANTERN_W, height: LANTERN_H },
  shadow: { position: "absolute", left: LANTERN_W / 2 - 11, bottom: -1, width: 22, height: 6, borderRadius: 3, backgroundColor: R.shadow },
  shadowRide: { width: 30, left: LANTERN_W / 2 - 8 },
  shadowSit: { width: 36, left: LANTERN_W / 2 - 22 },
  meta: { position: "absolute", left: 28, right: 28, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  metaText: { fontSize: 13, fontWeight: "500", color: C.gray, fontVariant: ["tabular-nums"] },
  b: { color: C.ink, fontWeight: "600" },
  speed: { flexDirection: "row", alignItems: "center", gap: 6 },
});
