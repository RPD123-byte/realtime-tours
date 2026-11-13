import Constants from "expo-constants";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Animated, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import type { GuidePlace } from "./shared/types";
import { Blocks } from "./src/components/Blocks";
import { DevSheet, NowPlaying, TopBar } from "./src/components/Chrome";
import { PlaceSheet } from "./src/components/PlaceSheet";
import { onFix, resetSim, startGps, startSim, stopGps, stopSim } from "./src/lib/location";
import { initNarrator, narrateFor } from "./src/lib/narrator";
import { connect, disconnect, getState, handleFix, researchIfLazy, useStore } from "./src/lib/store";
import { PROVIDER_LABEL } from "./src/lib/mapSource";
import { C, S } from "./src/theme";

const START_SIM = !!(Constants.expoConfig?.extra as any)?.startSim;

export default function App() {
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
    connect();
    const unsubscribe = onFix((f) => {
      if (!handleFix(f)) return;
      const st = getState();
      narrateFor(f, st.tileId ? st.tiles[st.tileId]?.guide : undefined);
    });
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") { disconnect(); connect(); }
    });
    return () => { unsubscribe(); subscription.remove(); disconnect(); void stopGps(); };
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

  const status = !guide
    ? null
    : guide.draft
      ? info?.state === "failed" ? "QUICK GUIDE"
        : info?.detail && /researched/.test(info.detail) ? `WRITING THE FULL GUIDE · ${info.detail.replace(" places researched", "").toUpperCase()} DONE`
        : "QUICK GUIDE · WRITING THE FULL ONE"
      : "UPDATED AS YOU WALK";

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 78, paddingBottom: insets.bottom + 120 }}>
        {conn !== "open" && (
          <Text style={[st.status, { marginHorizontal: S.gutter, marginBottom: 16 }]}>
            {guide ? "OFFLINE · SAVED GUIDE" : "CONNECTING TO YOUR GUIDE…"}
          </Text>
        )}
        {status && (
          <View style={st.statusRow}>
            {guide?.draft && info?.state !== "failed" ? <ActivityIndicator size="small" color={C.faint} /> : null}
            <Text style={st.status}>{PROVIDER_LABEL.toUpperCase()} · {status}</Text>
          </View>
        )}
        {guide ? (
          <Animated.View style={{ opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }}>
            <Blocks guide={guide} onOpen={(p) => { researchIfLazy(p); setOpen(p); }} you={fix} />
            <Text style={st.footer}>Places from {PROVIDER_LABEL}, facts from Wikipedia. Written by Claude.</Text>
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
      <NowPlaying />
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
  status: { fontSize: 12, letterSpacing: 1, color: C.faint, fontWeight: "600" },
  empty: { paddingHorizontal: S.gutter, marginTop: 40 },
  emptyTitle: { fontSize: 29, lineHeight: 36, color: C.ink, letterSpacing: -0.5 },
  emptyBody: { fontSize: 17, lineHeight: 25, color: C.gray, marginTop: 10 },
  footer: { fontSize: 12, color: C.faint, paddingHorizontal: S.gutter, marginTop: 40 },
});
