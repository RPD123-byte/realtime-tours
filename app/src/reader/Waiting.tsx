/**
 * Before the first story: the reader's page with nothing to read yet. What the app is waiting for (a location, the
 * block's guide, the next place) is set in the reader's type, and Lantern sits at the start of an empty ground line.
 */
import { StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LANTERN_H, LANTERN_W, LanternFigure } from "../lantern/Lantern";
import { F, READER, useStyles, type Theme } from "../theme";
import { LINE_INSET } from "./GroundLine";
import { useAppActive } from "./Reader";

export function Waiting({ title, body, active = true }: {
  title: string; body?: string | null; active?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const { height: H } = useWindowDimensions();
  const reduce = useReducedMotion();
  const appActive = useAppActive();
  const small = H < 750;
  const st = useStyles(make);
  const base = Math.max(insets.bottom, 12) - 34; // same geometry as the reader's ground line
  return (
    <View style={[StyleSheet.absoluteFill, st.page]}>
      <View style={{ paddingTop: insets.top + (small ? 64 : 66), paddingHorizontal: 24 }}>
        <Text style={[st.p, small && st.pSmall]} accessibilityLiveRegion="polite">{title}</Text>
        {body ? <Text style={[st.p, small && st.pSmall, st.read]} accessibilityLiveRegion="polite">{body}</Text> : null}
      </View>
      <View pointerEvents="none" style={[st.track, { left: LINE_INSET, right: LINE_INSET, bottom: 62 + base }]} />
      <View pointerEvents="none" style={[st.at, { left: LINE_INSET - LANTERN_W / 2, bottom: 61.2 + base }]}>
        <View style={st.shadow} />
        <LanternFigure mode="stand" active={active && appActive} still={reduce} />
      </View>
    </View>
  );
}

const make = ({ C, R }: Theme) => StyleSheet.create({
  page: { backgroundColor: C.bg },
  p: { fontFamily: F.reader, fontSize: READER.size, lineHeight: READER.line, letterSpacing: -0.08, color: C.ink, marginBottom: READER.para },
  pSmall: { fontSize: 19, lineHeight: 40, marginBottom: 16 },
  read: { color: R.read },
  track: { position: "absolute", height: 2, borderRadius: 2, backgroundColor: C.line },
  at: { position: "absolute", width: LANTERN_W, height: LANTERN_H },
  shadow: { position: "absolute", left: LANTERN_W / 2 - 22, bottom: -1, width: 36, height: 6, borderRadius: 3, backgroundColor: R.shadow },
});
