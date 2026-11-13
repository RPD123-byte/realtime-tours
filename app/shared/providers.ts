// Where a block's places come from. The app asks for one provider; the server routes discovery through that adapter.
// Adding one (e.g. Google Places) = a server adapter in server/src/providers + an entry here.
export const PROVIDERS = {
  apple: { label: "Apple Maps" },
  osm: { label: "OpenStreetMap" },
} as const;
export type ProviderId = keyof typeof PROVIDERS;
export const DEFAULT_PROVIDER: ProviderId = "apple";
export const isProvider = (v: unknown): v is ProviderId => typeof v === "string" && v in PROVIDERS;
