// Inline reading icons (Microsoft Fluent Emoji 3D, MIT licence; files in app/assets/icons/<id>.png).
// Claude wraps the words an icon illustrates, [[coffee:coffee stop]], in any language (older guides: [[id]] before the
// word). English drafts fall back to the trigger words below.

/** Wrapped form [[id:words]] (1, 2) or the older [[id]] before a word (3). */
export const MARKER = /\[\[([a-z]+):([^\]]+)\]\]|\[\[([a-z]+)\]\]\s?/g;
/** Text for speaking or plain display: wrapped words stay, markers go. */
export const stripMarkers = (t: string) => t.replace(MARKER, (_m, _id, words) => words ?? "");
export const ICONS = {
  church: { fluent: "Church", words: ["church", "churches", "cathedral", "chapel", "monastery", "abbey", "parish"] },
  tower: { fluent: "Tokyo tower", words: ["tower", "towers", "spire", "steeple"] },
  castle: { fluent: "Castle", words: ["castle", "fortress", "citadel", "ramparts"] },
  palace: { fluent: "Classical building", words: ["palace", "parliament", "museum", "museums", "courthouse", "university"] },
  crown: { fluent: "Crown", words: ["king", "queen", "royal", "royals", "crown", "monarch", "christian iv"] },
  scroll: { fluent: "Scroll", words: ["history", "historic", "medieval", "century", "centuries"] },
  art: { fluent: "Artist palette", words: ["art", "artist", "artists", "painting", "paintings", "gallery", "design"] },
  frame: { fluent: "Framed picture", words: ["exhibition", "exhibitions", "collection"] },
  statue: { fluent: "Moai", words: ["statue", "sculpture", "monument", "memorial"] },
  theatre: { fluent: "Performing arts", words: ["theatre", "theater", "opera", "stage", "play"] },
  music: { fluent: "Musical notes", words: ["music", "concert", "concerts", "jazz", "band", "organ", "songs"] },
  books: { fluent: "Books", words: ["library", "books", "bookshop", "bookstore", "students", "student", "writer"] },
  telescope: { fluent: "Telescope", words: ["observatory", "astronomy", "astronomer", "telescope", "stars"] },
  park: { fluent: "Deciduous tree", words: ["park", "garden", "gardens", "trees", "lawn"] },
  flower: { fluent: "Tulip", words: ["flowers", "flower", "roses", "botanical"] },
  fountain: { fluent: "Fountain", words: ["fountain", "square", "plaza"] },
  water: { fluent: "Water wave", words: ["canal", "harbour", "harbor", "lake", "sea", "waterfront"] },
  boat: { fluent: "Sailboat", words: ["boat", "boats", "ship", "ships", "sailing", "ferry"] },
  bridge: { fluent: "Bridge at night", words: ["bridge", "bridges"] },
  coffee: { fluent: "Hot beverage", words: ["coffee", "café", "cafe", "espresso", "tea"] },
  pastry: { fluent: "Croissant", words: ["bakery", "pastry", "pastries", "cake", "cakes", "cinnamon"] },
  bread: { fluent: "Bread", words: ["bread", "sourdough", "smørrebrød"] },
  food: { fluent: "Fork and knife with plate", words: ["restaurant", "restaurants", "dinner", "lunch", "dishes", "menu", "kitchen"] },
  pizza: { fluent: "Pizza", words: ["pizza", "italian", "pasta"] },
  icecream: { fluent: "Soft ice cream", words: ["ice cream", "gelato"] },
  beer: { fluent: "Beer mug", words: ["beer", "pub", "brewery", "bodega"] },
  wine: { fluent: "Wine glass", words: ["wine", "winebar"] },
  cocktail: { fluent: "Cocktail glass", words: ["cocktail", "cocktails", "bar", "bars"] },
  shopping: { fluent: "Shopping bags", words: ["shop", "shops", "shopping", "boutique", "store", "stores"] },
  fashion: { fluent: "Dress", words: ["fashion", "clothing", "clothes", "vintage", "secondhand"] },
  gift: { fluent: "Wrapped gift", words: ["gift", "gifts", "souvenir", "souvenirs", "toys"] },
  money: { fluent: "Money bag", words: ["bank", "merchant", "merchants", "trade", "wealthy"] },
  bike: { fluent: "Bicycle", words: ["bike", "bikes", "bicycle", "bicycles", "cyclists"] },
  train: { fluent: "Station", words: ["station", "metro", "train", "trains", "railway"] },
  clock: { fluent: "Mantelpiece clock", words: ["clock", "hours", "opening hours"] },
  candle: { fluent: "Candle", words: ["candle", "candles", "hygge"] },
  fire: { fluent: "Fire", words: ["fire", "fires", "burned", "blaze"] },
  ghost: { fluent: "Ghost", words: ["ghost", "ghosts", "haunted"] },
  key: { fluent: "Old key", words: ["secret", "hidden", "key"] },
  star: { fluent: "Glowing star", words: ["famous", "landmark", "highlight", "must-see"] },
  heart: { fluent: "Red heart", words: ["love", "favourite", "favorite", "beloved"] },
  sun: { fluent: "Sun", words: ["sunny", "summer", "sunset", "view", "views"] },
  moon: { fluent: "Crescent moon", words: ["night", "evening", "nightlife"] },
  horse: { fluent: "Horse", words: ["horse", "horses", "guards", "soldiers", "barracks"] },
} as const;
export type IconId = keyof typeof ICONS;
export const ICON_IDS = Object.keys(ICONS) as IconId[];
export const isIconId = (s: string): s is IconId => s in ICONS;
