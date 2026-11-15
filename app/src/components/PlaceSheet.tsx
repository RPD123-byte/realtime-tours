import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { GuidePlace } from "../../shared/types";
import { C, F, S } from "../theme";
import { Photo } from "./Blocks";
import { MapBlock } from "./MapBlock";

// Place sheet: hero photo, serif title, its category, map card, sources.
export function PlaceSheet({ place, accent, onClose }: { place: GuidePlace | null; accent: string; onClose: () => void }) {
  if (!place) return null;
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <ScrollView contentContainerStyle={{ paddingBottom: 60 }}>
          <Photo place={place} w="100%" h={300} radius={0} />
          <View style={st.body}>
            <Text style={st.title}>{place.name}</Text>
            <Text style={st.meta}>{place.category.toUpperCase()}</Text>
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

const st = StyleSheet.create({
  body: { paddingHorizontal: S.gutter },
  title: { marginTop: 22, fontFamily: F.semibold, fontSize: 30, lineHeight: 36, color: C.ink },
  meta: { marginTop: 10, fontSize: 13, letterSpacing: 0.8, color: C.faint },
  source: { fontSize: 14, color: C.gray, textDecorationLine: "underline", marginTop: 6 },
  credit: { fontSize: 12, color: C.faint, marginTop: 12 },
  close: { position: "absolute", top: 16, left: 16, width: 40, height: 40, borderRadius: 20, backgroundColor: C.glass, alignItems: "center", justifyContent: "center" },
});
