/**
 * Lantern, the reader's guide: the rig from the "Lantern, Rigged" artifact (src/lantern/lanternSource.ts, copied from
 * experimentation/story-design/lantern-rig/lantern.js by scripts/lantern-source.ts), drawn in a transparent web view so
 * she looks exactly as designed: traced robe and hood, halftone shading, IK legs, swinging lantern, scarf in the wind.
 * Paused she sits on the ground holding her feet, the lantern set down beside her (the bike lying behind her if you
 * were cycling). No touch handling here: the reader's ground line wraps her.
 */
import { useEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import type { Mode } from "../sprinter/rig";
import { LANTERN_JS } from "./lanternSource";

/** The rig's pose for each of the reader's states. */
const POSE: Record<Mode, string> = { stand: "sit", sprint: "walk", bike: "bike", bikeStill: "sitBike", held: "held", back: "back" };

// The rig's units: her hips stand at x 272, the ground is y 660 and she is ~630 tall to the top of the pom-pom.
// The web view shows x -120..580, y -60..668: room for the bike lying behind her, the lantern's glow and the scarf.
const VB = { x: -120, y: -60, w: 700, h: 728 }, CENTRE_X = 272, GROUND_Y = 660;
/** Her touch box on the line: she stands this tall (points), centred, her feet on its bottom edge. */
export const LANTERN_H = 76;
const K = LANTERN_H / 630;
export const LANTERN_W = 60;

function page(mode: string) {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden;-webkit-user-select:none}svg{position:absolute;inset:0;width:100%;height:100%}</style></head>
<body><svg id="s"></svg><script>${LANTERN_JS.replace(/<\/script/gi, "<\\/script")}
var rig = LanternRig.create(document.getElementById('s'), { mode: ${JSON.stringify(mode)} });
document.getElementById('s').setAttribute('viewBox', '${VB.x} ${VB.y} ${VB.w} ${VB.h}');
window.lanternApply = function (o) {
  rig.set({ mode: o.mode });
  if (o.running) LanternRig.run(true); else { LanternRig.run(false); LanternRig.settle(); }
};
</script></body></html>`;
}

export type LanternProps = { mode: Mode; active: boolean; still?: boolean };

/** The figure, LANTERN_W × LANTERN_H points; her drawing reaches past that box (bike, scarf, glow) without clipping. */
export function LanternFigure({ mode, active, still = false }: LanternProps) {
  const web = useRef<WebView<object>>(null);
  const loaded = useRef(false);
  const pose = POSE[mode];
  const running = active && !still;
  // the page is built once, in the first pose; later changes are sent to it
  const html = useMemo(() => page(pose), []); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef({ mode: pose, running });
  const send = () => { if (loaded.current) web.current?.injectJavaScript(`window.lanternApply(${JSON.stringify(latest.current)});true;`); };
  useEffect(() => { latest.current = { mode: pose, running }; send(); }, [pose, running]);

  const w = VB.w * K, h = VB.h * K;
  return (
    <View pointerEvents="none" style={{ width: LANTERN_W, height: LANTERN_H, overflow: "visible" }}>
      <View style={{ position: "absolute", left: LANTERN_W / 2 - (CENTRE_X - VB.x) * K, top: LANTERN_H - (GROUND_Y - VB.y) * K, width: w, height: h }}>
        <WebView<object> ref={web} source={{ html }} originWhitelist={["*"]} onLoadEnd={() => { loaded.current = true; send(); }}
          style={{ flex: 1, backgroundColor: "transparent" }} containerStyle={{ backgroundColor: "transparent" }}
          scrollEnabled={false} bounces={false} showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}
          automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never" javaScriptEnabled
          allowsLinkPreview={false} textInteractionEnabled={false} cacheEnabled={false} />
      </View>
    </View>
  );
}
