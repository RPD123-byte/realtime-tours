/// <reference types="node" />
import type { ExpoConfig } from "expo/config";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Server URL: TOURS_URL env var wins, else this Mac's live Tailscale MagicDNS hostname (when HTTPS certs are enabled),
// else localhost for local simulator development. At runtime the app also auto-discovers `realtime-tours` on Tailscale.
function serverEnv() {
  const p = join(__dirname, "..", "server", ".env");
  if (!existsSync(p)) return {} as Record<string, string>;
  return Object.fromEntries(readFileSync(p, "utf8").split("\n").filter((l: string) => l.includes("=")).map((l: string) => l.split("=", 2) as [string, string]));
}
function tailscaleWsUrl(): string | null {
  try {
    const out = execFileSync("tailscale", ["status", "--json"], { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] });
    const status = JSON.parse(out) as { BackendState?: string; CertDomains?: string[]; Self?: { DNSName?: string } };
    const dns = status.Self?.DNSName?.replace(/\.$/, "");
    if (status.BackendState === "Running" && dns && status.CertDomains?.length) return `wss://${dns}/ws`;
  } catch { /* Tailscale CLI not installed or not running on build host */ }
  return null;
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
    "expo-image",
    "expo-sqlite",
    "expo-font",
    "expo-asset",
    "expo-audio",
    // Kokoro voice: on-device model runtime, model downloads, and raw audio playback
    "react-native-blob-util",
    "@kesha-antonov/react-native-background-downloader",
    "react-native-audio-api",
    ["expo-build-properties", { ios: { deploymentTarget: "17.0" } }], // react-native-executorch needs iOS 17
    [
      "expo-location",
      {
        isIosBackgroundLocationEnabled: true,
      },
    ],
  ],
  extra: {
    serverUrl: process.env.TOURS_URL || tailscaleWsUrl() || `ws://localhost:${env.PORT || 8787}/ws`,
    startSim: process.env.START_SIM === "1",
    placeProvider: process.env.PLACE_PROVIDER || "apple", // places adapter: "apple" | "osm" (shared/providers.ts)
    eas: { projectId: "eac235c8-2fd8-487e-9aa9-a80f6001bf49" },
  },
};

export default config;
