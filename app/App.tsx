import * as Device from "expo-device";
import { Newsreader_400Regular, Newsreader_600SemiBold, useFonts } from "@expo-google-fonts/newsreader";
import { LibreCaslonText_400Regular } from "@expo-google-fonts/libre-caslon-text";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StatusBar } from "expo-status-bar";
import { StrictMode, useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DevSheet, TOP_BAR, TopBar } from "./src/components/Chrome";
import { SunPlayer } from "./src/components/SunPlayer";
import { Waiting } from "./src/reader/Waiting";
import { onFix, onPace, paceRates, startGps, stopGps } from "./src/lib/location";
import { createNativeAudioOutput, withMutedOutput } from "./src/lib/audioOutput";
import { appStateChanged, initNarrator, narrateFor, setLevel, setRouteRequester } from "./src/lib/narrator";
import { levelFix, startLevel, stopLevel } from "./src/lib/levelSensor";
import { recordDiagnostic } from "./src/lib/diagnostics";

import { connect, disconnect, getState, handleFix, requestRoute, setFixSendMs, useStore } from "./src/lib/store";
import { useTheme } from "./src/theme";
import { applySavedAppearance } from "./src/lib/appearance";
applySavedAppearance();
setRouteRequester(requestRoute);

export default function App() {
  return (
    <StrictMode>
      <AppRoot />
    </StrictMode>
  );
}

function AppRoot() {
  // Nothing is drawn until the faces are in. Text laid out in the fallback face kept that layout after the real one
  // arrived: the reader's street views sat where the narrower system text had put them (over the words), and some
  // paragraphs stayed in the system face. If the fonts fail, the whole app uses the system face from the start.
  const [fontsLoaded, fontError] = useFonts({ Newsreader_400Regular, Newsreader_600SemiBold, LibreCaslonText_400Regular });
  const { C } = useTheme();
  if (!fontsLoaded && !fontError) return <View style={{ flex: 1, backgroundColor: C.bg }} />;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="auto" />
        <Main />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Main() {
  const [dev, setDev] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const { C } = useTheme();

  // whether there is a fix, not the fix itself: the page doesn't re-render as you move (only the map's dot does)
  const hasFix = useStore((s) => !!s.fix);
  const conn = useStore((s) => s.conn);
  const guide = useStore((s) => (s.tileId ? s.tiles[s.tileId]?.guide : undefined));

  useEffect(() => {
    const outputFactory = __DEV__ && !Device.isDevice
      ? withMutedOutput(createNativeAudioOutput)
      : createNativeAudioOutput;
    const stopNarrator = initNarrator(outputFactory);
    void startLevel(setLevel);
    connect();
    setFixSendMs(paceRates().sendFixMs);
    const unPace = onPace(() => setFixSendMs(paceRates().sendFixMs)); // a bike reports its position more often
    const unsubscribe = onFix((f) => {
      if (!handleFix(f)) return;
      const st = getState();
      levelFix(f, st.tileId ?? "");
      narrateFor(f, st.tileId ? st.tiles[st.tileId]?.guide : undefined);
    });
    // Back from the background: the socket may have been cut while suspended, so it is reopened, and the narrator checks
    // its voice and story. Only after a real trip to the background: Control Center, notifications and Face ID flick
    // the app through "inactive", and reconnecting on each of those dropped the socket every few seconds.
    let wasBackground = AppState.currentState === "background";
    const subscription = AppState.addEventListener("change", (state) => {
      appStateChanged(state);
      if (state === "background") wasBackground = true;
      if (state === "active" && wasBackground) { wasBackground = false; disconnect(); connect(); }
    });
    return () => { stopNarrator(); unPace(); unsubscribe(); subscription.remove(); disconnect(); stopLevel(); };
  }, []);

  // when a guide arrives for the block you're in, check narration again (you may already be next to something)
  useEffect(() => { narrateFor(getState().fix, guide); }, [guide]);

  useEffect(() => {
    let cancelled = false;
    startGps()
      .then((e) => { if (!cancelled) setGpsError(e); })
      .catch((e) => { if (!cancelled) setGpsError(String(e)); });
    return () => { cancelled = true; void stopGps(); };
  }, []);

  // No usable fix for a while: say so, and start the GPS again (it can go quiet while you stand still).
  const roughAcc = useStore((s) => s.roughAcc);
  const [slowFix, setSlowFix] = useState(0); // how many times the GPS was restarted for want of a fix
  useEffect(() => {
    if (hasFix) return;
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      recordDiagnostic("gps.no_fix", { restarts: slowFix + 1, roughAcc: getState().roughAcc ?? null });
      setSlowFix((n) => n + 1);
      void stopGps()
        .then(() => (cancelled ? null : startGps()))
        .then((e) => { if (!cancelled && e) setGpsError(e); });
    }, 15_000);
    return () => { cancelled = true; clearTimeout(t); };
  }, [hasFix, slowFix]);

  // no story yet: the reader's page says what it's waiting for (a location, this block's guide, the first place)
  const offline = conn !== "open";
  const [title, body] = gpsError ? ["Location is off.", gpsError]
    : !hasFix ? ["Finding where you are…", roughAcc ? `Your location is only accurate to about ${roughAcc} m so far. Open sky helps.`
      : slowFix ? "Still no location from the phone. If this lasts, check Location Services for Realtime Tours in Settings." : null]
    : !guide ? (offline ? ["Reconnecting to Mac…", null] : ["Reading up on this block…", "Usually a few seconds."])
    : ["Ready when you are.", `Start walking. Lantern begins a story at the first place worth telling you about.${offline ? " Offline, using the saved guide." : ""}`];

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <Waiting title={title} body={body} showServerSetup={hasFix && !guide && conn === "closed"} />
      <TopBar onDev={() => setDev(true)} />
      <SunPlayer onDev={TOP_BAR ? () => setDev(true) : undefined} />
      <DevSheet visible={dev} onClose={() => setDev(false)} />
    </View>
  );
}
