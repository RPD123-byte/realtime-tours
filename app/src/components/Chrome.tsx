import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { skip, toggleMute, togglePause, useNarrator } from "../lib/narrator";
import { SERVER_URL, useStore } from "../lib/store";
import { C, S } from "../theme";

export function GlassButton({ icon, onPress, label, tint }: { icon: string; onPress: () => void; label: string; tint?: string }) {
  return (
    <Pressable accessibilityLabel={label} onPress={() => { Haptics.selectionAsync(); onPress(); }} style={({ pressed }) => [st.glassBtn, pressed && { transform: [{ scale: 0.94 }] }]}>
      <BlurView intensity={40} tint="light" style={StyleSheet.absoluteFill} />
      <MaterialCommunityIcons name={icon as any} size={22} color={tint ?? C.ink} />
    </Pressable>
  );
}

export function TopBar({ simOn, onSim, onDev }: { simOn: boolean; onSim: () => void; onDev: () => void }) {
  const insets = useSafeAreaInsets();
  const conn = useStore((s) => s.conn);
  const n = useNarrator();
  const dot = conn === "open" ? "#34C759" : conn === "connecting" ? "#FFCC00" : "#FF3B30";
  return (
    <>
    <View pointerEvents="none" style={[st.topFade, { height: insets.top + 66 }]}>
      <BlurView intensity={24} tint="light" style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(250,248,244,0.72)" }]} />
    </View>
    <View pointerEvents="box-none" style={[st.top, { top: insets.top + 6 }]}>
      <Pressable accessibilityLabel="Connection and debug" onPress={onDev} style={st.glassBtn}>
        <BlurView intensity={40} tint="light" style={StyleSheet.absoluteFill} />
        <View style={[st.dot, { backgroundColor: dot }]} />
      </Pressable>
      <View style={{ flex: 1 }} />
      <View style={st.pair}>
        <BlurView intensity={40} tint="light" style={StyleSheet.absoluteFill} />
        <Pressable accessibilityLabel={simOn ? "Stop simulated walk" : "Start simulated walk"} onPress={() => { Haptics.selectionAsync(); onSim(); }} style={st.pairBtn}>
          <MaterialCommunityIcons name={simOn ? "walk" : "crosshairs-gps"} size={22} color={simOn ? C.accent : C.ink} />
        </Pressable>
        <Pressable accessibilityLabel={n.muted ? "Unmute narration" : "Mute narration"} onPress={() => { Haptics.selectionAsync(); toggleMute(); }} style={st.pairBtn}>
          <MaterialCommunityIcons name={n.muted ? "volume-off" : "volume-high"} size={22} color={C.ink} />
        </Pressable>
      </View>
    </View>
    </>
  );
}

/** Autio-style floating player: what's being narrated, plus what's queued next. */
export function NowPlaying() {
  const insets = useSafeAreaInsets();
  const n = useNarrator();
  if (!n.now) return null;
  const next = n.queue[0];
  return (
    <View style={[st.player, { bottom: insets.bottom + 10 }]}>
      <Pressable accessibilityLabel={n.paused ? "Resume" : "Pause"} onPress={togglePause} style={st.playerBtn}>
        <MaterialCommunityIcons name={n.paused ? "play" : "pause"} size={24} color="#fff" />
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text style={st.playerTitle} numberOfLines={1}>{n.now.title}</Text>
        <Text style={st.playerSub} numberOfLines={1}>{next ? `UP NEXT · ${next.title}` : n.now.subtitle.toUpperCase()}</Text>
      </View>
      <Pressable accessibilityLabel="Skip" onPress={skip} hitSlop={10} style={{ padding: 6 }}>
        <MaterialCommunityIcons name="skip-next" size={26} color="#fff" />
      </Pressable>
    </View>
  );
}

export function DevSheet({ visible, onClose, speed, setSpeed, onRestart }: { visible: boolean; onClose: () => void; speed: number; setSpeed: (n: number) => void; onRestart: () => void }) {
  const log = useStore((s) => s.log);
  const conn = useStore((s) => s.conn);
  const tileId = useStore((s) => s.tileId);
  const tiles = useStore((s) => s.tiles);
  const known = Object.entries(tiles);
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: C.bg, padding: S.gutter }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={st.devH}>Walk & connection</Text>
          <View style={{ flex: 1 }} />
          <Pressable onPress={onClose} hitSlop={10}><Text style={{ fontSize: 17, color: C.accent, fontWeight: "600" }}>Done</Text></Pressable>
        </View>
        <Text style={st.devRow}>Server: {conn} · {SERVER_URL.replace(/^wss?:\/\//, "")}</Text>
        <Text style={st.devRow}>Current block: {tileId ?? "—"}</Text>
        <VoiceRow />
        <Text style={[st.devRow, { marginTop: 16, fontWeight: "600", color: C.ink }]}>Simulated walk speed</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
          {[1, 3, 10].map((x) => (
            <Pressable key={x} onPress={() => setSpeed(x)} style={[st.chip, speed === x && { backgroundColor: C.ink }]}>
              <Text style={{ color: speed === x ? "#fff" : C.ink, fontWeight: "600" }}>{x}×</Text>
            </Pressable>
          ))}
          <Pressable onPress={onRestart} style={st.chip}><Text style={{ color: C.ink, fontWeight: "600" }}>Restart route</Text></Pressable>
        </View>
        <Text style={[st.devRow, { marginTop: 16, fontWeight: "600", color: C.ink }]}>Blocks ({known.length})</Text>
        <ScrollView style={{ marginTop: 6 }}>
          {known.map(([id, t]) => (
            <Text key={id} style={st.mono}>
              {id === tileId ? "▶ " : "  "}{id.padEnd(12)} {t.guide ? (t.guide.draft ? "quick" : "full ") : "—    "} {t.state ?? ""}{t.guide?.generated_ms ? ` ${(t.guide.generated_ms / 1000).toFixed(1)}s` : ""}
            </Text>
          ))}
          <Text style={[st.devRow, { marginTop: 16, fontWeight: "600", color: C.ink }]}>Events</Text>
          {log.map((l, i) => <Text key={i} style={st.mono}>{l}</Text>)}
        </ScrollView>
      </View>
    </Modal>
  );
}

function VoiceRow() {
  const n = useNarrator();
  const better = n.voiceQuality !== "Premium";
  return (
    <View>
      <Text style={st.devRow}>Voice: {n.voiceName} · {n.voiceQuality}</Text>
      {better && (
        <Text style={[st.devRow, { color: C.ink }]}>
          For a more natural free voice, download one marked Premium (e.g. Serena or Jamie) in Settings › Accessibility › Spoken Content › Voices › English, then reopen the app. On Android: Settings › Text-to-speech › Google › Install voice data.
        </Text>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  topFade: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 9 },
  top: { position: "absolute", left: S.gutter, right: S.gutter, flexDirection: "row", alignItems: "center", zIndex: 10 },
  glassBtn: {
    width: 48, height: 48, borderRadius: 24, overflow: "hidden", alignItems: "center", justifyContent: "center",
    backgroundColor: C.glass, borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(0,0,0,0.08)",
  },
  pair: {
    flexDirection: "row", height: 48, borderRadius: 24, overflow: "hidden", backgroundColor: C.glass,
    borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(0,0,0,0.08)",
  },
  pairBtn: { width: 54, alignItems: "center", justifyContent: "center" },
  dot: { width: 10, height: 10, borderRadius: 5 },
  player: {
    position: "absolute", left: 14, right: 14, minHeight: 66, borderRadius: 18, backgroundColor: C.navy,
    flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 12,
    shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 6 },
  },
  playerBtn: { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.8)", alignItems: "center", justifyContent: "center" },
  playerTitle: { color: "#fff", fontSize: 17, fontWeight: "600" },
  playerSub: { color: "rgba(255,255,255,0.6)", fontSize: 12, letterSpacing: 0.6, marginTop: 2 },
  devH: { fontSize: 22, fontWeight: "700", color: C.ink },
  devRow: { fontSize: 15, color: C.gray, marginTop: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: C.line, backgroundColor: C.card },
  mono: { fontFamily: "Menlo", fontSize: 11.5, color: C.ink, marginTop: 3 },
});
