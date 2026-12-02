import { Appearance } from "react-native";
import { getSetting, setSetting } from "./cache";

/**
 * Light or dark: the phone's own setting until you choose with the button at the top left, then your choice, kept
 * across launches. It overrides the app's appearance as a whole (useColorScheme, the status bar, sheets), so every
 * screen follows it without asking. A long press on the button goes back to following the phone.
 */
const KEY = "appearance";
type Choice = "light" | "dark";

export function applySavedAppearance() {
  let v: string | null = null;
  try { v = getSetting(KEY); } catch { /* no saved choice: follow the phone */ }
  if (v === "light" || v === "dark") Appearance.setColorScheme(v);
}

export function chooseAppearance(c: Choice) {
  Appearance.setColorScheme(c);
  try { setSetting(KEY, c); } catch { /* applied for now at least */ }
}

export function followPhoneAppearance() {
  Appearance.setColorScheme("unspecified");
  try { setSetting(KEY, null); } catch { /* applied for now at least */ }
}
