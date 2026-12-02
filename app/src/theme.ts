import { useColorScheme } from "react-native";
import type { Icon } from "../shared/types";

/**
 * Two palettes, light and dark (warm charcoal, picked in the "Lantern After Dark" design page). The app follows the
 * phone's appearance setting: components read the live palette through useTheme()/useStyles(); C and R below stay
 * the light values for anything that runs outside a component.
 */
const LIGHT_C = {
  bg: "#FAF8F4", // warm off-white (Monogram)
  card: "#FFFFFF",
  ink: "#1C1B19",
  gray: "#77736B",
  faint: "#A9A49A",
  line: "#E9E5DD",
  glass: "rgba(255,255,255,0.72)",
  navy: "#101634", // player (Autio)
  accent: "#F08A24",
  highlight: "#FCEFA1",
  onInk: "#FFFFFF", // text on an ink-filled chip
  hair: "rgba(0,0,0,0.06)", // hairline round glass buttons
  photo: "#D9D6CF", // where a photo will be
  chip: "rgba(28,27,25,0.06)", // a quiet filled button
  topTint: "rgba(250,248,244,0.72)", // over the blur under the status bar
};
type Palette = typeof LIGHT_C;
const DARK_C: Palette = {
  bg: "#1B1A18", // warm charcoal: hue 30, tint 7%, lightness 10%
  card: "#262421",
  ink: "#E9E8E7",
  gray: "#9B9997",
  faint: "#696663",
  line: "#312E2B",
  glass: "rgba(52,48,44,0.62)",
  navy: "#101634",
  accent: "#F08A24",
  highlight: "#FCEFA1",
  onInk: "#1B1A18",
  hair: "rgba(255,255,255,0.08)",
  photo: "#37332F",
  chip: "rgba(255,255,255,0.08)",
  topTint: "rgba(27,26,24,0.72)",
};

/** The reader's colours: the sentence being said, paragraphs already heard, her shadow. */
const LIGHT_R = { hl: "#FFF3C4", read: "#9C978E", ground: "#D9D6CF", shadow: "rgba(70,45,25,0.18)" };
const DARK_R: typeof LIGHT_R = {
  hl: "rgba(249,204,52,0.21)", // the app's yellow #F9CC34 as a wash (the page's "Yellow wash" at 50%)
  read: "#7B7874", ground: "#312E2B", shadow: "rgba(0,0,0,0.35)",
};

export type Theme = { dark: boolean; C: Palette; R: typeof LIGHT_R; blur: "light" | "dark" };
const LIGHT: Theme = { dark: false, C: LIGHT_C, R: LIGHT_R, blur: "light" };
const DARK: Theme = { dark: true, C: DARK_C, R: DARK_R, blur: "dark" };

/** The palette for the phone's current appearance (light or dark), re-rendering when it changes. */
export function useTheme(): Theme {
  return useColorScheme() === "dark" ? DARK : LIGHT;
}

const made = new WeakMap<object, Map<Theme, unknown>>();
/** A component's styles for the current palette: `make` runs once per palette and is shared by every instance. */
export function useStyles<T>(make: (t: Theme) => T): T {
  const t = useTheme();
  let m = made.get(make);
  if (!m) made.set(make, (m = new Map()));
  if (!m.has(t)) m.set(t, make(t));
  return m.get(t) as T;
}

/** Newsreader, the guidebook face used for everything a walker reads (loaded in App.tsx). Small UI labels stay in the system sans. */
export const F = {
  regular: "Newsreader_400Regular",
  semibold: "Newsreader_600SemiBold",
  /** the reader's story text (Libre Caslon Text, as in the reader design) */
  reader: "LibreCaslonText_400Regular",
};


export const S = { gutter: 20, radius: 22 };

/**
 * The reader's rhythm, worked from the type up on a 4-point grid. Libre Caslon at 25 is 30.75 tall (ascent + descent);
 * with the highlight's 3 above and below a highlighted line is a box about 37 tall.
 * - line, 56: leaves 19 between one line's box and the next. Box to gap is about 1.9 : 1, close to the golden ratio
 *   (1.618), where 52 gave 2.4 : 1 and felt cramped.
 * - thumbRow, 84: a line holding a street view (66 tall) is the picture plus one gap, so the picture has the same room
 *   above and below as one line of text has from the next.
 * - para, 32: the step between paragraphs is the line gap times the golden ratio (19 × 1.618 ≈ 31, on the grid 32),
 *   so a new paragraph reads as a clear step without breaking the column.
 */
export const READER = { size: 25, line: 56, thumbRow: 84, thumbH: 66, thumbW: 124, para: 32 };

export const ICON: Record<Icon, string> = {
  castle: "castle", tower: "chess-rook", anchor: "anchor", museum: "bank", church: "church", park: "tree",
  food: "silverware-fork-knife", coffee: "coffee", bar: "glass-mug-variant", art: "palette", shop: "shopping",
  monument: "pillar", statue: "human-male", square: "map-marker-radius", library: "library", theatre: "drama-masks", pin: "map-marker",
};
