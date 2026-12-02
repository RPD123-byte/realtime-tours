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
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { AppState, Pressable, StyleSheet, Text, View, useWindowDimensions, type LayoutRectangle, ScrollView as RNScrollView } from "react-native";
import { GestureDetector, GestureStateManager, ScrollView, useManualGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, Easing, FadeIn, FadeOut, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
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
import { chooseAppearance, followPhoneAppearance } from "../lib/appearance";
import { F, READER, useStyles, useTheme, type Theme } from "../theme";
import { GroundLine } from "./GroundLine";
import { LookAroundCard, PlacePhoto } from "./Places";
import { distanceLabel, inlinePlaces, type InlinePlace } from "./nearby";

const glide = Easing.bezier(0.32, 0.72, 0, 1);
const FOLLOW_AFTER_SCROLL_MS = 3500; // you scrolled: the page waits this long before following the voice again
const scrolledLately = (at: number) => Date.now() - at < FOLLOW_AFTER_SCROLL_MS;

const subscribeAppState = (cb: () => void) => {
  const s = AppState.addEventListener("change", cb);
  return () => s.remove();
};
const isAppActive = () => AppState.currentState === "active";
function useAppActive() {
  return useSyncExternalStore(subscribeAppState, isAppActive);
}

export function Reader({ visible, onDev }: { visible: boolean; onDev?: () => void }) {
  const [mounted, setMounted] = useState(visible);
  const { height: H } = useWindowDimensions();
  const reduce = useReducedMotion();
  const st = useStyles(make);
  if (visible && !mounted) setMounted(true);
  if (!visible && mounted && reduce) setMounted(false);
  const y = useSharedValue(visible ? 0 : H);
  const visibleRef = useRef(visible);
  useEffect(() => { visibleRef.current = visible; }, [visible]);
  useEffect(() => {
    let cancelled = false;
    const finishHide = () => { if (!cancelled && !visibleRef.current) setMounted(false); };
    if (visible) y.set(reduce ? 0 : withTiming(0, { duration: 420, easing: glide }));
    else y.set(reduce ? H : withTiming(H, { duration: 280, easing: Easing.in(Easing.cubic) }, (ok) => { if (ok) scheduleOnRN(finishHide); }));
    return () => { cancelled = true; cancelAnimation(y); };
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
  const st = useStyles(make);
  const { C, dark } = useTheme();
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

  // the places the story names, each with a street view after its first mention
  const inline = useMemo(() => inlinePlaces(story?.parts ?? [], guide?.places ?? []), [story, guide]);
  const [card, setCard] = useState<{ place: GuidePlace; from: LayoutRectangle } | null>(null);
  const openCard = useCallback((place: GuidePlace, from: LayoutRectangle) => { void Haptics.selectionAsync(); setCard({ place, from }); }, []);

  // ---------------------------------------------------------------- following the voice
  const scroll = useRef<ComponentRef<typeof RNScrollView>>(null);
  const paraY = useRef<number[]>([]);
  const paraLines = useRef<{ end: number; y: number }[][]>([]);
  const userScrolled = useRef(0);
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
  useEffect(() => {
    userScrolled.current = 0;
    paraY.current = [];
    paraLines.current = [];
    const id = requestAnimationFrame(() => follow(live, false));
    return () => cancelAnimationFrame(id);
  }, [storyId]); // eslint-disable-line react-hooks/exhaustive-deps
  // a paragraph changed height (the text shifted for the column, or a part's spoken words changed): keep the voice in place
  const relayout = useRef(0);
  useEffect(() => () => cancelAnimationFrame(relayout.current), []);
  const onParaLayout = () => {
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
  const ghostTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const swipeEnv = useRef({ W, reduce });
  useEffect(() => { swipeEnv.current = { W, reduce }; }, [W, reduce]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (ghostTimer.current) { clearTimeout(ghostTimer.current); ghostTimer.current = null; }
      cancelAnimation(swP);
      cancelAnimation(fadeIn);
    };
  }, [fadeIn, swP]);

  const swipeConfig = useMemo(() => {
    const settle = (to: number, dir: -1 | 1, commit: boolean) => {
      const done = () => {
        if (!alive.current) return;
        setSwiping(false);
        if (commit) {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          goHistory(dir);
          if (ghostTimer.current) clearTimeout(ghostTimer.current);
          ghostTimer.current = setTimeout(() => { ghostTimer.current = null; if (alive.current) setGhost(null); }, 320);
          swP.set(0);
          fadeIn.set(0);
          fadeIn.set(withTiming(1, { duration: swipeEnv.current.reduce ? 0 : 280 }));
        } else setGhost(null);
      };
      if (swipeEnv.current.reduce) { swP.set(to); done(); return; }
      const d = Math.max(220, 520 * Math.sqrt(Math.abs(to - swP.get())));
      swP.set(withTiming(to, { duration: d, easing: Easing.out(Easing.poly(4)) }, (ok) => { if (ok) scheduleOnRN(done); }));
    };
    return {
      runOnJS: true,
      onTouchesDown: (e: { allTouches: { absoluteX: number; absoluteY: number }[] }) => {
        if (sw.current?.on) return; // ignore extra fingers mid-swipe so scroll never locks
        const t = e.allTouches[0];
        sw.current = t && e.allTouches.length === 1 ? { x: t.absoluteX, y: t.absoluteY, t: Date.now(), on: false, dir: 1, dx: 0, v: 0 } : null;
      },
      onTouchesMove: (e: { allTouches: { absoluteX: number; absoluteY: number }[]; handlerTag: number }) => {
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
          if (ghostTimer.current) { clearTimeout(ghostTimer.current); ghostTimer.current = null; }
          const target = historyStory(s.dir);
          swHas.set(target ? 1 : 0);
          setGhost(target);
          setSwiping(true);
        }
        const p = Math.max(-1, Math.min(1, dx / swipeEnv.current.W));
        swP.set(s.dir < 0 ? Math.max(0, p) : Math.min(0, p));
        const now = Date.now();
        s.v = (dx - s.dx) / Math.max(1, now - s.t); s.dx = dx; s.t = now;
      },
      onTouchesUp: (e: { handlerTag: number }) => {
        const s = sw.current; sw.current = null;
        if (!s?.on) { GestureStateManager.fail(e.handlerTag); return; }
        const p = swP.get();
        const commit = swHas.get() === 1 && (Math.abs(p) > 0.33 || Math.abs(s.v) > 0.9);
        settle(commit ? -s.dir : 0, s.dir, commit);
        GestureStateManager.deactivate(e.handlerTag);
      },
      onTouchesCancel: (e: { handlerTag: number }) => {
        const s = sw.current; sw.current = null;
        if (s?.on) settle(0, s.dir, false);
        GestureStateManager.fail(e.handlerTag);
      },
    };
  }, [fadeIn, swHas, swP]);
  const swipe = useManualGesture(swipeConfig);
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
  // the first line sits where it did when every paragraph had 8 (6) on top for a street view hanging out of its line
  const pad = { paddingTop: top + 66, paddingBottom: 170 + base, paddingLeft: 24, paddingRight: 24 };
  const dist = (p: GuidePlace) => (fix ? distanceM(fix, p) : null);

  return (
    <>
      {/* the story */}
      <GestureDetector gesture={swipe}>
        <View style={StyleSheet.absoluteFill}>
          <Animated.View style={[StyleSheet.absoluteFill, textStyle]}>
            <ScrollView ref={scroll} scrollEnabled={!swiping} contentContainerStyle={pad} showsVerticalScrollIndicator={false}
              onScrollBeginDrag={() => { userScrolled.current = Date.now(); }} onMomentumScrollEnd={() => { userScrolled.current = Date.now(); }}
              accessibilityLabel="Story">
              {story.parts.map((text, i) => (
                <View key={`${story.id}:${i}`} onLayout={(e) => { paraY.current[i] = e.nativeEvent.layout.y; onParaLayout(); }}>
                  <Paragraph text={text} cur={i === pos.part && !(finished && !preview) ? pos.sentence : -1} read={i < pos.part} inline={inline[i] ?? []}
                    dist={dist} onOpen={openCard}
                    onLines={(lines) => { paraLines.current[i] = lines; }} />
                </View>
              ))}
            </ScrollView>
          </Animated.View>
          {ghost && (
            <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }, ghostStyle]}>
              <View style={pad}>
                {ghost.parts.map((text, i) => <Paragraph key={`${ghost.id}:${i}`} text={text} cur={i === 0 ? 0 : -1} read={false} inline={[]} dist={dist} />)}
              </View>
            </Animated.View>
          )}
        </View>
      </GestureDetector>

      {/* top: fade, light or dark, and (dev builds) the settings */}
      <LinearGradient pointerEvents="none" colors={[C.bg, C.bg, C.bg + "00"]} locations={[0, 0.56, 1]} style={[st.topFade, { height: top + 50 }]} />
      <View pointerEvents="box-none" style={[st.nav, { top: top + 2 }]}>
        <Glass label={dark ? "Switch to light mode" : "Switch to dark mode"} hint="Long press to follow the phone's setting again"
          icon={dark ? "white-balance-sunny" : "weather-night"}
          onPress={() => chooseAppearance(dark ? "light" : "dark")} onLongPress={followPhoneAppearance} />
        {onDev && <Glass label="Walk and connection settings" onPress={onDev} icon="dots-horizontal" />}
      </View>

      {/* bottom: the ground line */}
      <LinearGradient pointerEvents="none" colors={[C.bg + "00", C.bg, C.bg]} locations={[0, 0.46, 1]} style={[st.bottomFade, { height: 200 + Math.max(0, base) }]} />
      <GroundLine tl={tl} pos={pos} finished={finished && !preview} playing={playing} waiting={waiting}
        onRetry={voice.state === "failed" ? () => void loadVoice() : undefined}
        riding={move.riding} speedMps={move.speedMps} rate={n.rate} active={visible && appActive} reduce={reduce}
        width={W} base={base} onPreview={setPreview} />

      <LookAroundCard place={card?.place ?? null} from={card?.from ?? null} distance={card ? dist(card.place) : null}
        top={top + 136} width={W} onClose={() => setCard(null)} reduce={reduce} />
    </>
  );
}

function Glass({ label, hint, onPress, onLongPress, icon }: { label: string; hint?: string; onPress: () => void; onLongPress?: () => void; icon: string }) {
  const st = useStyles(make);
  const { C, blur } = useTheme();
  return (
    <Pressable onPress={() => { void Haptics.selectionAsync(); onPress(); }} accessibilityRole="button" accessibilityLabel={label}
      accessibilityHint={hint} onLongPress={onLongPress && (() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); onLongPress(); })}
      hitSlop={4} style={({ pressed }) => pressed && { transform: [{ scale: 0.94 }] }}>
      <BlurView intensity={30} tint={blur} style={st.glass}>
        <MaterialCommunityIcons name={icon as never} size={21} color={C.ink} />
      </BlurView>
    </Pressable>
  );
}

// The reader's vertical rhythm (theme.ts, READER): lines 56 apart; a line with a street view is a row of its own, as
// tall as the picture plus one gap between lines, so the picture has the same room above and below it as a line of text
// has from the next. Text can't give one line more room than another, so the paragraph is laid out once unseen to find
// its line breaks, then drawn line by line, each line its own row.
const { size: SIZE, line: LINE, thumbRow: THUMB_ROW, thumbH: THUMB_H, thumbW: THUMB_W } = READER;
// The sentence being said gets a box that hugs its words, as in the reader design: as tall as the face (Libre Caslon's
// ascent + descent) plus 3 above and below, 2 either side, round corners.
const FACE_H = SIZE * (970 + 260) / 1000, PAD_Y = 3, PAD_X = 2, SPACE_W = SIZE * 0.272 - 0.08;
type LineBox = { x: number; y: number; width: number; height: number; text?: string };
type Ends = { n: number; w: number };
const ends = (lines: LineBox[]): Ends => { const l = lines.at(-1); return l ? { n: lines.length - 1, w: l.x + l.width } : { n: 0, w: 0 }; };
type Piece = { at: number; s: string } | { at: number; v: InlinePlace };
type Row = { y: number; h: number; x: number; width: number; text: string; bits: Piece[] };

/** One part of the story: its sentences, the one being said highlighted, a street view after each place's first mention. */
const Paragraph = memo(function Paragraph({ text, cur, read, inline, dist, onOpen, onLines }: {
  text: string; cur: number; read: boolean; inline: InlinePlace[];
  dist: (p: GuidePlace) => number | null; onOpen?: (p: GuidePlace, from: LayoutRectangle) => void;
  onLines?: (lines: { end: number; y: number }[]) => void;
}) {
  const ss = useMemo(() => sentences(text), [text]);
  const st = useStyles(make);
  const { R } = useTheme();
  // the street views that are drawn: in a sentence, after its first character
  const thumbs = useMemo(() => inline.filter((v) => ss.some((s) => v.at > s.at && v.at <= s.at + s.text.length)).sort((a, b) => a.at - b.at), [inline, ss]);
  // the paragraph as iOS lays it out: the text with a space and the street view after each place's first mention
  const pieces = useMemo(() => {
    const out: Piece[] = [];
    let from = 0, at = 0;
    for (const v of thumbs) {
      const s = text.slice(from, v.at) + " ";
      out.push({ at, s }); at += s.length;
      out.push({ at, v }); at += 1;
      from = v.at;
    }
    out.push({ at, s: text.slice(from) });
    return out;
  }, [text, thumbs]);
  const total = pieces.reduce((n, p) => n + ("s" in p ? p.s.length : 1), 0);

  // its lines, measured unseen, become rows: their pieces, and where each row sits
  const [rows, setRows] = useState<{ total: number; rows: Row[] } | null>(null);
  const laidOut = (lines: LineBox[]) => {
    let a = 0, y = 0;
    const out: Row[] = [];
    for (const l of lines) {
      // a street view counts as one character in iOS's line texts
      const b = a + l.text!.length, bits: Piece[] = [];
      for (const p of pieces) {
        if ("v" in p) { if (p.at >= a && p.at < b) bits.push(p); continue; }
        const lo = Math.max(a, p.at), hi = Math.min(b, p.at + p.s.length);
        if (hi > lo) bits.push({ at: lo, s: p.s.slice(lo - p.at, hi - p.at) });
      }
      const h = bits.some((p) => "v" in p) ? THUMB_ROW : LINE;
      out.push({ y, h, x: l.x, width: l.width, text: l.text!, bits });
      a = b; y += h;
    }
    if (a !== total) { if (__DEV__) console.log(`[reader] line texts (${a}) don't add up to the paragraph (${total}): drawn as one block`); setRows(null); return; }
    const sig = JSON.stringify(out);
    setRows((o) => (o && o.total === total && JSON.stringify(o.rows) === sig ? o : { total, rows: out }));
    update("lines", out.map((r) => ({ x: r.x, width: r.width, y: r.y, height: r.h, text: r.text })));
    if (onLines) { let end = 0; onLines(out.map((r) => ({ end: (end += r.text.length), y: r.y }))); }
  };
  const ready = rows && rows.total === total ? rows.rows : null;

  // where the sentence being said starts and ends: its first word alone, the text up to the end of that word and up to
  // the sentence's end, each laid out unseen at the same width; the last line of each says which line and how far along
  const s = cur >= 0 ? ss[cur] : undefined;
  const cuts = useMemo(() => {
    if (!s) return null;
    const sp = s.text.search(/\s/);
    return [s.at, s.at + (sp < 0 ? s.text.length : sp), s.at + s.text.length];
  }, [s]);
  // the measurements so far for these cuts, the paragraph's rows, and the boxes last drawn (kept until the next
  // sentence's are all measured, so nothing flickers)
  const key = cuts ? `${text.length}:${cuts.join(",")}` : "";
  const latestKey = useRef(key);
  useEffect(() => { latestKey.current = key; }, [key]);
  const [hl, setHl] = useState<{ key: string; e: (Ends | null)[]; lines: LineBox[] | null; boxes: LineBox[]; shown: string }>(
    { key: "", e: [], lines: null, boxes: [], shown: "" });
  const update = (k: number | "lines", v: Ends | LineBox[], forKey = key) => setHl((o) => {
    if (k !== "lines" && forKey !== latestKey.current) return o;
    const n = { ...o, e: o.key === key ? [...o.e] : [null, null, null], key };
    if (k === "lines") n.lines = v as LineBox[]; else n.e[k] = v as Ends;
    if (!cuts || !n.lines || n.e.some((x) => !x)) return n;
    const [lead, word, end] = n.e as Ends[];
    const first = word.n, last = end.n;
    // the box starts where the first word starts: the end of that word less the word's own width
    const x0 = Math.max(0, word.w - lead.w);
    const r: LineBox[] = [];
    for (let L = first; L <= last && L < n.lines.length; L++) {
      const ln = n.lines[L];
      // a line that wraps inside the sentence counts the space it broke at; the box stops at the word
      const a = L === first ? x0 : ln.x, b = L === last ? end.w : ln.x + ln.width - ((ln.text ?? "").length - (ln.text ?? "").trimEnd().length) * SPACE_W;
      if (b > a) r.push({ x: a - PAD_X, width: b - a + 2 * PAD_X, y: ln.y + (ln.height - FACE_H) / 2 - PAD_Y, height: FACE_H + 2 * PAD_Y });
    }
    return { ...n, boxes: r, shown: key };
  });
  const measured = (k: number) => (e: { nativeEvent: { lines: LineBox[] } }) => update(k, ends(e.nativeEvent.lines), key);

  const upTo = (n: number) => {
    const out: React.ReactNode[] = [];
    let from = 0;
    for (const v of thumbs) {
      if (v.at > n) break;
      out.push(text.slice(from, v.at), " ");
      out.push(<View key={v.place.id} style={st.thumbSlot} />);
      from = v.at;
    }
    out.push(text.slice(from, n));
    return out;
  };
  const thumb = (v: InlinePlace, slot: number) =>
    <Thumb key={v.place.id} place={v.place} d={dist(v.place)} faded={read} onOpen={onOpen} slot={slot} />;

  return (
    <View style={st.para}>
      {cuts && hl.boxes.map((b, k) => (
        <Animated.View key={`${hl.shown}.${k}`} entering={FadeIn.duration(350)} exiting={FadeOut.duration(350)} pointerEvents="none"
          style={[st.hlBox, { left: b.x, top: b.y, width: b.width, height: b.height, backgroundColor: R.hl }]} />
      ))}
      <Text style={[st.p, st.measure]} pointerEvents="none" aria-hidden onTextLayout={(e) => laidOut(e.nativeEvent.lines)}>{upTo(text.length)}</Text>
      {cuts && cuts.map((n, k) => (
        <Text key={`${key}:${k}`} style={[st.p, st.measure]} pointerEvents="none" aria-hidden onTextLayout={measured(k)}>{k === 0 ? text.slice(cuts[0], cuts[1]) : upTo(n)}</Text>
      ))}
      {ready ? ready.map((r, i) => (
        <View key={i} style={[st.row, { height: r.h }]}>
          {r.bits.map((p, j) => "v" in p ? thumb(p.v, THUMB_H)
            : <Text key={j} style={[st.p, st.piece, read && st.read]} numberOfLines={1}>{j === r.bits.length - 1 ? p.s.trimEnd() : p.s}</Text>)}
        </View>
      )) : (
        // not laid out yet (or iOS counted the line differently): the paragraph as one block, street views in its lines
        <Text style={[st.p, read && st.read]}>
          {pieces.map((p, j) => "v" in p ? thumb(p.v, LINE) : <Fragment key={j}>{p.s}</Fragment>)}
        </Text>
      )}
    </View>
  );
});

/** A place's street view, in the line, right after its name: tap it to look around. */
function Thumb({ place, d, faded, onOpen, slot }: { place: GuidePlace; d: number | null; faded: boolean; onOpen?: (p: GuidePlace, from: LayoutRectangle) => void; slot: number }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const label = distanceLabel(d);
  const st = useStyles(make);
  // The reader design's size. In its own row it fills the slot; in a plain line (before the paragraph is laid out
  // line by line) the slot is one line tall and the picture sits centred on it.
  return (
    <View style={{ width: THUMB_W, height: slot, marginHorizontal: 3 }}>
      <View ref={ref} style={[st.thumb, { top: (slot - THUMB_H) / 2, height: THUMB_H }, faded && { opacity: 0.6 }]}>
        <Pressable style={StyleSheet.absoluteFill} disabled={!onOpen} accessibilityRole="button"
          accessibilityLabel={`Street view of ${place.name}${label ? `, ${label}` : ""}. Opens Look Around.`}
          onPress={() => ref.current?.measureInWindow((x, y, width, height) => onOpen?.(place, { x, y, width, height }))}>
          <PlacePhoto place={place} style={[StyleSheet.absoluteFill, { borderRadius: 14 }]} />
        </Pressable>
      </View>
    </View>
  );
}

const make = ({ C, R }: Theme) => StyleSheet.create({
  screen: { backgroundColor: C.bg, zIndex: 40 },
  p: { fontFamily: F.reader, fontSize: SIZE, lineHeight: LINE, letterSpacing: -0.08, color: C.ink },
  para: { marginBottom: READER.para },
  row: { flexDirection: "row", alignItems: "center", overflow: "visible" },
  piece: { flexShrink: 0 },
  read: { color: R.read },
  hlBox: { position: "absolute", borderRadius: 7 },
  // laid out unseen, only to find where the sentence being said sits
  measure: { position: "absolute", left: 0, right: 0, top: 0, opacity: 0 },
  thumbSlot: { width: THUMB_W, height: LINE, marginHorizontal: 3 },
  thumb: { position: "absolute", left: 0, right: 0, borderRadius: 14, backgroundColor: C.photo,
    shadowColor: "#281E14", shadowOpacity: 0.4, shadowRadius: 7, shadowOffset: { width: 0, height: 6 } },
  topFade: { position: "absolute", left: 0, right: 0, top: 0 },
  bottomFade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  nav: { position: "absolute", left: 16, right: 16, flexDirection: "row", justifyContent: "space-between", zIndex: 22 },
  glass: { width: 42, height: 42, borderRadius: 21, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: C.glass,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.hair },
  // the pill is a view: a bordered Text with a line taller than its inside pushed the digits down and clipped them
});
