/**
 * Places in the reader: a place's photo, and the Look Around card a street view opens (Apple's own street view of the
 * place, to drag around in).
 */
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Image, Pressable, StyleSheet, Text, View, type ImageStyle, type LayoutRectangle, type StyleProp } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { LookAroundView, openInMaps, type LookAroundState } from "../../modules/look-around";
import { distanceM } from "../../shared/geo";
import type { GuidePlace } from "../../shared/types";
import { useServerUrl } from "../lib/serverUrl";
import { lookAroundUrl, useStore } from "../lib/store";
import { F, ICON, useStyles, useTheme, type Theme } from "../theme";
import { appleId, distanceLabel } from "./nearby";

type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

/** A real photo of the place: its Look Around snapshot (made by the Mac), else its first photo, else its icon. */
export function PlacePhoto({ place, style }: { place: GuidePlace; style?: StyleProp<ImageStyle> }) {
  useServerUrl();
  const url = lookAroundUrl(place.id) ?? place.images[0]?.url;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = !url || failedUrl === url;
  const st = useStyles(make);
  const { C } = useTheme();
  if (failed) {
    return (
      <View style={[style, st.noPhoto]}>
        <MaterialCommunityIcons name={(ICON[place.icon] ?? "map-marker") as IconName} size={22} color={C.faint} />
      </View>
    );
  }
  return <Image key={place.id} source={{ uri: url }} style={style} resizeMode="cover" onError={() => setFailedUrl(url)} />;
}

/** Apple Look Around of one place, in a card over the story. Opens out of what you tapped and folds back into it. */
export function LookAroundCard({ place, from, top, width, onClose, reduce }: {
  place: GuidePlace | null; from: LayoutRectangle | null; top: number; width: number; onClose: () => void; reduce: boolean;
}) {
  const [shown, setShown] = useState<GuidePlace | null>(place);
  const st = useStyles(make);
  const t = useSharedValue(0); // 0: at the thumbnail, 1: open
  const fromSV = useSharedValue<LayoutRectangle | null>(from);
  const cardEnv = useRef({ place, shown, reduce, from });
  useEffect(() => { cardEnv.current = { place, shown, reduce, from }; }, [place, shown, reduce, from]);
  const cardW = width - 28;
  if (place && place.id !== shown?.id) setShown(place);
  useEffect(() => {
    let cancelled = false;
    const { shown: curShown, reduce: curReduce, from: curFrom } = cardEnv.current;
    if (place) {
      fromSV.set(curFrom);
      t.set(0);
      t.set(curReduce ? 1 : withTiming(1, { duration: 460, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }));
    } else if (curShown) {
      const done = () => { if (!cancelled && !cardEnv.current.place) setShown(null); };
      if (curReduce) { t.set(0); done(); return; }
      t.set(withTiming(0, { duration: 360, easing: Easing.bezier(0.4, 0, 0.2, 1) }, (ok) => { if (ok) scheduleOnRN(done); }));
    }
    return () => { cancelled = true; cancelAnimation(t); };
  }, [place, fromSV, t]);
  const card = useAnimatedStyle(() => {
    const a = fromSV.value;
    if (!a) return { opacity: t.value, transform: [{ scale: 0.92 + 0.08 * t.value }] };
    const s = a.width / cardW, k = 1 - t.value;
    return { opacity: 0.5 + 0.5 * t.value, transform: [{ translateX: (a.x - 14) * k }, { translateY: (a.y - top) * k }, { scale: s + (1 - s) * t.value }] };
  }, [cardW, top]);
  const dim = useAnimatedStyle(() => ({ opacity: t.value }), []);
  if (!shown) return null;
  return (
    <View style={[StyleSheet.absoluteFill, { zIndex: 30 }]} pointerEvents={place ? "auto" : "none"}>
      <Animated.View style={[StyleSheet.absoluteFill, dim]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close street view">
          <BlurView intensity={8} tint="default" style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(28,27,25,0.28)" }]} />
        </Pressable>
      </Animated.View>
      <Animated.View style={[st.card, { top, width: cardW, transformOrigin: from ? "0% 0%" : "50% 50%" }, card]} accessibilityViewIsModal>
        <LookAroundBody key={shown.id} shown={shown} onClose={onClose} />
      </Animated.View>
    </View>
  );
}

function LookAroundBody({ shown, onClose }: { shown: GuidePlace; onClose: () => void }) {
  const [state, setState] = useState<LookAroundState>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [touched, setTouched] = useState(false);
  const distance = useStore((s) => (s.fix ? Math.round(distanceM(s.fix, shown) / 10) * 10 : null));
  const st = useStyles(make);
  const { C, blur } = useTheme();
  const id = appleId(shown.id);
  const line = (shown.one_liner || shown.description || "").split(/(?<=[.!?])\s/)[0] || shown.category;
  const label = distanceLabel(distance);
  return (
    <>
      <View style={st.view} onTouchStart={() => setTouched(true)}>
        <LookAroundView style={StyleSheet.absoluteFill} placeId={id} latitude={shown.lat} longitude={shown.lng} attempt={attempt}
          onLookAroundState={(e) => setState(e.nativeEvent)} accessibilityLabel={`Look Around at ${shown.name}. Tap to look around in full screen.`} />
        {state.state !== "ready" && (
          <View style={StyleSheet.absoluteFill} pointerEvents={state.state === "error" ? "auto" : "none"}>
            <PlacePhoto place={shown} style={StyleSheet.absoluteFill} />
            <View style={st.stateWrap}>
              {state.state === "loading" && <Text style={st.pill}>Loading Look Around…</Text>}
              {state.state === "unavailable" && <Text style={st.pill}>No Look Around within 300 m</Text>}
              {state.state === "error" && (
                <Pressable accessibilityRole="button" onPress={() => { setState({ state: "loading" }); setAttempt((n) => n + 1); }}>
                  <Text style={st.pill}>{"Couldn't load Look Around · Try again"}</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
        {state.state === "ready" && state.away > 0 ? (
          // no imagery at the place itself: say plainly this is the nearest street Apple has
          <Text style={[st.pill, st.hint, st.noPointer]}>{`Nearest street view · ${state.away} m away`}</Text>
        ) : state.state === "ready" && !touched && <Text style={[st.pill, st.hint, st.noPointer]}>Tap to look around</Text>}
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
        <BlurView intensity={30} tint={blur} style={st.glass}><MaterialCommunityIcons name="close" size={20} color={C.ink} /></BlurView>
      </Pressable>
    </>
  );
}

const make = ({ C }: Theme) => StyleSheet.create({
  noPhoto: { alignItems: "center", justifyContent: "center", backgroundColor: C.photo },
  card: { position: "absolute", left: 14, backgroundColor: C.bg, borderRadius: 30, paddingTop: 10, paddingHorizontal: 10, paddingBottom: 18,
    shadowColor: "#281E14", shadowOpacity: 0.35, shadowRadius: 30, shadowOffset: { width: 0, height: 24 } },
  view: { height: 300, borderRadius: 22, overflow: "hidden", backgroundColor: C.photo },
  stateWrap: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "flex-end", paddingBottom: 12 },
  pill: { fontSize: 12, fontWeight: "600", color: "#fff", backgroundColor: "rgba(0,0,0,0.42)", paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, overflow: "hidden" },
  hint: { position: "absolute", top: 12, alignSelf: "center" }, // Apple's Maps and Look Around marks sit along the bottom
  noPointer: { pointerEvents: "none" },
  title: { marginTop: 14, marginHorizontal: 10, marginBottom: 2, fontFamily: F.reader, fontSize: 28, lineHeight: 31, color: C.ink },
  meta: { marginTop: 4, marginHorizontal: 10, fontSize: 15, lineHeight: 20, color: C.gray },
  metaB: { color: C.ink, fontWeight: "600" },
  maps: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 7, marginTop: 14, marginHorizontal: 10, paddingVertical: 9,
    paddingHorizontal: 14, borderRadius: 999, backgroundColor: C.chip },
  mapsT: { fontSize: 15, fontWeight: "600", color: C.ink },
  close: { position: "absolute", top: 20, right: 20, zIndex: 2 },
  glass: { width: 42, height: 42, borderRadius: 21, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: C.glass },
});
