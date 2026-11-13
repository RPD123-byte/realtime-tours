import { Image } from "expo-image";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { lookAroundUrl } from "../lib/store";
import type { Block, GuidePlace, TileGuide } from "../../shared/types";
import { C, ICON, S } from "../theme";
import { MapBlock } from "./MapBlock";

type Props = { guide: TileGuide; onOpen: (p: GuidePlace) => void; you: { lat: number; lng: number } | null };

export function Blocks({ guide, onOpen, you }: Props) {
  const byId = new Map(guide.places.map((p) => [p.id, p]));
  return (
    <View>
      {guide.blocks.map((b, i) => (
        <BlockView key={`${guide.tile_id}:${i}`} b={b} guide={guide} byId={byId} onOpen={onOpen} you={you} />
      ))}
    </View>
  );
}

function BlockView({ b, guide, byId, onOpen, you }: { b: Block; byId: Map<string, GuidePlace> } & Props) {
  if (b.type === "lede") return <Lede text={b.text} highlight={[...b.highlight, ...guide.places.filter((p) => p.importance >= 4).map((p) => p.name)]} color={guide.theme.highlight} />;
  if (b.type === "take")
    return (
      <View style={st.section}>
        <Text style={st.h2}>{b.title}</Text>
        <Text style={st.take}>{b.text}</Text>
      </View>
    );
  const places = b.place_ids.map((id) => byId.get(id)).filter(Boolean) as GuidePlace[];
  if (b.type === "carousel") return <Carousel title={b.title} size={b.size} places={places} onOpen={onOpen} accent={guide.theme.accent} />;
  return (
    <View style={st.section}>
      <Text style={st.h2}>{b.title}</Text>
      <MapBlock places={places} accent={guide.theme.accent} you={you} onOpen={onOpen} />
    </View>
  );
}

function Lede({ text, highlight, color }: { text: string; highlight: string[]; color: string }) {
  // split text on highlighted names, longest first so "Rosenborg Castle" wins over "Rosenborg"
  const names = [...highlight].filter(Boolean).sort((a, b) => b.length - a.length);
  const parts: { t: string; hl: boolean }[] = [];
  let rest = text;
  while (rest.length) {
    let hit: { i: number; n: string } | null = null;
    const lower = rest.toLowerCase();
    for (const n of names) {
      const i = lower.indexOf(n.toLowerCase());
      if (i >= 0 && (!hit || i < hit.i)) hit = { i, n };
    }
    if (!hit) { parts.push({ t: rest, hl: false }); break; }
    if (hit.i) parts.push({ t: rest.slice(0, hit.i), hl: false });
    parts.push({ t: rest.slice(hit.i, hit.i + hit.n.length), hl: true });
    rest = rest.slice(hit.i + hit.n.length);
  }
  return (
    <Text style={st.lede}>
      {parts.map((p, i) => (p.hl ? <Text key={i} style={{ backgroundColor: color }}>{p.t}</Text> : p.t))}
    </Text>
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
            <Text style={[st.cardTitle, size === "small" && { fontSize: 17 }]} numberOfLines={1}>{p.name}</Text>
            <Text style={st.cardDesc} numberOfLines={2}>{p.one_liner}</Text>
            {size === "large" && p.tags.length > 0 && <Text style={st.cardTags} numberOfLines={1}>{p.tags.map(cap).join(" · ")}</Text>}
          </Pressable>
        )}
      />
    </View>
  );
}

const cap = (s: string) => s.replace(/^\w/, (c) => c.toUpperCase());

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
  h2: { fontSize: 25, fontWeight: "700", color: C.ink, letterSpacing: -0.4, marginBottom: 14, paddingHorizontal: S.gutter },
  lede: { fontSize: 26, lineHeight: 34, color: C.ink, letterSpacing: -0.5, paddingHorizontal: S.gutter, fontWeight: "400" },
  take: { fontSize: 18, lineHeight: 27, color: C.ink, paddingHorizontal: S.gutter },
  cardTitle: { fontSize: 19, fontWeight: "600", color: C.ink, marginTop: 12 },
  cardDesc: { fontSize: 16, lineHeight: 21, color: C.gray, marginTop: 4 },
  cardTags: { fontSize: 16, color: C.gray, marginTop: 6 },
  noPhoto: { flex: 1, alignItems: "center", justifyContent: "center" },
});
