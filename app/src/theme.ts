import type { Icon } from "../shared/types";

export const C = {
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
};

/** Newsreader, the guidebook face used for everything a walker reads (loaded in App.tsx). Small UI labels stay in the system sans. */
export const F = {
  regular: "Newsreader_400Regular",
  semibold: "Newsreader_600SemiBold",
  /** the reader's story text (Libre Caslon Text, as in the reader design) */
  reader: "LibreCaslonText_400Regular",
};

/** The reader's colours: the sentence being said, and paragraphs already heard. */
export const R = { hl: "#FFF3C4", read: "#9C978E", ground: "#D9D6CF", shadow: "rgba(70,45,25,0.18)" };

export const S = { gutter: 20, radius: 22 };

export const ICON: Record<Icon, string> = {
  castle: "castle", tower: "chess-rook", anchor: "anchor", museum: "bank", church: "church", park: "tree",
  food: "silverware-fork-knife", coffee: "coffee", bar: "glass-mug-variant", art: "palette", shop: "shopping",
  monument: "pillar", statue: "human-male", square: "map-marker-radius", library: "library", theatre: "drama-masks", pin: "map-marker",
};
