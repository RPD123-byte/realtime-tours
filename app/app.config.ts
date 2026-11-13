/// <reference types="node" />
import type { ExpoConfig } from "expo/config";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Server URL + token: env vars win (use them for EAS builds), else read the local server/.env for dev.
function serverEnv() {
  const p = join(__dirname, "..", "server", ".env");
  if (!existsSync(p)) return {} as Record<string, string>;
  return Object.fromEntries(readFileSync(p, "utf8").split("\n").filter((l: string) => l.includes("=")).map((l: string) => l.split("=", 2) as [string, string]));
}
const env = serverEnv();

const config: ExpoConfig = {
  name: "Realtime Tours",
  slug: "realtime-tours",
  owner: "rpd123byte",
  version: "0.1.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "light",
  ios: {
    bundleIdentifier: "com.realtimetours.app",
    supportsTablet: false,
    infoPlist: {
      NSLocationWhenInUseUsageDescription: "Realtime Tours uses your location to show and narrate the places around you as you walk.",
      NSLocationAlwaysAndWhenInUseUsageDescription: "Allow background location so the guide keeps narrating while your phone is in your pocket.",
      UIBackgroundModes: ["location", "audio"],
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: "com.realtimetours.app",
    adaptiveIcon: {
      backgroundColor: "#FAF8F4",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    permissions: ["ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "ACCESS_BACKGROUND_LOCATION", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_LOCATION"],
    // react-native-maps on Android needs a Google Maps SDK key (iOS uses Apple Maps, no key)
    config: process.env.GOOGLE_MAPS_ANDROID_KEY ? { googleMaps: { apiKey: process.env.GOOGLE_MAPS_ANDROID_KEY } } : undefined,
  },
  plugins: [
    "expo-image",
    "expo-sqlite",
    "expo-font",
    "expo-asset",
    "expo-audio",
    [
      "expo-location",
      {
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      },
    ],
  ],
  extra: {
    serverUrl: process.env.TOURS_URL || `ws://localhost:${env.PORT || 8787}/ws`,
    token: process.env.TOURS_TOKEN || env.TOURS_TOKEN || "",
    startSim: process.env.START_SIM === "1",
    placeProvider: process.env.PLACE_PROVIDER || "apple", // places adapter: "apple" | "osm" (shared/providers.ts)
    eas: { projectId: "eac235c8-2fd8-487e-9aa9-a80f6001bf49" },
  },
};

export default config;
