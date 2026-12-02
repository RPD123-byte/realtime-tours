/**
 * Lantern, the reader's guide: the rig from the "Lantern, Rigged" artifact (src/lantern/lanternSource.ts, copied from
 * app/lantern/lantern.js by scripts/lantern-source.ts), drawn in a transparent web view so
 * she looks exactly as designed. In light mode she wears the explorer outfit (the rig's default): bucket hat,
 * periwinkle shirt, yellow capris and binoculars. Walking or cycling she looks through them with both hands; dragged
 * she holds them up in her right hand; paused she sits holding her feet with them on the strap round her neck (the bike
 * lying behind her if you were cycling). In dark mode she wears her robe instead, recoloured mauve (#987284), with the
 * scarf in the app's yellow and her lantern lit while she goes, throwing a pool of light on the line under her.
 * No touch handling here: the reader's ground line wraps her.
 */
import { useEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { useTheme } from "../theme";
import { LANTERN_JS } from "./lanternSource";

/** The rig's pose for each of the reader's states. */
/** What the reader asks her to do; each is drawn as one of the rig's poses below. */
export type Mode = "stand" | "sprint" | "bike" | "bikeStill" | "held" | "back";
const POSE: Record<Mode, string> = { stand: "sit", sprint: "walk", bike: "bike", bikeStill: "sitBike", held: "held", back: "back" };

// The rig's units: her hips stand at x 272, the ground is y 660 and she is ~600 tall to the top of her hat.
// The web view shows x -120..580, y -60..708: room for the bike lying behind her, the binoculars held up and, at
// night, the pool of light under her.
const VB = { x: -120, y: -60, w: 700, h: 768 }, CENTRE_X = 272, GROUND_Y = 660;
/** Her touch box on the line: she stands this tall (points), centred, her feet on its bottom edge. */
export const LANTERN_H = 76;
const K = LANTERN_H / 600;
export const LANTERN_W = 60;

// Dark mode: the robe in mauve, its edge, shade and halftone dots worked down from it (as in the design page).
// Set before she is made: the rig builds its dot patterns once.
const NIGHT_ROBE = { robe: "#987284", robeEdge: "#866272", robeTint: "#6C4B5B", dotA: "#3A2030" };

function page(mode: string, dark: boolean) {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden;-webkit-user-select:none}svg{position:absolute;inset:0;width:100%;height:100%}</style></head>
<body><svg id="s"></svg><script>${LANTERN_JS.replace(/<\/script/gi, "<\\/script")}
${dark ? `Object.assign(LanternRig.colors, ${JSON.stringify(NIGHT_ROBE)});` : ""}
var rig = LanternRig.create(document.getElementById('s'), { mode: ${JSON.stringify(mode)}${dark ? ", outfit: 'robe', pool: true" : ""} });
document.getElementById('s').setAttribute('viewBox', '${VB.x} ${VB.y} ${VB.w} ${VB.h}');
window.lanternApply = function (o) {
  rig.set({ mode: o.mode });
  if (o.running) LanternRig.run(true); else { LanternRig.run(false); LanternRig.settle(); }
};
</script></body></html>`;
}

export type LanternProps = { mode: Mode; active: boolean; still?: boolean };

/** The figure, LANTERN_W × LANTERN_H points; her drawing reaches past that box (bike, hat brim, binoculars) without clipping. */
export function LanternFigure({ mode, active, still = false }: LanternProps) {
  const web = useRef<WebView<object>>(null);
  const loadedDark = useRef<boolean | null>(null);
  const pose = POSE[mode];
  const running = active && !still;
  const { dark } = useTheme();
  // One static HTML page per outfit; live pose/running are applied on load and on every subsequent change.
  const source = useMemo(() => ({ html: page("sit", dark) }), [dark]);
  const latest = useRef({ mode: pose, running, dark });
  const send = () => {
    const cur = latest.current;
    if (loadedDark.current === cur.dark) {
      web.current?.injectJavaScript(`window.lanternApply(${JSON.stringify({ mode: cur.mode, running: cur.running })});true;`);
    }
  };
  useEffect(() => {
    latest.current = { mode: pose, running, dark };
    send();
  }, [pose, running, dark]);

  const w = VB.w * K, h = VB.h * K;
  return (
    <View pointerEvents="none" style={{ width: LANTERN_W, height: LANTERN_H, overflow: "visible" }}>
      <View style={{ position: "absolute", left: LANTERN_W / 2 - (CENTRE_X - VB.x) * K, top: LANTERN_H - (GROUND_Y - VB.y) * K, width: w, height: h }}>
        <WebView<object> key={dark ? "dark" : "light"} ref={web} source={source} originWhitelist={["*"]}
          onLoadEnd={() => { loadedDark.current = dark; send(); }}
          style={{ flex: 1, backgroundColor: "transparent" }} containerStyle={{ backgroundColor: "transparent" }}
          scrollEnabled={false} bounces={false} showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}
          automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never" javaScriptEnabled
          allowsLinkPreview={false} textInteractionEnabled={false} cacheEnabled={false} />
      </View>
    </View>
  );
}
