/**
 * Places around you, for the reader: a column down the right edge (every place nearby, nearest first, the ones the
 * story never names too), and the Look Around card a place opens: Apple's own street view of it, to drag around in.
 */
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, type LayoutRectangle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { LookAroundView, openInMaps, type LookAroundState } from "../../modules/look-around";
import type { GuidePlace } from "../../shared/types";
import { stripMarkers } from "../../shared/icons";
import { lookAroundUrl } from "../lib/store";
import { C, F, ICON } from "../theme";
import { appleId, distanceLabel, type NearPlace } from "./nearby";

export const COLUMN_W = 128;
const glide = Easing.bezier(0.32, 0.72, 0, 1);

/** A real photo of the place: its Look Around snapshot (made by the Mac), else its first photo, else its icon. */
export function PlacePhoto({ place, style, position }: { place: GuidePlace; style?: object; position?: string }) {
  const url = lookAroundUrl(place.id) ?? place.images[0]?.url;
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <View style={[style, st.noPhoto]}>
        <MaterialCommunityIcons name={(ICON[place.icon] ?? "map-marker") as never} size={22} color={C.faint} />
      </View>
    );
  }
  return <Image source={{ uri: url }} style={style} contentFit="cover" contentPosition={(position ?? "center") as never} transition={150} onError={() => setFailed(true)} recyclingKey={place.id} />;
}

export function PlacesColumn({ open, top, places, onOpen, onClose, reduce }: {
  open: boolean; top: number; places: NearPlace[]; onOpen: (p: GuidePlace, from: LayoutRectangle) => void; onClose: () => void; reduce: boolean;
}) {
  const x = useSharedValue(open ? 0 : COLUMN_W * 1.05);
  const drag = useSharedValue(0);
  useEffect(() => {
    drag.set(0);
    x.set(reduce ? (open ? 0 : COLUMN_W * 1.05) : withTiming(open ? 0 : COLUMN_W * 1.05, { duration: 460, easing: glide }));
  }, [open, reduce, x, drag]);
  // swipe the column right to put it away
  const swipe = usePanGesture({
    activeOffsetX: [-1000, 8], failOffsetY: [-10, 10],
    onUpdate: (e) => { "worklet"; drag.set(Math.max(0, e.translationX)); },
    onDeactivate: (e) => {
      "worklet";
      if (e.translationX > 46 || e.velocityX > 450) scheduleOnRN(onClose);
      else drag.set(withTiming(0, { duration: 200 }));
    },
  });
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value + drag.value }] }));
  const cells = useRef(new Map<string, ComponentRef<typeof View> | null>());
  return (
    <GestureDetector gesture={swipe}>
      <Animated.View style={[st.column, { top }, style]} pointerEvents={open ? "auto" : "none"} accessibilityElementsHidden={!open}
        importantForAccessibility={open ? "auto" : "no-hide-descendants"} accessibilityLabel="Places around you, nearest first">
        <FlatList
          data={places}
          keyExtractor={(n) => n.place.id}
          contentContainerStyle={st.columnIn}
          showsVerticalScrollIndicator={false}
          initialNumToRender={8}
          windowSize={5}
          ListEmptyComponent={<Text style={st.empty}>No places known around here yet.</Text>}
          renderItem={({ item: { place, d } }) => (
            <Pressable ref={(r) => { cells.current.set(place.id, r); }} style={({ pressed }) => [st.cell, pressed && { transform: [{ scale: 0.97 }] }]}
              accessibilityRole="button" accessibilityLabel={`${place.name}${distanceLabel(d) ? `, ${distanceLabel(d)}` : ""}. Opens its street view.`}
              onPress={() => cells.current.get(place.id)?.measureInWindow((x0, y0, w) => onOpen(place, { x: x0, y: y0, width: w, height: 86 }))}>
              <View style={st.photo}>
                <PlacePhoto place={place} style={StyleSheet.absoluteFill} />
                {distanceLabel(d) && <Text style={st.chip}>{distanceLabel(d)}</Text>}
              </View>
              <Text style={st.name} numberOfLines={2}>{place.name}</Text>
            </Pressable>
          )}
        />
      </Animated.View>
    </GestureDetector>
  );
}

/** Apple Look Around of one place, in a card over the story. Opens out of what you tapped and folds back into it. */
export function LookAroundCard({ place, distance, from, top, width, onClose, reduce }: {
  place: GuidePlace | null; distance: number | null; from: LayoutRectangle | null; top: number; width: number; onClose: () => void; reduce: boolean;
}) {
  const [shown, setShown] = useState<GuidePlace | null>(place);
  const [state, setState] = useState<LookAroundState>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [touched, setTouched] = useState(false);
  const t = useSharedValue(0); // 0: at the thumbnail, 1: open
  const fromSV = useSharedValue<LayoutRectangle | null>(from);
  useEffect(() => { if (from) fromSV.set(from); }, [from, fromSV]);
  const cardW = width - 28;
  if (place && place !== shown) { setShown(place); setState({ state: "loading" }); setTouched(false); }
  useEffect(() => {
    if (place) {
      t.set(0);
      t.set(reduce ? 1 : withTiming(1, { duration: 460, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }));
    } else if (shown) {
      const done = () => setShown(null);
      if (reduce) { t.set(0); done(); return; }
      t.set(withTiming(0, { duration: 360, easing: Easing.bezier(0.4, 0, 0.2, 1) }, (ok) => { if (ok) scheduleOnRN(done); }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place]);
  const card = useAnimatedStyle(() => {
    const a = fromSV.value;
    if (!a) return { opacity: t.value, transform: [{ scale: 0.92 + 0.08 * t.value }] };
    const s = a.width / cardW, k = 1 - t.value;
    return { opacity: 0.5 + 0.5 * t.value, transform: [{ translateX: (a.x - 14) * k }, { translateY: (a.y - top) * k }, { scale: s + (1 - s) * t.value }] };
  });
  const dim = useAnimatedStyle(() => ({ opacity: t.value }));
  if (!shown) return null;
  const id = appleId(shown.id);
  const line = stripMarkers(shown.one_liner || shown.description || "").split(/(?<=[.!?])\s/)[0] || shown.category;
  const label = distanceLabel(distance);
  return (
    <View style={[StyleSheet.absoluteFill, { zIndex: 30 }]} pointerEvents={place ? "auto" : "none"}>
      <Animated.View style={[StyleSheet.absoluteFill, dim]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close street view">
          <BlurView intensity={8} tint="default" style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(28,27,25,0.28)" }]} />
        </Pressable>
      </Animated.View>
      <Animated.View style={[st.card, { top, width: cardW, transformOrigin: "0% 0%" }, card]} accessibilityViewIsModal>
        <View style={st.view} onTouchStart={() => setTouched(true)}>
          <LookAroundView style={StyleSheet.absoluteFill} placeId={id} latitude={shown.lat} longitude={shown.lng} attempt={attempt}
            onLookAroundState={(e) => setState(e.nativeEvent)} accessibilityLabel={`Look Around at ${shown.name}. Tap to look around in full screen.`} />
          {state.state !== "ready" && (
            <View style={StyleSheet.absoluteFill} pointerEvents={state.state === "error" ? "auto" : "none"}>
              <PlacePhoto place={shown} style={StyleSheet.absoluteFill} />
              <View style={st.stateWrap}>
                {state.state === "loading" && <Text style={st.pill}>Loading Look Around…</Text>}
                {state.state === "unavailable" && <Text style={st.pill}>No Look Around here</Text>}
                {state.state === "error" && (
                  <Pressable accessibilityRole="button" onPress={() => { setState({ state: "loading" }); setAttempt((n) => n + 1); }}>
                    <Text style={st.pill}>{"Couldn't load Look Around · Try again"}</Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}
          {state.state === "ready" && !touched && <Text pointerEvents="none" style={[st.pill, st.hint]}>Tap to look around</Text>}
        </View>
        <Text style={st.title}>{shown.name}</Text>
        <Text style={st.meta}>{label && <Text style={st.metaB}>{label}  </Text>}{line}</Text>
        <Pressable accessibilityRole="link" accessibilityLabel={`Open ${shown.name} in Apple Maps`} hitSlop={6}
          onPress={() => { void Haptics.selectionAsync(); void openInMaps({ placeId: id, lat: shown.lat, lng: shown.lng, name: shown.name }); }}
          style={({ pressed }) => [st.maps, pressed && { opacity: 0.6 }]}>
          <MaterialCommunityIcons name="map-outline" size={17} color={C.ink} />
          <Text style={st.mapsT}>Open in Apple Maps</Text>
          <MaterialCommunityIcons name="arrow-top-right" size={15} color={C.gray} />
        </Pressable>
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close street view" style={st.close} hitSlop={6}>
          <BlurView intensity={30} tint="light" style={st.glass}><MaterialCommunityIcons name="close" size={20} color={C.ink} /></BlurView>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const st = StyleSheet.create({
  column: { position: "absolute", right: 0, bottom: 0, width: COLUMN_W, backgroundColor: C.bg, borderLeftWidth: StyleSheet.hairlineWidth * 2, borderLeftColor: C.line, zIndex: 20 },
  columnIn: { paddingTop: 8, paddingRight: 12, paddingBottom: 40, paddingLeft: 10 },
  cell: { marginBottom: 20 },
  photo: { width: "100%", height: 86, borderRadius: 14, overflow: "hidden", backgroundColor: "#D9D6CF" },
  noPhoto: { alignItems: "center", justifyContent: "center", backgroundColor: "#E4E1DA" },
  chip: { position: "absolute", left: 6, bottom: 6, fontSize: 10.5, fontWeight: "700", color: C.ink, backgroundColor: "rgba(255,255,255,0.92)", paddingHorizontal: 5, paddingVertical: 3, borderRadius: 5, overflow: "hidden" },
  name: { marginTop: 8, marginHorizontal: 1, fontFamily: F.reader, fontSize: 16, lineHeight: 19.2, color: C.ink },
  empty: { fontSize: 13, color: C.gray, paddingTop: 12 },
  card: { position: "absolute", left: 14, backgroundColor: C.bg, borderRadius: 30, paddingTop: 10, paddingHorizontal: 10, paddingBottom: 18,
    shadowColor: "#281E14", shadowOpacity: 0.35, shadowRadius: 30, shadowOffset: { width: 0, height: 24 } },
  view: { height: 300, borderRadius: 22, overflow: "hidden", backgroundColor: "#D9D6CF" },
  stateWrap: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "flex-end", paddingBottom: 12 },
  pill: { fontSize: 12, fontWeight: "600", color: "#fff", backgroundColor: "rgba(0,0,0,0.42)", paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, overflow: "hidden" },
  hint: { position: "absolute", top: 12, alignSelf: "center" }, // Apple's Maps and Look Around marks sit along the bottom
  title: { marginTop: 14, marginHorizontal: 10, marginBottom: 2, fontFamily: F.reader, fontSize: 28, lineHeight: 31, color: C.ink },
  meta: { marginTop: 4, marginHorizontal: 10, fontSize: 15, lineHeight: 20, color: C.gray },
  metaB: { color: C.ink, fontWeight: "600" },
  maps: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 7, marginTop: 14, marginHorizontal: 10, paddingVertical: 9,
    paddingHorizontal: 14, borderRadius: 999, backgroundColor: "rgba(28,27,25,0.06)" },
  mapsT: { fontSize: 15, fontWeight: "600", color: C.ink },
  close: { position: "absolute", top: 20, right: 20, zIndex: 2 },
  glass: { width: 42, height: 42, borderRadius: 21, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.72)" },
});
