import { requireOptionalNativeModule } from "expo";
import { Linking } from "react-native";

export { LookAroundView, type LookAroundState, type LookAroundViewProps } from "./src/LookAroundView";

const native = requireOptionalNativeModule<{
  openInMaps(placeId: string | null, latitude: number, longitude: number, name: string): Promise<boolean>;
}>("LookAround");

/** Open a place in the Apple Maps app: its place card by Apple Maps id, or a pin with its name at its coordinate. */
export async function openInMaps(place: { placeId?: string | null; lat: number; lng: number; name: string }): Promise<void> {
  try {
    if (native && await native.openInMaps(place.placeId ?? null, place.lat, place.lng, place.name)) return;
  } catch { /* falls back to the URL below */ }
  await Linking.openURL(`maps://?q=${encodeURIComponent(place.name)}&ll=${place.lat},${place.lng}`);
}
