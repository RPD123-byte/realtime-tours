import Constants from "expo-constants";
import { DEFAULT_PROVIDER, isProvider, PROVIDERS, type ProviderId } from "../../shared/providers";

// Which places adapter this build asks the server for. Set PLACE_PROVIDER at build time to switch (see app.config.ts);
// the map you see (Apple Maps on iOS, Leaflet on Android) is separate and works with any provider.
const configured = (Constants.expoConfig?.extra as any)?.placeProvider;
export const MAP_SOURCE: ProviderId = isProvider(configured) ? configured : DEFAULT_PROVIDER;
export const PROVIDER_LABEL = PROVIDERS[MAP_SOURCE].label;
