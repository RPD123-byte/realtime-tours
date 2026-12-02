import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useVoiceStatus, VOICE_LABEL } from "../lib/voice";
import { pinLevel, pinnedLevel } from "../lib/levelSensor";
import { DEFAULT_TAILSCALE_HOST, getSavedServerHost, saveServerHost, useServerUrl } from "../lib/serverUrl";
import { reconnect, useStore } from "../lib/store";
import { S, useStyles, useTheme, type Theme } from "../theme";

export function GlassButton({ icon, onPress, label, tint }: { icon: string; onPress: () => void; label: string; tint?: string }) {
  const st = useStyles(make);
  const { C, blur } = useTheme();
  return (
    <Pressable accessibilityLabel={label} onPress={() => { Haptics.selectionAsync(); onPress(); }} style={({ pressed }) => [st.glassBtn, pressed && { transform: [{ scale: 0.94 }] }]}>
      <BlurView intensity={40} tint={blur} style={StyleSheet.absoluteFill} />
      <MaterialCommunityIcons name={icon as any} size={20} color={tint ?? C.ink} />
    </Pressable>
  );
}

/** Top bar: only the status-bar fade in release builds. Dev builds add the settings and simulated-walk buttons. */
export const TOP_BAR = __DEV__;
export function TopBar({ simOn, onSim, onDev }: { simOn: boolean; onSim: () => void; onDev: () => void }) {
  const insets = useSafeAreaInsets();
  const st = useStyles(make);
  const { C, blur } = useTheme();
  return (
    <>
    <View pointerEvents="none" style={[st.topFade, { height: insets.top + (TOP_BAR ? 58 : 0) }]}>
      <BlurView intensity={24} tint={blur} style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: C.topTint }]} />
    </View>
    {TOP_BAR && (
      <View pointerEvents="box-none" style={[st.top, { top: insets.top + 6 }]}>
        <GlassButton icon="dots-horizontal" label="Walk and connection settings" onPress={onDev} />
        <View style={{ flex: 1 }} />
        <GlassButton icon={simOn ? "walk" : "navigation-variant-outline"} label={simOn ? "Stop simulated walk" : "Start simulated walk"}
          onPress={onSim} tint={simOn ? C.accent : undefined} />
      </View>
    )}
    </>
  );
}

export function DevSheet({ visible, onClose, speed, setSpeed, onRestart }: { visible: boolean; onClose: () => void; speed: number; setSpeed: (n: number) => void; onRestart: () => void }) {
  const log = useStore((s) => s.log);
  const conn = useStore((s) => s.conn);
  const tileId = useStore((s) => s.tileId);
  const tiles = useStore((s) => s.tiles);
  const serverUrl = useServerUrl();
  const known = Object.entries(tiles);
  const st = useStyles(make);
  const { C } = useTheme();
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: C.bg, padding: S.gutter }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={st.devH}>Walk & connection</Text>
          <View style={{ flex: 1 }} />
          <Pressable onPress={onClose} hitSlop={10}><Text style={{ fontSize: 17, color: C.accent, fontWeight: "600" }}>Done</Text></Pressable>
        </View>
        <Text style={st.devRow}>Server: {conn} · {serverUrl.replace(/^wss?:\/\//, "")}</Text>
        <ServerRow />
        <Text style={st.devRow}>Current block: {tileId ?? "—"}</Text>
        <VoiceRow />
        {__DEV__ && <LevelRow />}
        <Text style={[st.devRow, { marginTop: 16, fontWeight: "600", color: C.ink }]}>Simulated walk speed</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
          {[1, 3, 10].map((x) => (
            <Pressable key={x} onPress={() => setSpeed(x)} style={[st.chip, speed === x && { backgroundColor: C.ink }]}>
              <Text style={{ color: speed === x ? C.onInk : C.ink, fontWeight: "600" }}>{x}×</Text>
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

/** Tailscale Mac name (e.g. "macbook-pro-5") or full wss:// URL; empty resets to automatic discovery. */
export function ServerRow({ onConnected }: { onConnected?: () => void }) {
  const [draft, setDraft] = useState(() => getSavedServerHost() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const st = useStyles(make);
  const { C } = useTheme();
  const apply = async (value: string | null) => {
    setBusy(true);
    setError(null);
    const res = await saveServerHost(value);
    setBusy(false);
    if (!res.ok) { setError(res.error ?? "Could not connect"); return; }
    if (value == null) setDraft("");
    reconnect();
    onConnected?.();
  };
  return (
    <View style={{ marginTop: 10 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <TextInput
          value={draft}
          onChangeText={(t) => { setDraft(t); setError(null); }}
          placeholder={`Tailscale Mac name (auto: ${DEFAULT_TAILSCALE_HOST})`}
          placeholderTextColor={C.gray}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={() => void apply(draft)}
          style={st.input}
        />
        <Pressable disabled={busy} onPress={() => void apply(draft)} style={[st.chip, { backgroundColor: C.ink }]}>
          <Text style={{ color: C.onInk, fontWeight: "600" }}>{busy ? "…" : "Save"}</Text>
        </Pressable>
        {!!draft && (
          <Pressable disabled={busy} onPress={() => void apply(null)} style={st.chip}>
            <Text style={{ color: C.ink, fontWeight: "600" }}>Auto</Text>
          </Pressable>
        )}
      </View>
      {error && <Text style={[st.devRow, { color: C.accent, fontSize: 13 }]}>{error}</Text>}
    </View>
  );
}

/** Dev only: the simulator has no barometer, so indoor behaviour is tested by pinning the level here. */
function LevelRow() {
  const [pin, setPin] = useState(pinnedLevel()?.level ?? "sensors");
  const choose = (v: "sensors" | "up") => { setPin(v); pinLevel(v === "up" ? { level: "up", rise: 7 } : null); };
  const st = useStyles(make);
  const { C } = useTheme();
  return (
    <View style={{ flexDirection: "row", gap: 8, marginTop: 12, alignItems: "center" }}>
      <Text style={[st.devRow, { marginTop: 0, fontWeight: "600", color: C.ink }]}>Level</Text>
      {(["sensors", "up"] as const).map((v) => (
        <Pressable key={v} onPress={() => choose(v)} style={[st.chip, pin === v && { backgroundColor: C.ink }]}>
          <Text style={{ color: pin === v ? C.onInk : C.ink, fontWeight: "600" }}>{v === "up" ? "Pretend upstairs" : "Sensors"}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function VoiceRow() {
  const v = useVoiceStatus();
  const st = useStyles(make);
  const label = v.state === "ready" ? VOICE_LABEL
    : v.state === "downloading" ? `Downloading Kokoro voice… ${Math.round(v.progress * 100)}% — narration waiting`
    : v.state === "loading" ? "Loading Kokoro voice… — narration waiting"
    : `Kokoro ${v.state === "failed" ? "failed to load — tap retry in the player" : "starting…"}`;
  return <Text style={st.devRow}>Voice: {label}</Text>;
}

const make = ({ C }: Theme) => StyleSheet.create({
  topFade: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 9 },
  top: { position: "absolute", left: S.gutter, right: S.gutter, flexDirection: "row", alignItems: "center", zIndex: 10 },
  glassBtn: {
    width: 40, height: 40, borderRadius: 20, overflow: "hidden", alignItems: "center", justifyContent: "center",
    backgroundColor: C.glass, borderWidth: StyleSheet.hairlineWidth, borderColor: C.hair,
  },
  devH: { fontSize: 22, fontWeight: "700", color: C.ink },
  devRow: { fontSize: 15, color: C.gray, marginTop: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: C.line, backgroundColor: C.card },
  input: { flex: 1, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.card, color: C.ink, fontSize: 14 },
  mono: { fontFamily: "Menlo", fontSize: 11.5, color: C.ink, marginTop: 3 },
});
