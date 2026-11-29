/**
 * The reader: the story that's playing, full screen, the way the Reader design shows it. The sentence being said is
 * highlighted and the page follows it (until you scroll it yourself); each place gets its street view the first time
 * the story names it; the Sprinter runs along the ground line at the bottom. Swipe right on the text for the story
 * that played before this one, left to come forward again. The pin lists every place around you.
 *
 * Everything on it comes from the narrator (narrator.ts): what's playing, where the voice is, what played before. The
 * reader never keeps a clock of its own.
 */
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { AppState, LayoutAnimation, Pressable, StyleSheet, Text, View, useWindowDimensions, type LayoutRectangle, ScrollView as RNScrollView } from "react-native";
import { GestureDetector, GestureStateManager, ScrollView, useManualGesture } from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { distanceM } from "../../shared/geo";
import { sentences } from "../../shared/speech";
import type { GuidePlace } from "../../shared/types";
import { goHistory, historyStory, readerStory, useNarrator, type ReaderStory } from "../lib/narrator";
import { useMovement } from "../lib/movement";
import { useStore } from "../lib/store";
import { buildTimeline, type Pos } from "../lib/timeline";
import { speechDuration, useVoiceStatus, loadVoice } from "../lib/voice";
import { C, F, R } from "../theme";
import { GroundLine } from "./GroundLine";
import { COLUMN_W, LookAroundCard, PlacePhoto, PlacesColumn } from "./Places";
import { distanceLabel, inlinePlaces, nearbyPlaces, type InlinePlace } from "./nearby";

const glide = Easing.bezier(0.32, 0.72, 0, 1);
const FOLLOW_AFTER_SCROLL_MS = 3500; // you scrolled: the page waits this long before following the voice again
const scrolledLately = (at: number) => Date.now() - at < FOLLOW_AFTER_SCROLL_MS;

function useAppActive() {
  const [active, setActive] = useState(AppState.currentState !== "background");
  useEffect(() => { const s = AppState.addEventListener("change", (st) => setActive(st === "active")); return () => s.remove(); }, []);
  return active;
}

export function Reader({ visible, onDev }: { visible: boolean; onDev?: () => void }) {
  const [mounted, setMounted] = useState(visible);
  const { height: H } = useWindowDimensions();
  const reduce = useReducedMotion();
  if (visible && !mounted) setMounted(true);
  if (!visible && mounted && reduce) setMounted(false);
  const y = useSharedValue(visible ? 0 : H);
  useEffect(() => {
    if (visible) y.set(reduce ? 0 : withTiming(0, { duration: 420, easing: glide }));
    else y.set(reduce ? H : withTiming(H, { duration: 280, easing: Easing.in(Easing.cubic) }, (ok) => { if (ok) scheduleOnRN(setMounted, false); }));
  }, [visible, reduce, H, y]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  if (!mounted) return null;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, st.screen, style]} accessibilityViewIsModal={visible}>
      <Page visible={visible} onDev={onDev} reduce={reduce} />
    </Animated.View>
  );
}

function Page({ visible, onDev, reduce }: { visible: boolean; onDev?: () => void; reduce: boolean }) {
  const insets = useSafeAreaInsets();
  const { width: W, height: H } = useWindowDimensions();
  const appActive = useAppActive();
  const n = useNarrator();
  const voice = useVoiceStatus();
  const move = useMovement();
  const fix = useStore((s) => s.fix);
  const tiles = useStore((s) => s.tiles);
  const currentTile = useStore((s) => s.tileId);
  const item = n.now ?? n.last;
  const guide = item?.tileId ? tiles[item.tileId]?.guide : currentTile ? tiles[currentTile]?.guide : undefined;
  const story = useMemo(() => readerStory(item), [item, guide]); // eslint-disable-line react-hooks/exhaustive-deps

  // durations arrive from the Mac as the story is fetched: the timeline is worked out again now and then
  const [tick, setTick] = useState(0);
  useEffect(() => { if (!visible) return; const t = setInterval(() => setTick((k) => k + 1), 4000); return () => clearInterval(t); }, [visible]);
  const tl = useMemo(() => buildTimeline(story?.parts ?? [], speechDuration), [story, tick, n.plays]); // eslint-disable-line react-hooks/exhaustive-deps

  const finished = !n.now && !!n.last;
  const lastPos: Pos = { part: Math.max(0, tl.parts.length - 1), sentence: Math.max(0, (tl.parts.at(-1)?.sentences.length ?? 1) - 1), frac: 1 };
  const live: Pos = finished ? lastPos : n.pos ?? { part: story?.part ?? 0, sentence: 0, frac: 0 };
  const [preview, setPreview] = useState<Pos | null>(null);
  const pos = preview ?? live;
  const playing = !!n.now && !!n.line && !n.paused && !n.scrubbing;
  const waitingVoice = !!n.now && !n.line && !n.paused;
  const waiting = !waitingVoice ? null : voice.state === "failed" ? "Voice could not load · Tap to retry"
    : voice.state === "downloading" ? `Downloading voice… ${Math.round(voice.progress * 100)}%` : "Preparing voice…";

  // places: the story's own, and every place around you for the column
  const places = useMemo(() => nearbyPlaces(fix, guide, Object.values(tiles).flatMap((t) => (t.guide ? [t.guide] : []))), [fix, guide, tiles]);
  const inline = useMemo(() => inlinePlaces(story?.parts ?? [], guide?.places ?? []), [story, guide]);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [card, setCard] = useState<{ place: GuidePlace; from: LayoutRectangle } | null>(null);
  const openCard = useCallback((place: GuidePlace, from: LayoutRectangle) => { void Haptics.selectionAsync(); setCard({ place, from }); }, []);
  const togglePlaces = (o = !placesOpen) => {
    if (!reduce) LayoutAnimation.configureNext(LayoutAnimation.create(460, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity));
    setPlacesOpen(o);
    anchor.current = true; // keep the line being read where it is on screen
  };

  // ---------------------------------------------------------------- following the voice
  const scroll = useRef<ComponentRef<typeof RNScrollView>>(null);
  const paraY = useRef<number[]>([]);
  const paraLines = useRef<{ end: number; y: number }[][]>([]);
  const userScrolled = useRef(0);
  const anchor = useRef(false);
  const viewH = H - (insets.top + 58) - 0;
  const sentenceY = (p: Pos) => {
    const lines = paraLines.current[p.part], y0 = paraY.current[p.part];
    if (y0 == null) return null;
    if (!lines?.length || !story) return y0;
    // where the sentence starts in the paragraph as drawn (each street view is one character there)
    const ss = sentences(story.parts[p.part] ?? "");
    const at = ss[p.sentence]?.at ?? 0;
    const views = (inline[p.part] ?? []).filter((v) => v.at <= at).length;
    const ch = at + views * 2; // the view and the space before it
    return y0 + (lines.find((l) => ch < l.end)?.y ?? lines.at(-1)!.y);
  };
  const follow = useCallback((p: Pos, animated: boolean) => {
    const y = sentenceY(p);
    if (y == null) return;
    scroll.current?.scrollTo({ y: Math.max(0, y - viewH * 0.34), animated: animated && !reduce });
  }, [viewH, reduce, story, inline]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownKey = `${pos.part}:${pos.sentence}`;
  useEffect(() => {
    if (preview) { follow(preview, true); return; }
    if (Date.now() - userScrolled.current > FOLLOW_AFTER_SCROLL_MS) follow(live, true);
  }, [shownKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // a new story: start at the voice, without scrolling through the old one
  const storyId = story?.id;
  useEffect(() => { userScrolled.current = 0; requestAnimationFrame(() => follow(live, false)); }, [storyId]); // eslint-disable-line react-hooks/exhaustive-deps
  // a paragraph changed height (the text shifted for the column, or a part's spoken words changed): keep the voice in place
  const relayout = useRef(0);
  const onParaLayout = () => {
    if (anchor.current) { anchor.current = false; follow(pos, false); return; }
    if (swiping || scrolledLately(userScrolled.current)) return;
    cancelAnimationFrame(relayout.current);
    relayout.current = requestAnimationFrame(() => follow(pos, false));
  };

  // ---------------------------------------------------------------- swipe for the story before (or after)
  const swP = useSharedValue(0); // -1..1: how far the text has been pulled
  const swHas = useSharedValue(0); // there is a story that way
  const fadeIn = useSharedValue(1);
  const [ghost, setGhost] = useState<ReaderStory | null>(null);
  const [swiping, setSwiping] = useState(false);
  const sw = useRef<{ x: number; y: number; t: number; on: boolean; dir: -1 | 1; dx: number; v: number } | null>(null);
  const settle = (to: number, dir: -1 | 1, commit: boolean) => {
    const done = () => {
      setSwiping(false);
      if (commit) {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        goHistory(dir);
        setTimeout(() => setGhost(null), 320);
        swP.set(0);
        fadeIn.set(0);
        fadeIn.set(withTiming(1, { duration: reduce ? 0 : 280 }));
      } else setGhost(null);
    };
    if (reduce) { swP.set(to); done(); return; }
    const d = Math.max(220, 520 * Math.sqrt(Math.abs(to - swP.value)));
    swP.set(withTiming(to, { duration: d, easing: Easing.out(Easing.poly(4)) }, (ok) => { if (ok) scheduleOnRN(done); }));
  };
  const swipe = useManualGesture({
    runOnJS: true,
    onTouchesDown: (e) => {
      const t = e.allTouches[0];
      sw.current = t && e.allTouches.length === 1 ? { x: t.absoluteX, y: t.absoluteY, t: Date.now(), on: false, dir: 1, dx: 0, v: 0 } : null;
    },
    onTouchesMove: (e) => {
      const s = sw.current, t = e.allTouches[0];
      if (!s || !t) return;
      const dx = t.absoluteX - s.x, dy = t.absoluteY - s.y;
      if (!s.on) {
        // scrolling is vertical: it never scrubs or swipes
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { sw.current = null; GestureStateManager.fail(e.handlerTag); return; }
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
        s.on = true;
        s.dir = dx > 0 ? -1 : 1;
        GestureStateManager.activate(e.handlerTag);
        const target = historyStory(s.dir);
        swHas.set(target ? 1 : 0);
        setGhost(target);
        setSwiping(true);
      }
      const p = Math.max(-1, Math.min(1, dx / W));
      swP.set(s.dir < 0 ? Math.max(0, p) : Math.min(0, p));
      const now = Date.now();
      s.v = (dx - s.dx) / Math.max(1, now - s.t); s.dx = dx; s.t = now;
    },
    onTouchesUp: (e) => {
      const s = sw.current; sw.current = null;
      if (!s?.on) { GestureStateManager.fail(e.handlerTag); return; }
      const p = swP.value;
      const commit = swHas.value === 1 && (Math.abs(p) > 0.33 || Math.abs(s.v) > 0.9);
      settle(commit ? -s.dir : 0, s.dir, commit);
      GestureStateManager.deactivate(e.handlerTag);
    },
    onTouchesCancel: (e) => {
      const s = sw.current; sw.current = null;
      if (s?.on) settle(0, s.dir, false);
      GestureStateManager.fail(e.handlerTag);
    },
  });
  const textStyle = useAnimatedStyle(() => {
    const p = swP.value, a = Math.abs(p);
    if (!swHas.value) return { opacity: fadeIn.value, transform: [{ translateX: Math.sign(p) * Math.min(a, 1) * 0.08 * W }] };
    return { opacity: (1 - a) * fadeIn.value, transform: [{ translateX: p * W * 0.55 }] };
  });
  const ghostStyle = useAnimatedStyle(() => {
    const p = swP.value, a = Math.abs(p);
    if (!swHas.value) return { opacity: 0 };
    return { opacity: p === 0 ? 1 - fadeIn.value : 0.12 + 0.88 * a, transform: [{ translateX: (p - Math.sign(p)) * W * 0.3 }] };
  });

  if (!story) return null;
  const top = insets.top;
  const base = Math.max(insets.bottom, 12) - 34; // the design is drawn for a 34 pt home indicator
  const small = placesOpen;
  const textRight = placesOpen ? COLUMN_W : 0;
  // the first line sits where it did when every paragraph had 8 (6) on top for a street view hanging out of its line
  const pad = { paddingTop: top + (small ? 64 : 66), paddingBottom: 170 + base, paddingLeft: 24, paddingRight: placesOpen ? 14 : 24 };
  const dist = (p: GuidePlace) => (fix ? distanceM(fix, p) : null);

  return (
    <>
      {/* the story */}
      <GestureDetector gesture={swipe}>
        <View style={[StyleSheet.absoluteFill, { right: textRight }]}>
          <Animated.View style={[StyleSheet.absoluteFill, textStyle]}>
            <ScrollView ref={scroll} scrollEnabled={!swiping} contentContainerStyle={pad} showsVerticalScrollIndicator={false}
              onScrollBeginDrag={() => { userScrolled.current = Date.now(); }} onMomentumScrollEnd={() => { userScrolled.current = Date.now(); }}
              accessibilityLabel="Story">
              {story.parts.map((text, i) => (
                <View key={i} onLayout={(e) => { paraY.current[i] = e.nativeEvent.layout.y; onParaLayout(); }}>
                  <Paragraph text={text} cur={i === pos.part && !(finished && !preview) ? pos.sentence : -1} read={i < pos.part} inline={inline[i] ?? []} small={small}
                    dist={dist} onOpen={openCard}
                    onLines={(lines) => { paraLines.current[i] = lines; }} />
                </View>
              ))}
              {story.streaming && <Text style={[st.p, small && st.pSmall, st.more]}>The rest of this story is still being written…</Text>}
            </ScrollView>
          </Animated.View>
          {ghost && (
            <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }, ghostStyle]}>
              <View style={pad}>
                {ghost.parts.map((text, i) => <Paragraph key={i} text={text} cur={i === 0 ? 0 : -1} read={false} inline={[]} small={small} dist={dist} />)}
              </View>
            </Animated.View>
          )}
        </View>
      </GestureDetector>

      {/* top: fade, (dev builds) settings, places */}
      <LinearGradient pointerEvents="none" colors={[C.bg, C.bg, C.bg + "00"]} locations={[0, 0.56, 1]} style={[st.topFade, { height: top + 50 }]} />
      <View pointerEvents="box-none" style={[st.nav, { top: top + 2 }]}>
        {onDev ? <Glass label="Walk and connection settings" onPress={onDev} icon="dots-horizontal" /> : <View />}
        <Glass label={`Places around you, ${places.length}`} onPress={() => togglePlaces()} icon="map-marker-radius-outline" on={placesOpen} badge={places.length} expanded={placesOpen} />
      </View>

      {/* bottom: the ground line */}
      <LinearGradient pointerEvents="none" colors={[C.bg + "00", C.bg, C.bg]} locations={[0, 0.46, 1]} style={[st.bottomFade, { right: textRight, height: 200 + Math.max(0, base) }]} />
      <GroundLine tl={tl} pos={pos} finished={finished && !preview} playing={playing} waiting={waiting}
        onRetry={voice.state === "failed" ? () => void loadVoice(false) : undefined}
        riding={move.riding} speedMps={move.speedMps} rate={n.rate} active={visible && appActive} reduce={reduce}
        width={W - textRight} base={base} onPreview={setPreview} />

      <PlacesColumn open={placesOpen} top={top + 50} places={places} onOpen={openCard} onClose={() => togglePlaces(false)} reduce={reduce} />
      <LookAroundCard place={card?.place ?? null} from={card?.from ?? null} distance={card ? dist(card.place) : null}
        top={top + 136} width={W} onClose={() => setCard(null)} reduce={reduce} />
    </>
  );
}

function Glass({ label, onPress, icon, on, badge, expanded }: { label: string; onPress: () => void; icon: string; on?: boolean; badge?: number; expanded?: boolean }) {
  return (
    <Pressable onPress={() => { void Haptics.selectionAsync(); onPress(); }} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={expanded != null ? { expanded } : undefined} hitSlop={4} style={({ pressed }) => pressed && { transform: [{ scale: 0.94 }] }}>
      <BlurView intensity={30} tint="light" style={[st.glass, on && { backgroundColor: C.ink }]}>
        <MaterialCommunityIcons name={icon as never} size={21} color={on ? "#fff" : C.ink} />
      </BlurView>
      {badge != null && badge > 0 && (
        <View style={st.badge} pointerEvents="none"><Text style={st.badgeT} allowFontScaling={false}>{badge > 99 ? "99+" : badge}</Text></View>
      )}
    </Pressable>
  );
}

/** One part of the story: its sentences, the one being said highlighted, a street view after each place's first mention. */
const Paragraph = memo(function Paragraph({ text, cur, read, inline, small, dist, onOpen, onLines }: {
  text: string; cur: number; read: boolean; inline: InlinePlace[]; small: boolean;
  dist: (p: GuidePlace) => number | null; onOpen?: (p: GuidePlace, from: LayoutRectangle) => void;
  onLines?: (lines: { end: number; y: number }[]) => void;
}) {
  const ss = useMemo(() => sentences(text), [text]);
  return (
    <Text style={[st.p, small && st.pSmall, read && st.read]}
      onTextLayout={onLines && ((e) => { let end = 0; onLines(e.nativeEvent.lines.map((l) => ({ end: (end += l.text.length), y: l.y }))); })}>
      {ss.map((s, j) => {
        const end = s.at + s.text.length, bits: React.ReactNode[] = [];
        let from = s.at;
        for (const v of inline) {
          if (v.at <= s.at || v.at > end) continue;
          bits.push(text.slice(from, v.at), " ");
          bits.push(<Thumb key={v.place.id} place={v.place} d={dist(v.place)} faded={read} small={small} onOpen={onOpen} />);
          from = v.at;
        }
        bits.push(text.slice(from, end));
        return (
          <Fragment key={j}>
            <Text style={j === cur ? st.hl : undefined}>{bits}</Text>
            {j < ss.length - 1 ? " " : ""}
          </Fragment>
        );
      })}
    </Text>
  );
});

/** A place's street view, in the line, right after its name: tap it to look around. */
function Thumb({ place, d, faded, small, onOpen }: { place: GuidePlace; d: number | null; faded: boolean; small: boolean; onOpen?: (p: GuidePlace, from: LayoutRectangle) => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const label = distanceLabel(d);
  // A line here can't grow to fit it (the web one does). The box in the line is exactly one line tall, which iOS puts
  // on the line; the picture sits centred in it and shorter than the line, so pictures on lines one above the other
  // never touch.
  const [h, lh] = small ? [36, 40] : [48, 52];
  const w = Math.round(h * 124 / 66);
  return (
    <View style={{ width: w, height: lh, marginHorizontal: 3 }}>
      <View ref={ref} style={[st.thumb, { top: (lh - h) / 2, height: h }, faded && { opacity: 0.6 }]}>
        <Pressable style={StyleSheet.absoluteFill} disabled={!onOpen} accessibilityRole="button"
          accessibilityLabel={`Street view of ${place.name}${label ? `, ${label}` : ""}. Opens Look Around.`}
          onPress={() => ref.current?.measureInWindow((x, y, width, height) => onOpen?.(place, { x, y, width, height }))}>
          <PlacePhoto place={place} style={[StyleSheet.absoluteFill, { borderRadius: 14 }]} />
          {label && <Text style={st.thumbD}>{label}</Text>}
        </Pressable>
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { backgroundColor: C.bg, zIndex: 40 },
  // a street view fits inside its line, so a paragraph needs no room above it; the gaps between paragraphs are 22, 16
  p: { fontFamily: F.reader, fontSize: 25, lineHeight: 52, letterSpacing: -0.08, color: C.ink, marginBottom: 22 },
  pSmall: { fontSize: 19, lineHeight: 40, marginBottom: 16 },
  read: { color: R.read },
  hl: { backgroundColor: R.hl },
  more: { color: C.faint, fontStyle: "italic" },
  thumb: { position: "absolute", left: 0, right: 0, borderRadius: 14, backgroundColor: "#D9D6CF",
    shadowColor: "#281E14", shadowOpacity: 0.4, shadowRadius: 7, shadowOffset: { width: 0, height: 6 } },
  thumbD: { position: "absolute", left: 4, bottom: 4, fontSize: 10, lineHeight: 12, fontWeight: "700", color: C.ink, backgroundColor: "rgba(255,255,255,0.92)", paddingHorizontal: 4, paddingVertical: 2, borderRadius: 5, overflow: "hidden" },
  topFade: { position: "absolute", left: 0, right: 0, top: 0 },
  bottomFade: { position: "absolute", left: 0, bottom: 0 },
  nav: { position: "absolute", left: 16, right: 16, flexDirection: "row", justifyContent: "space-between", zIndex: 22 },
  glass: { width: 42, height: 42, borderRadius: 21, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.72)",
    borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(0,0,0,0.06)" },
  // the pill is a view: a bordered Text with a line taller than its inside pushed the digits down and clipped them
  badge: { position: "absolute", top: -4, right: -5, minWidth: 20, height: 20, paddingHorizontal: 4, borderRadius: 10, backgroundColor: C.accent,
    borderWidth: 2, borderColor: C.bg, alignItems: "center", justifyContent: "center" },
  badgeT: { color: "#fff", fontSize: 10.5, lineHeight: 13, fontWeight: "700", textAlign: "center", fontVariant: ["tabular-nums"] },
});
