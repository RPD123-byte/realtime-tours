/// <reference types="node" />
import type { ExpoConfig } from "expo/config";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Server URL fallback for simulator/local dev (physical devices auto-discover `realtime-tours` over Tailscale MagicDNS).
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
  userInterfaceStyle: "automatic", // light and dark mode follow the phone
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
  plugins: [
    "expo-sqlite",
    "expo-font",
    [
      "react-native-audio-api",
      {
        iosMicrophonePermission: "Realtime Tours uses the audio engine to play guided narration; microphone input is not used.",
      },
    ],
    [
      "expo-location",
      {
        isIosBackgroundLocationEnabled: true,
      },
    ],
  ],
  extra: {
    serverUrl: process.env.TOURS_URL || `ws://localhost:${env.PORT || 8787}/ws`,
    enableLogging: process.env.ENABLE_LOGGING === "1" || process.env.ENABLE_LOGGING === "true",
    eas: { projectId: "eac235c8-2fd8-487e-9aa9-a80f6001bf49" },
  },
};

export default config;
