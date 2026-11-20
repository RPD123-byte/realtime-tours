import Constants from "expo-constants";
import { Newsreader_400Regular, Newsreader_600SemiBold, useFonts } from "@expo-google-fonts/newsreader";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Animated, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import type { GuidePlace } from "./shared/types";
import { Blocks } from "./src/components/Blocks";
import { DevSheet, TOP_BAR, TopBar } from "./src/components/Chrome";
import { SunPlayer } from "./src/components/SunPlayer";
import { PlaceSheet } from "./src/components/PlaceSheet";
import { onFix, resetSim, startGps, startSim, stopGps, stopSim } from "./src/lib/location";
import { initNarrator, narrateFor, setLevel, setRouteRequester, storyShown } from "./src/lib/narrator";
import { levelFix, startLevel, stopLevel } from "./src/lib/levelSensor";

import { connect, disconnect, getState, handleFix, requestRoute, useStore } from "./src/lib/store";
setRouteRequester(requestRoute);
import { PROVIDER_LABEL } from "./src/lib/mapSource";
import { C, F, S } from "./src/theme";

const START_SIM = !!(Constants.expoConfig?.extra as any)?.startSim;

export default function App() {
  useFonts({ Newsreader_400Regular, Newsreader_600SemiBold }); // text falls back to the system face until it loads
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const insets = useSafeAreaInsets();
  const [simOn, setSimOn] = useState(START_SIM);
  const [speed, setSpeed] = useState(3);
  const [dev, setDev] = useState(false);
  const [open, setOpen] = useState<GuidePlace | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const fix = useStore((s) => s.fix);
  const conn = useStore((s) => s.conn);
  const tileId = useStore((s) => s.tileId);
  const info = useStore((s) => (s.tileId ? s.tiles[s.tileId] : undefined));
  const guide = info?.guide;

  useEffect(() => {
    initNarrator();
    void startLevel(setLevel);
    connect();
    const unsubscribe = onFix((f) => {
      if (!handleFix(f)) return;
      const st = getState();
      levelFix(f, st.tileId ?? "");
      narrateFor(f, st.tileId ? st.tiles[st.tileId]?.guide : undefined);
    });
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") { disconnect(); connect(); }
    });
    return () => { unsubscribe(); subscription.remove(); disconnect(); stopLevel(); void stopGps(); };
  }, []);

  // when a guide arrives for the block you're in, check narration again (you may already be next to something)
  useEffect(() => { narrateFor(getState().fix, guide); }, [guide]);

  useEffect(() => {
    if (simOn) {
      void stopGps();
      setGpsError(null);
      startSim(speed, () => setSimOn(false));
    } else {
      stopSim();
      startGps().then(setGpsError).catch((e) => setGpsError(String(e)));
    }
    return () => { stopSim(); void stopGps(); };
  }, [simOn, speed]);

  // fade the page in whenever the block or its guide version changes
  const fade = useRef(new Animated.Value(1)).current;
  const version = `${tileId}:${guide?.draft}`;
  useEffect(() => {
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 320, useNativeDriver: true }).start();
  }, [version]);

  // the sun player: up while a story starts, tucked into a bar once you scroll
  const [playerUp, setPlayerUp] = useState(true);
  const placeNames = useMemo(() => guide?.places.map((p) => p.name) ?? [], [guide]);

  // no status line while things work; only say so when the phone has lost the server
  const status = guide && conn !== "open" ? "Offline · saved guide" : null;

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScrollView onScrollBeginDrag={() => { if (storyShown()) setPlayerUp(false); }} // scrolling tucks the sun into its bar; it never pre-collapses the next one
        contentContainerStyle={{ paddingTop: insets.top + (TOP_BAR ? 64 : 16), paddingBottom: insets.bottom + 112 }}>
        {status && (
          <View style={st.statusRow}>
            <Text style={st.status}>{status}</Text>
          </View>
        )}
        {guide ? (
          <Animated.View style={{ opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }}>
            <Blocks guide={guide} onOpen={setOpen} you={fix} />
            <Text style={st.footer}>Places from {PROVIDER_LABEL}, facts from Wikipedia. Written by Claude.{guide.area ? " Areas © OpenStreetMap contributors." : ""}</Text>
          </Animated.View>
        ) : (
          <View style={st.empty}>
            <Text style={st.emptyTitle}>{gpsError ? "Location is off" : "Finding what's around you…"}</Text>
            <Text style={st.emptyBody}>
              {gpsError ?? (fix ? (conn === "open" ? "The guide for this block is on its way. Usually a few seconds." : "Reconnecting to your Mac. Saved guides remain available while offline.") : "Waiting for your location.")}
            </Text>
          </View>
        )}
      </ScrollView>
      <TopBar simOn={simOn} onSim={() => setSimOn((v) => !v)} onDev={() => setDev(true)} />
      <SunPlayer names={placeNames} expanded={playerUp} setExpanded={setPlayerUp} />
      <PlaceSheet place={open ? guide?.places.find((p) => p.id === open.id) ?? open : null} accent={guide?.theme.accent ?? C.accent} onClose={() => setOpen(null)} />
      <DevSheet
        visible={dev}
        onClose={() => setDev(false)}
        speed={speed}
        setSpeed={(x) => { setSpeed(x); setSimOn(true); }}
        onRestart={() => { resetSim(); setSimOn(false); setTimeout(() => setSimOn(true), 50); }}
      />
    </View>
  );
}

const st = StyleSheet.create({
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: S.gutter, marginBottom: 14 },
  status: { fontSize: 15, lineHeight: 20, color: C.gray }, // same face as the body text, just smaller
  empty: { paddingHorizontal: S.gutter, marginTop: 40 },
  emptyTitle: { fontFamily: F.regular, fontSize: 29, lineHeight: 36, color: C.ink, letterSpacing: -0.3 },
  emptyBody: { fontFamily: F.regular, fontSize: 18, lineHeight: 26, color: C.gray, marginTop: 10 },
  footer: { fontSize: 12, color: C.faint, paddingHorizontal: S.gutter, marginTop: 40 },
});
