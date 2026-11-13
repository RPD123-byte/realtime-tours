import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { mapDocument } from "./mapDocument";
import MapView, { Marker, PROVIDER_DEFAULT } from "react-native-maps";
import type { GuidePlace } from "../../shared/types";
import { C, ICON, S } from "../theme";

export type MapProps = { places: GuidePlace[]; accent: string; you: { lat: number; lng: number } | null; onOpen: (p: GuidePlace) => void; height?: number; inset?: boolean };

export function MapBlock({ places, accent, you, onOpen, height = 320, inset = true }: MapProps) {
  const region = useMemo(() => {
    const pts = [...places.map((p) => ({ lat: p.lat, lng: p.lng })), ...(you ? [you] : [])];
    if (!pts.length) return undefined;
    const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
    const pad = 0.0012;
    return {
      latitude: (Math.min(...lats) + Math.max(...lats)) / 2,
      longitude: (Math.min(...lngs) + Math.max(...lngs)) / 2,
      latitudeDelta: Math.max(0.0035, Math.max(...lats) - Math.min(...lats) + pad * 2),
      longitudeDelta: Math.max(0.0035, Math.max(...lngs) - Math.min(...lngs) + pad * 3),
    };
  }, [places, you]);

  if (Platform.OS === "android") return <OsmMap places={places} accent={accent} you={you} onOpen={onOpen} height={height} inset={inset} />;

  return <AppleMap places={places} accent={accent} you={you} onOpen={onOpen} height={height} inset={inset} region={region} />;
}

type Region = { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number };
type Group = { key: string; lat: number; lng: number; places: GuidePlace[] };
const BUBBLE_FRACTION = 1 / 8;    // pins closer than ~1/7 of the map's width or height merge, roughly a bubble's size
const LIST_BELOW_DELTA = 0.0011; // at street-level zoom, a bubble lists its places instead of zooming further

/** Overlapping pins (often dozens of listings at one street address) merge into count bubbles so every place stays tappable. */
function groupPlaces(places: GuidePlace[], r: Region | undefined): Group[] {
  const dLat = (r?.latitudeDelta ?? 0.0035) * BUBBLE_FRACTION, dLng = (r?.longitudeDelta ?? 0.006) * BUBBLE_FRACTION;
  const groups: (Group & { sLat: number; sLng: number })[] = [];
  for (const p of [...places].sort((a, b) => b.importance - a.importance)) {
    const g = groups.find((g) => Math.abs(g.lat - p.lat) < dLat && Math.abs(g.lng - p.lng) < dLng);
    if (!g) { groups.push({ key: p.id, lat: p.lat, lng: p.lng, places: [p], sLat: p.lat, sLng: p.lng }); continue; }
    g.places.push(p); g.sLat += p.lat; g.sLng += p.lng;
    g.lat = g.sLat / g.places.length; g.lng = g.sLng / g.places.length;
  }
  return groups.map(({ sLat, sLng, ...g }) => ({ ...g, key: g.places.length === 1 ? g.key : `g:${g.key}:${g.places.length}` }));
}

function AppleMap({ places, accent, you, onOpen, height, inset, region }: MapProps & { region?: Region }) {
  const map = useRef<MapView>(null);
  const [view, setView] = useState<Region | undefined>(region);
  const [list, setList] = useState<GuidePlace[] | null>(null);
  const groups = useMemo(() => groupPlaces(places, view), [places, view]);
  const labelled = new Set(places.filter((p, i) => places.length <= 4 || i < 4 || p.importance >= 4).map((p) => p.id));

  const pressGroup = (g: Group) => {
    if (g.places.length === 1) return onOpen(g.places[0]);
    const lats = g.places.map((p) => p.lat), lngs = g.places.map((p) => p.lng);
    const spread = Math.max(Math.max(...lats) - Math.min(...lats), (Math.max(...lngs) - Math.min(...lngs)) * 0.56);
    const d = view?.latitudeDelta ?? 0.0035;
    // small groups, already zoomed in, or too tight to split by zooming (same address): show the list
    if (g.places.length <= 6 || d <= LIST_BELOW_DELTA * 1.5 || spread * 2.5 < LIST_BELOW_DELTA) return setList(g.places);
    const next = Math.max(LIST_BELOW_DELTA * 0.9, Math.min(d / 3, spread * 2.5));
    map.current?.animateToRegion({ latitude: g.lat, longitude: g.lng, latitudeDelta: next, longitudeDelta: next * 1.8 }, 350);
  };

  return (
    <View style={[{ height, overflow: "hidden" }, inset && { marginHorizontal: S.gutter, borderRadius: S.radius }]}>
      {/* Apple's own POIs are hidden: they look tappable but never open our sheet, and they cover our pins. */}
      <MapView ref={map} provider={PROVIDER_DEFAULT} key={places.length ? `${places[0].lat.toFixed(3)},${places[0].lng.toFixed(3)}` : "none"}
        style={StyleSheet.absoluteFill} initialRegion={region} region={inset ? undefined : region} showsPointsOfInterests={false}
        pitchEnabled={false} toolbarEnabled={false} onRegionChangeComplete={(r) => setView(r)} onPress={() => setList(null)}>
        {groups.map((g) => {
          if (g.places.length > 1) return (
            <Marker key={g.key} coordinate={{ latitude: g.lat, longitude: g.lng }} onPress={(e) => { e.stopPropagation(); pressGroup(g); }}
              anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false} zIndex={5}>
              <View style={[st.pin, st.cluster, { backgroundColor: accent }]}>
                <Text style={st.count}>{g.places.length}</Text>
              </View>
            </Marker>
          );
          const p = g.places[0], withLabel = labelled.has(p.id);
          return (
            <Marker key={g.key} coordinate={{ latitude: p.lat, longitude: p.lng }} onPress={(e) => { e.stopPropagation(); onOpen(p); }}
              anchor={{ x: 0.5, y: withLabel ? 0.33 : 0.5 }} tracksViewChanges={false} zIndex={p.importance}>
              <View style={withLabel ? st.pinWrap : null}>
                <View style={[st.pin, { backgroundColor: accent }]}>
                  <MaterialCommunityIcons name={ICON[p.icon] as any} size={17} color="#fff" />
                </View>
                {withLabel && <Text style={st.pinLabel} numberOfLines={1}>{p.name}</Text>}
              </View>
            </Marker>
          );
        })}
        {you && (
          <Marker coordinate={{ latitude: you.lat, longitude: you.lng }} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false} zIndex={10}>
            <View style={st.youHalo}><View style={st.you} /></View>
          </Marker>
        )}
      </MapView>
      {list && (
        <View style={st.list}>
          <View style={st.listHead}>
            <Text style={st.listTitle}>{list.length} places here</Text>
            <Pressable onPress={() => setList(null)} hitSlop={12} accessibilityLabel="Close list">
              <MaterialCommunityIcons name="close" size={20} color={C.ink} />
            </Pressable>
          </View>
          <ScrollView>
            {list.map((p) => (
              <Pressable key={p.id} onPress={() => { setList(null); onOpen(p); }} style={({ pressed }) => [st.row, pressed && { backgroundColor: C.line }]}>
                <MaterialCommunityIcons name={ICON[p.icon] as any} size={18} color={accent} />
                <Text style={st.rowName} numberOfLines={1}>{p.name}</Text>
                <Text style={st.rowKind} numberOfLines={1}>{p.category}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  pinWrap: { alignItems: "center", width: 110 },
  cluster: { width: 38, height: 38, borderRadius: 19 },
  count: { color: "#fff", fontWeight: "800", fontSize: 14 },
  list: { position: "absolute", left: 10, right: 10, bottom: 10, maxHeight: "72%", backgroundColor: C.bg, borderRadius: 14,
    shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, paddingBottom: 6 },
  listHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, paddingVertical: 10 },
  listTitle: { fontSize: 13, fontWeight: "700", letterSpacing: 0.6, color: C.gray, textTransform: "uppercase" },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  rowName: { flex: 1, fontSize: 16, fontWeight: "600", color: C.ink },
  rowKind: { maxWidth: 110, fontSize: 13, color: C.faint },
  pin: {
    width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center",
    borderWidth: 2, borderColor: "#fff", shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 4, shadowOffset: { width: 0, height: 2 },
  },
  pinLabel: {
    marginTop: 3, fontSize: 12, fontWeight: "600", color: C.ink,
    textShadowColor: "rgba(255,255,255,0.95)", textShadowRadius: 3, textShadowOffset: { width: 0, height: 0 },
  },
  youHalo: { width: 26, height: 26, borderRadius: 13, backgroundColor: "rgba(10,132,255,0.2)", alignItems: "center", justifyContent: "center" },
  you: { width: 14, height: 14, borderRadius: 7, backgroundColor: "#0A84FF", borderWidth: 2.5, borderColor: "#fff" },
});

function OsmMap({ places, accent, you, onOpen, height, inset }: MapProps) {
  const web = useRef<WebView<object>>(null);
  const serializedPlaces = JSON.stringify(places.map(({ id, name, lat, lng }) => ({ id, name, lat, lng })));
  const html = useMemo(() => mapDocument(JSON.parse(serializedPlaces), accent, null), [serializedPlaces, accent]);
  const update = () => web.current?.injectJavaScript(`window.updateYou?.(${JSON.stringify(you)});true;`);
  useEffect(() => { web.current?.injectJavaScript(`window.updateYou?.(${JSON.stringify(you)});true;`); }, [you]);
  return <View style={[{ height, overflow: "hidden" }, inset && { marginHorizontal: S.gutter, borderRadius: S.radius }]}>
    <WebView<object> ref={web} source={{ html, baseUrl: "https://www.openstreetmap.org" }}
      style={StyleSheet.absoluteFill} originWhitelist={["*"]} scrollEnabled={false}
      onLoadEnd={update} applicationNameForUserAgent="RealtimeTours/0.1"
      onShouldStartLoadWithRequest={(request) => {
        if (request.url === "about:blank" || request.url.replace(/\/$/, "") === "https://www.openstreetmap.org") return true;
        if (request.navigationType === "click" && request.url.startsWith("https://www.openstreetmap.org/")) void Linking.openURL(request.url);
        return false;
      }}
      onMessage={(event) => {
        try {
          const { id } = JSON.parse(event.nativeEvent.data);
          const place = places.find((p) => p.id === id);
          if (place) onOpen(place);
        } catch { /* ignore messages without a known place */ }
      }} />
  </View>;
}
