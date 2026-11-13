import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { GuidePlace } from "../../shared/types";
import { playPlace, togglePause, useNarrator } from "../lib/narrator";
import { C, S, serif } from "../theme";
import { Photo } from "./Blocks";
import { MapBlock } from "./MapBlock";

// Autio-style story sheet: hero photo, serif title with a round play button beside it, quiet metadata, map card.
export function PlaceSheet({ place, accent, onClose }: { place: GuidePlace | null; accent: string; onClose: () => void }) {
  const n = useNarrator();
  if (!place) return null;
  const playing = n.now?.key === `place:${place.id}`;
  const meta = [place.category, place.time_needed_min ? `${place.time_needed_min} min` : null, place.best_time].filter(Boolean).join("  ·  ");
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <ScrollView contentContainerStyle={{ paddingBottom: 60 }}>
          <Photo place={place} w="100%" h={300} radius={0} />
          <View style={st.body}>
            <View style={st.titleRow}>
              <Text style={st.title}>{place.name}</Text>
              <Pressable
                accessibilityLabel={playing && !n.paused ? "Pause narration" : "Play narration"}
                onPress={() => (playing ? togglePause() : playPlace(place))}
                style={({ pressed }) => [st.play, pressed && { transform: [{ scale: 0.94 }] }]}
              >
                <MaterialCommunityIcons name={playing && !n.paused ? "pause" : "play"} size={28} color={C.navy} />
              </Pressable>
            </View>
            <Text style={st.meta}>{meta.toUpperCase()}</Text>
            {/* The main text is exactly what the narrator speaks; the written facts sit underneath. */}
            {place.tier === "lazy" && place.unresearched
              ? <Text style={st.writing}>WRITING MORE ABOUT THIS PLACE…</Text> : null}
            <Text style={st.desc}>{place.narration || place.description}</Text>
            {place.narration && place.description && place.description !== place.narration
              ? <Fact label="Details" text={place.description} /> : null}
            {place.why_stop ? <Fact label="Why stop" text={place.why_stop} /> : null}
            {place.fun_fact ? <Fact label="Fun fact" text={place.fun_fact} /> : null}
          </View>
          <View style={{ marginTop: 28 }}>
            <MapBlock places={[place]} accent={accent} you={null} onOpen={() => {}} height={180} />
          </View>
          <View style={[st.body, { marginTop: 18 }]}>
            {place.sources.map((u) => (
              <Pressable key={u} onPress={() => Linking.openURL(u)}>
                <Text style={st.source} numberOfLines={1}>{u.replace(/^https?:\/\/(www\.)?/, "")}</Text>
              </Pressable>
            ))}
            {place.images[0]?.credit ? <Text style={st.credit}>Photo: {place.images[0].credit}</Text> : null}
          </View>
        </ScrollView>
        <Pressable onPress={onClose} accessibilityLabel="Close" style={st.close}>
          <MaterialCommunityIcons name="close" size={22} color={C.ink} />
        </Pressable>
      </View>
    </Modal>
  );
}

function Fact({ label, text }: { label: string; text: string }) {
  return (
    <View style={{ marginTop: 18 }}>
      <Text style={st.factLabel}>{label}</Text>
      <Text style={st.fact}>{text}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  body: { paddingHorizontal: S.gutter },
  titleRow: { flexDirection: "row", alignItems: "flex-start", marginTop: 22, gap: 14 },
  title: { flex: 1, fontFamily: serif, fontSize: 30, lineHeight: 36, fontWeight: "700", color: C.navy },
  play: { width: 54, height: 54, borderRadius: 27, borderWidth: 1.5, borderColor: C.navy, alignItems: "center", justifyContent: "center", paddingLeft: 2 },
  writing: { marginTop: 14, fontSize: 12, letterSpacing: 1, fontWeight: "600", color: C.faint },
  meta: { marginTop: 10, fontSize: 13, letterSpacing: 0.8, color: C.faint },
  desc: { marginTop: 16, fontSize: 18, lineHeight: 27, color: C.ink },
  factLabel: { fontSize: 13, fontWeight: "700", letterSpacing: 0.6, color: C.gray, textTransform: "uppercase" },
  fact: { marginTop: 4, fontSize: 17, lineHeight: 25, color: C.ink },
  source: { fontSize: 14, color: C.gray, textDecorationLine: "underline", marginTop: 6 },
  credit: { fontSize: 12, color: C.faint, marginTop: 12 },
  close: { position: "absolute", top: 16, left: 16, width: 40, height: 40, borderRadius: 20, backgroundColor: C.glass, alignItems: "center", justifyContent: "center" },
});
