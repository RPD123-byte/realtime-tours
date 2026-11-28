import { MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cycleRate, replay, storyParts, togglePause, useNarrator } from "../lib/narrator";
import { useVoiceStatus } from "../lib/voice";
import { lineEndSpaces, sameBreaks, unmarkBreaks } from "../lib/linebreaks";
import { transcriptRuns } from "../lib/transcript";
import { stripMarkers } from "../../shared/icons";
import { C, F } from "../theme";

const DOTS = require("../../assets/dots.png");
const SUN = C.highlight; // the sun is the highlight colour
const PILL = "#FFE867";
const FADED = "rgba(28,27,25,0.62)"; // not yet spoken: still easy to read
// short, thin rays standing on the box's flat top, long and short alternating
const RAY_GAP = 30;

type Mode = "hidden" | "sun" | "bar";

/**
 * The player. While a story plays, a sun (a box with a flat, rayed top) rises from the bottom edge with the place and
 * the whole part, which scrolls; the spoken words darken as it plays and the view follows them until you scroll it.
 * collapsed, it's a bar with just the controls. The sun rises with a crouch, a leap past its mark, and a settle.
 */
export function SunPlayer({ names, expanded, setExpanded }: { names: string[]; expanded: boolean; setExpanded: (v: boolean) => void }) {
  const n = useNarrator();
  const voice = useVoiceStatus();
  // waiting for the voice: a story held by your pause has no text yet either, but it's paused, with Play to start it
  const waiting = !!n.now && !n.line && !n.paused;
  const voiceMessage = !waiting ? null : voice.state === "failed"
    ? "Voice could not load. Tap Retry voice to try again."
    : voice.state === "downloading" ? `Downloading voice… ${Math.round(voice.progress * 100)}%`
    : "Preparing voice… Narration will start when ready.";
  const insets = useSafeAreaInsets();
  const { width: W } = useWindowDimensions();
  const k = W / 390;
  const V = 324 + Math.max(-20, insets.bottom - 34); // how much of it shows when it's up
  const barH = 88 + insets.bottom;
  // The title sits near the curved top: constrain it to that chord, not just the screen width.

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

  // the transcript follows the voice until you scroll it yourself; play, pause and replay follow again
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const follow = useRef(true);
  const lines = useRef<{ end: number; y: number }[]>([]);
  const lastY = useRef(-1);
  const partTop = useRef(0); // where the part being spoken starts in the scrolled text
  const [viewH, setViewH] = useState(0);
  useEffect(() => { follow.current = true; lastY.current = -1; }, [n.plays, n.paused]);

  // drag the sun down to tuck it into the bar
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 8 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderRelease: (_, g) => { if (g.dy > 40) setExpanded(false); },
  }), [setExpanded]);

  // Scroll after commit, when the spoken word moves; refs track layout and do not belong in render.
  useEffect(() => {
    const at = n.line?.at;
    if (at == null || !n.now || !follow.current || !viewH) return;
    const idx = lines.current.findIndex((l) => at < l.end);
    if (idx < 0) return;
    const y = partTop.current + lines.current[idx].y;
    if (y === lastY.current) return;
    lastY.current = y;
    scroll.current?.scrollTo({ y: Math.max(0, y - viewH / 3), animated: true });
  }, [n.line, n.now, viewH, breaks]);

  // The transcript as runs (spoken or not, place names marked), built once per word, not on every render.
  const transcript = useMemo(() => {
    if (!item) return null;
    // the whole part: what's been built for the voice, then the rest as written; when nothing plays, all of it, read
    const whole = stripMarkers(item.body);
    const line = n.line && n.now
      ? { text: n.line.rest ? n.line.text + (/\S$/.test(n.line.text) && /^\S/.test(n.line.rest) && !/^[,.;:!?]/.test(n.line.rest) ? " " : "") + n.line.rest : n.line.text, at: n.line.at }
      : { text: whole, at: waiting ? 0 : whole.length };
    const runs = transcriptRuns(line.text, line.at, names, true);
    let at = 0;
    const starts = runs.map((r) => { const from = at; at += r.t.length; return from; });
    return { runs, starts, shown: runs.map((r) => r.t).join("") };
  }, [item, n.line, n.now, waiting, names]);

  if ((mode === "hidden" && gone) || !item || !transcript) return null;
  // a block story shows every part written so far: those told above, those to come below
  const parts = item.story ? storyParts(item.tileId) : [];
  const partIdx = item.story ? Number(item.key.split(":").pop()) : -1;
  const before = partIdx > 0 ? parts.slice(0, partIdx) : [];
  const after = partIdx >= 0 ? parts.slice(partIdx + 1) : [];
  const { runs, starts, shown } = transcript;


  return (
    <>
      <Animated.View style={[st.sunGroup, { height: V, transform: [{ translateY: sunY }] }]}>
        {/* the page fades into the sky around the sun, so the rays never cross text */}
        <LinearGradient pointerEvents="none" colors={[C.bg + "00", C.bg, C.bg]} locations={[0, 0.6, 1]} style={{ position: "absolute", left: 0, right: 0, top: -130, height: 220 }} />
        <Animated.View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: -24, height: 18, transform: [{ scaleY: rays }], transformOrigin: "50% 100%" }}>
          {Array.from({ length: Math.floor((W - 24) / RAY_GAP) + 1 }, (_, i) => {
            const len = i % 2 === 0 ? 14 : 8;
            const x = (W - Math.floor((W - 24) / RAY_GAP) * RAY_GAP) / 2 + i * RAY_GAP;
            return <View key={i} style={[st.ray, { left: x - 0.5, bottom: 0, height: len }]} />;
          })}
        </Animated.View>
        <Animated.View style={[st.box, {
          height: V + 40,
          transform: [
            { scaleX: squash.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] }) },
            { scaleY: squash.interpolate({ inputRange: [0, 1], outputRange: [1, 0.95] }) },
          ],
        }]}>
          <Image source={DOTS} resizeMode="repeat" style={{ position: "absolute", left: 0, top: 0, width: W, height: V + 40 }} />
          <View style={{ position: "absolute", left: -704 * k, top: -14 * k, width: 1608 * k, height: 1608 * k, borderRadius: 804 * k, backgroundColor: SUN }} />
          <View pointerEvents="none" style={st.barEdge} />
        </Animated.View>
        <Animated.View pointerEvents="box-none" style={[st.now, { bottom: insets.bottom + 38 + 56 + 14, opacity: textO }]}>
          <View {...pan.panHandlers} style={st.handle}>
            <Text style={st.place} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.45}>{item.title}</Text>
          </View>
          <View style={st.scroll}>
          <ScrollView ref={scroll} style={st.scroll} contentContainerStyle={st.scrollIn} showsVerticalScrollIndicator={false}
            onLayout={(e) => setViewH(e.nativeEvent.layout.height)}
            onScrollBeginDrag={() => { follow.current = false; }}>
          {voiceMessage && <Text accessibilityLiveRegion="polite" style={[st.transcript, st.para]}>{voiceMessage}</Text>}
          {waiting && voice.state === "failed" && <Pressable accessibilityRole="button" onPress={replay}><Text style={[st.transcript, st.para, { textDecorationLine: "underline" }]}>Retry voice</Text></Pressable>}
          {before.map((p, i) => <Text key={`b${i}`} style={[st.transcript, st.para]}>{p}</Text>)}
          <Text style={[st.transcript, st.para]}
            onLayout={(e) => { partTop.current = e.nativeEvent.layout.y; }}
            onTextLayout={(e) => {
              const ls = e.nativeEvent.lines;
              const b = lineEndSpaces(shown, ls.map((l) => l.text)); if (!sameBreaks(b, breaks)) setBreaks(b);
              let end = 0; lines.current = ls.map((l) => ({ end: (end += l.text.length), y: l.y }));
            }}>
            {runs.map((r, i) => {
              const from = starts[i];
              const faded = !r.spoken && { color: FADED };
              if (!r.name) return <Text key={i} style={faded}>{r.t}</Text>;
              return unmarkBreaks(r.t, from, breaks).map((p, j) =>
                <Text key={`${i}.${j}`} style={[faded, p.hl && { backgroundColor: PILL }]}>{p.t}</Text>);
            })}
          </Text>
          {after.map((p, i) => <Text key={`a${i}`} style={[st.transcript, st.para, { color: FADED }]}>{p}</Text>)}
          </ScrollView>
          {/* lines scrolled past fade into the sun instead of being cut off */}
          <LinearGradient pointerEvents="none" colors={[SUN, SUN + "00"]} style={[st.fade, { top: 0 }]} />
          <LinearGradient pointerEvents="none" colors={[SUN + "00", SUN]} style={[st.fade, { bottom: 0 }]} />
          </View>
        </Animated.View>
        <Animated.View style={[st.controlsAt, { bottom: insets.bottom + 38, opacity: textO }]}>
          <Controls paused={n.paused || !n.now || waiting} rate={n.rate} waiting={waiting && voice.state !== "failed"} />
        </Animated.View>
      </Animated.View>

      <Animated.View style={[st.bar, { height: barH, transform: [{ translateY: barY }] }]}>
        <Pressable accessibilityLabel="Show what's playing" onPress={() => setExpanded(true)} style={StyleSheet.absoluteFill}>
          <Image source={DOTS} resizeMode="repeat" style={{ position: "absolute", left: 0, top: 0, width: W, height: barH }} />
          <View style={{ position: "absolute", left: -704 * k, top: -14 * k, width: 1608 * k, height: 1608 * k, borderRadius: 804 * k, backgroundColor: SUN }} />
        </Pressable>
        <View pointerEvents="none" style={st.barEdge} />
        <View pointerEvents="box-none" style={st.barRow}>
          <Controls paused={n.paused || !n.now || waiting} rate={n.rate} waiting={waiting && voice.state !== "failed"} />
        </View>
      </Animated.View>
    </>
  );
}

function Controls({ paused, rate, waiting }: { paused: boolean; rate: number; waiting: boolean }) {
  const tap = (fn: () => void) => () => { Haptics.selectionAsync(); fn(); };
  const press = ({ pressed }: { pressed: boolean }) => pressed && { transform: [{ scale: 0.94 }] };
  return (
    <View style={st.controls}>
      <Pressable accessibilityLabel="Replay" onPress={tap(replay)} hitSlop={8} style={(s) => [st.side, press(s)]}>
        <MaterialCommunityIcons name="replay" size={27} color={C.ink} />
      </Pressable>
      <Pressable disabled={waiting} accessibilityLabel={waiting ? "Preparing voice" : paused ? "Resume" : "Pause"} onPress={tap(() => void togglePause())} style={(s) => [st.pill, press(s)]}>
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
  ray: { position: "absolute", width: 1, backgroundColor: C.ink },
  box: { position: "absolute", left: 0, right: 0, top: 0, overflow: "hidden", backgroundColor: SUN, transformOrigin: "50% 0%" },
  fade: { position: "absolute", left: 0, right: 0, height: 18 },
  now: { position: "absolute", top: 0, left: 0, right: 0, alignItems: "center" },
  handle: { alignSelf: "stretch", paddingTop: 26, paddingBottom: 0, paddingHorizontal: 32 }, // drag the title down to tuck the sun away
  place: { width: "100%", flexShrink: 1, overflow: "hidden", fontFamily: F.semibold, fontSize: 22, lineHeight: 28, color: C.ink, textAlign: "center" },
  scroll: { alignSelf: "stretch", flex: 1 },
  scrollIn: { paddingHorizontal: 32, paddingTop: 14, paddingBottom: 24 },
  para: { marginTop: 0, marginBottom: 14 },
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
