import { MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Image, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cycleRate, replay, togglePause, useNarrator } from "../lib/narrator";
import { lineEndSpaces, sameBreaks, unmarkBreaks } from "../lib/linebreaks";
import { transcriptRuns } from "../lib/transcript";
import { C, F } from "../theme";

const DOTS = require("../../assets/dots.png");
const SUN = C.highlight; // the sun is the highlight colour
const PILL = "#FFE867";
const FADED = "rgba(28,27,25,0.4)";
// rays every 12°, long and short alternating (long at ±12°, ±36°, ±60°)
const RAYS = [-60, -48, -36, -24, -12, 0, 12, 24, 36, 48, 60].map((a, i) => ({ a, len: i % 2 === 0 ? 26 : 14 }));

type Mode = "hidden" | "sun" | "bar";

/**
 * The player. While a story plays, a sun rises from the bottom edge with the place and what's being said;
 * collapsed, it's a bar with just the controls. The sun rises with a crouch, a leap past its mark, and a settle.
 */
export function SunPlayer({ names, expanded, setExpanded }: { names: string[]; expanded: boolean; setExpanded: (v: boolean) => void }) {
  const n = useNarrator();
  const insets = useSafeAreaInsets();
  const { width: W } = useWindowDimensions();
  const k = W / 390;
  const D = 600 * k; // the sun's diameter
  const V = 324 + Math.max(-20, insets.bottom - 34); // how much of it shows when it's up
  const barH = 88 + insets.bottom;
  // The title sits near the curved top: constrain it to that chord, not just the screen width.
  const titleWidth = Math.min(W - 72, 2 * Math.sqrt(Math.max(0, (D / 2) ** 2 - (D / 2 - 36) ** 2)) - 28);

  const story = n.now ?? n.last; // a finished story stays up so it can be replayed
  const mode: Mode = !story ? "hidden" : expanded ? "sun" : "bar";
  // keep the last story on screen while the sun sets
  const [item, setItem] = useState(story);
  if (story && story !== item) setItem(story);
  const [gone, setGone] = useState(true); // the exit animation has finished
  if (mode !== "hidden" && gone) setGone(false);

  const [sunY] = useState(() => new Animated.Value(V + 30));
  const [squash] = useState(() => new Animated.Value(0));
  const [rays] = useState(() => new Animated.Value(0.8));
  const [textO] = useState(() => new Animated.Value(0));
  const [barY] = useState(() => new Animated.Value(barH + 10));
  const [breaks, setBreaks] = useState<number[]>([]); // spaces the transcript wraps on, kept out of the highlight
  const prev = useRef<Mode>("hidden");

  useEffect(() => {
    const from = prev.current;
    prev.current = mode;
    if (from === mode) return;
    const native = { useNativeDriver: true };

    const rise = () => {
      sunY.setValue(V + 20); squash.setValue(0); rays.setValue(0.8); textO.setValue(0);
      Animated.sequence([
        Animated.timing(sunY, { toValue: V - 34, duration: 160, easing: Easing.out(Easing.quad), ...native }), // peeks
        Animated.parallel([ // crouches
          Animated.timing(sunY, { toValue: V - 22, duration: 110, easing: Easing.in(Easing.quad), ...native }),
          Animated.timing(squash, { toValue: 1, duration: 110, ...native }),
        ]),
        Animated.parallel([ // leaps past its mark and settles
          Animated.spring(sunY, { toValue: 0, stiffness: 170, damping: 18, mass: 1, ...native }),
          Animated.timing(squash, { toValue: 0, duration: 260, easing: Easing.out(Easing.back(2)), ...native }),
          Animated.spring(rays, { toValue: 1, stiffness: 200, damping: 9, ...native }),
          Animated.sequence([Animated.delay(260), Animated.timing(textO, { toValue: 1, duration: 220, ...native })]),
        ]),
      ]).start();
      setTimeout(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light), 300);
    };
    const set = (done?: () => void) => Animated.parallel([
      Animated.timing(textO, { toValue: 0, duration: 100, ...native }),
      Animated.timing(sunY, { toValue: V + 30, duration: 240, easing: Easing.in(Easing.cubic), ...native }),
      Animated.timing(rays, { toValue: 0.8, duration: 240, ...native }),
    ]).start(() => done?.());
    const showBar = () => {
      barY.setValue(barH + 10);
      Animated.spring(barY, { toValue: 0, stiffness: 220, damping: 24, ...native }).start();
    };
    const hideBar = (done?: () => void) =>
      Animated.timing(barY, { toValue: barH + 10, duration: 180, easing: Easing.in(Easing.quad), ...native }).start(() => done?.());

    if (mode === "sun") {
      if (from === "bar") hideBar(rise); else rise();
    } else if (mode === "bar") {
      if (from === "sun") set(showBar); else showBar();
    } else {
      const done = () => { setGone(true); setExpanded(true); }; // the next story rises as a sun again
      if (from === "sun") set(done); else hideBar(done);
    }
    // only a change of mode starts an animation; the values and sizes are read as they are then
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // drag the sun down to tuck it into the bar
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 8 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderRelease: (_, g) => { if (g.dy > 40) setExpanded(false); },
  }), [setExpanded]);

  if ((mode === "hidden" && gone) || !item) return null;
  const line = n.line ?? { text: item.body, at: 0 };
  const runs = transcriptRuns(line.text, line.at, names);
  const shown = runs.map((r) => r.t).join("");
  const starts = runs.map((_, i) => runs.slice(0, i).reduce((n, r) => n + r.t.length, 0));

  return (
    <>
      <Animated.View {...pan.panHandlers} style={[st.sunGroup, { height: V, transform: [{ translateY: sunY }] }]}>
        {/* the page fades into the sky around the sun, so the rays never cross text */}
        <LinearGradient pointerEvents="none" colors={[C.bg + "00", C.bg, C.bg]} locations={[0, 0.6, 1]} style={{ position: "absolute", left: 0, right: 0, top: -130, height: 220 }} />
        <Animated.View pointerEvents="none" style={{ position: "absolute", left: (W - D) / 2, top: 0, width: D, height: D, transform: [{ scale: rays }] }}>
          {RAYS.map(({ a, len }) => (
            <View key={a} style={[st.ray, { left: D / 2 - 1, top: D / 2 - len / 2, height: len, transform: [{ rotate: `${a}deg` }, { translateY: -(D / 2 + 14 + len / 2) }] }]} />
          ))}
        </Animated.View>
        <Animated.View style={[st.disc, {
          left: (W - D) / 2, width: D, height: D, borderRadius: D / 2,
          transform: [
            { scaleX: squash.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] }) },
            { scaleY: squash.interpolate({ inputRange: [0, 1], outputRange: [1, 0.95] }) },
          ],
        }]}>
          <Image source={DOTS} resizeMode="repeat" style={{ position: "absolute", left: 0, top: 0, width: D, height: D }} />
          <View style={{ position: "absolute", left: -54 * k, top: -4 * k, width: D, height: D, borderRadius: D / 2, backgroundColor: SUN }} />
        </Animated.View>
        <Animated.View pointerEvents="box-none" style={[st.now, { opacity: textO }]}>
          <Text style={[st.place, { width: titleWidth }]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.45}>{item.title}</Text>
          <Text style={st.transcript} numberOfLines={3}
            onTextLayout={(e) => { const b = lineEndSpaces(shown, e.nativeEvent.lines.map((l) => l.text)); if (!sameBreaks(b, breaks)) setBreaks(b); }}>
            {runs.map((r, i) => {
              const from = starts[i];
              const faded = !r.spoken && { color: FADED };
              if (!r.name) return <Text key={i} style={faded}>{r.t}</Text>;
              return unmarkBreaks(r.t, from, breaks).map((p, j) =>
                <Text key={`${i}.${j}`} style={[faded, p.hl && { backgroundColor: PILL }]}>{p.t}</Text>);
            })}
          </Text>
        </Animated.View>
        <Animated.View style={[st.controlsAt, { bottom: insets.bottom + 38, opacity: textO }]}>
          <Controls paused={n.paused || !n.now} rate={n.rate} />
        </Animated.View>
      </Animated.View>

      <Animated.View style={[st.bar, { height: barH, transform: [{ translateY: barY }] }]}>
        <Pressable accessibilityLabel="Show what's playing" onPress={() => setExpanded(true)} style={StyleSheet.absoluteFill}>
          <Image source={DOTS} resizeMode="repeat" style={{ position: "absolute", left: 0, top: 0, width: W, height: barH }} />
          <View style={{ position: "absolute", left: -704 * k, top: -14 * k, width: 1608 * k, height: 1608 * k, borderRadius: 804 * k, backgroundColor: SUN }} />
        </Pressable>
        <View pointerEvents="none" style={st.barEdge} />
        <View pointerEvents="box-none" style={st.barRow}>
          <Controls paused={n.paused || !n.now} rate={n.rate} />
        </View>
      </Animated.View>
    </>
  );
}

function Controls({ paused, rate }: { paused: boolean; rate: number }) {
  const tap = (fn: () => void) => () => { Haptics.selectionAsync(); fn(); };
  const press = ({ pressed }: { pressed: boolean }) => pressed && { transform: [{ scale: 0.94 }] };
  return (
    <View style={st.controls}>
      <Pressable accessibilityLabel="Replay" onPress={tap(replay)} hitSlop={8} style={(s) => [st.side, press(s)]}>
        <MaterialCommunityIcons name="replay" size={27} color={C.ink} />
      </Pressable>
      <Pressable accessibilityLabel={paused ? "Resume" : "Pause"} onPress={tap(() => void togglePause())} style={(s) => [st.pill, press(s)]}>
        <MaterialCommunityIcons name={paused ? "play" : "pause"} size={24} color={C.ink} />
      </Pressable>
      <Pressable accessibilityLabel={`Speed ${rate}×`} onPress={tap(cycleRate)} hitSlop={8} style={(s) => [st.side, press(s)]}>
        <Text style={st.rate} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{rate}×</Text>
      </Pressable>
    </View>
  );
}

const st = StyleSheet.create({
  sunGroup: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 20 },
  ray: { position: "absolute", width: 2, borderRadius: 1, backgroundColor: C.ink },
  disc: { position: "absolute", top: 0, overflow: "hidden", borderWidth: 1.5, borderColor: C.ink, backgroundColor: SUN, transformOrigin: "50% 15%" },
  now: { position: "absolute", top: 36, left: 36, right: 36, alignItems: "center", gap: 8 },
  place: { width: "100%", flexShrink: 1, overflow: "hidden", fontFamily: F.semibold, fontSize: 22, lineHeight: 28, color: C.ink, textAlign: "center" },
  transcript: { fontFamily: F.regular, fontSize: 18, lineHeight: 26, color: C.ink, textAlign: "center" },
  controlsAt: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 20, overflow: "hidden", backgroundColor: SUN },
  barEdge: { position: "absolute", left: 0, right: 0, top: 0, height: 1.5, backgroundColor: C.ink }, // drawn over the shading, so the edge is whole
  barRow: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  controls: { flexDirection: "row", alignItems: "center", gap: 30 },
  side: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  pill: { width: 124, height: 56, borderRadius: 28, borderWidth: 1.5, borderColor: C.ink, backgroundColor: PILL, alignItems: "center", justifyContent: "center" },
  rate: { fontFamily: F.semibold, fontSize: 17, lineHeight: 22, color: C.ink }, // small enough that "1.25×" fits on one line
});
