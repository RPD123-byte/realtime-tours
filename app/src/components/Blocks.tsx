import { Image } from "expo-image";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { memo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { lookAroundUrl } from "../lib/store";
import type { Block, GuidePlace, TileGuide } from "../../shared/types";
import { C, F, ICON, S } from "../theme";
import { MapBlock } from "./MapBlock";
import { RichText, stripIcons } from "./RichText";

type Props = { guide: TileGuide; onOpen: (p: GuidePlace) => void };

/** The guide's page. It changes with the guide, not with your position (only the map's own dot follows the GPS). */
export const Blocks = memo(function Blocks({ guide, onOpen }: Props) {
  const byId = new Map(guide.places.map((p) => [p.id, p]));
  return (
    <View>
      {guide.blocks.map((b, i) => (
        <BlockView key={`${guide.tile_id}:${i}`} b={b} guide={guide} byId={byId} onOpen={onOpen} />
      ))}
    </View>
  );
});

function BlockView({ b, guide, byId, onOpen }: { b: Block; byId: Map<string, GuidePlace> } & Props) {
  if (b.type === "lede") {
    const highlight = [...b.highlight, ...guide.places.filter((p) => p.importance >= 4).map((p) => p.name)];
    return <RichText text={b.text} style={st.lede} size={26} accent={guide.theme.accent} maxIcons={3} places={guide.places}
      highlight={highlight} highlightStyle={{ backgroundColor: guide.theme.highlight }} />;
  }
  if (!("place_ids" in b)) return null; // older guides' "take" section is no longer shown
  const places = b.place_ids.map((id) => byId.get(id)).filter(Boolean) as GuidePlace[];
  if (b.type === "carousel") return <Carousel title={b.title} size={b.size} places={places} onOpen={onOpen} accent={guide.theme.accent} />;
  return (
    <View style={st.section}>
      <Text style={st.h2}>{b.title}</Text>
      <MapBlock places={places} accent={guide.theme.accent} showYou onOpen={onOpen} />
    </View>
  );
}

function Carousel({ title, size, places, onOpen, accent }: { title: string; size: "large" | "small"; places: GuidePlace[]; onOpen: (p: GuidePlace) => void; accent: string }) {
  const { width } = useWindowDimensions();
  const w = size === "large" ? Math.min(width * 0.68, 330) : Math.min(width * 0.44, 210);
  const h = size === "large" ? w * 0.68 : w * 0.78;
  return (
    <View style={st.section}>
      <Text style={st.h2}>{title}</Text>
      <FlatList
        horizontal
        data={places}
        keyExtractor={(p) => p.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: S.gutter, gap: 14 }}
        snapToInterval={w + 14}
        decelerationRate="fast"
        renderItem={({ item: p }) => (
          <Pressable onPress={() => onOpen(p)} style={({ pressed }) => [{ width: w, opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.985 : 1 }] }]}>
            <Photo place={p} w={w} h={h} accent={accent} />
            <Text style={[st.cardTitle, size === "small" && { fontSize: 18 }]} numberOfLines={1}>{p.name}</Text>
            {describes(p) && <Text style={st.cardDesc} numberOfLines={2}>{stripIcons(p.one_liner)}</Text>}
          </Pressable>
        )}
      />
    </View>
  );
}

/** A one-liner worth showing: a real description ("square in Copenhagen"), not just the category ("Restaurant", "Place"). */
const describes = (p: { one_liner: string; tags: string[] }) => {
  const t = stripIcons(p.one_liner).trim().toLowerCase();
  return t.split(/\s+/).length > 2 && !p.tags.some((g) => g.toLowerCase() === t);
};

export function Photo({ place, w, h, radius = S.radius, accent = C.accent }: { place: GuidePlace; w: number | "100%"; h: number; radius?: number; accent?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const candidate = place.images[0]?.url ?? lookAroundUrl(place.id);
  const img = candidate && candidate !== failed ? candidate : undefined;
  return (
    <View style={{ width: w, height: h, borderRadius: radius, overflow: "hidden", backgroundColor: img ? "#ECE7DE" : accent + "1F" }}>
      {img ? (
        <Image source={{ uri: img, headers: { "User-Agent": "realtime-tours/0.1" } }} style={{ flex: 1 }} contentFit="cover" transition={250}
          recyclingKey={img} cachePolicy="disk" onError={() => setFailed(img)} />
      ) : (
        <View style={st.noPhoto}>
          <MaterialCommunityIcons name={ICON[place.icon] as any} size={44} color={accent} style={{ opacity: 0.75 }} />
        </View>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  section: { marginTop: 34 },
  lede: { fontFamily: F.regular, fontSize: 27, lineHeight: 35, color: C.ink, letterSpacing: -0.3, paddingHorizontal: S.gutter },
  h2: { fontFamily: F.semibold, fontSize: 26, color: C.ink, letterSpacing: -0.3, marginBottom: 14, paddingHorizontal: S.gutter },
  cardTitle: { fontFamily: F.semibold, fontSize: 20, color: C.ink, marginTop: 12 },
  cardDesc: { fontFamily: F.regular, fontSize: 17, lineHeight: 22, color: C.gray, marginTop: 4 },
  noPhoto: { flex: 1, alignItems: "center", justifyContent: "center" },
});
