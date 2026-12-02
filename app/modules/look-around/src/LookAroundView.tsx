import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

/** `away`: metres from the place to the street view shown (0 at the place; up to 300 when Apple has none closer) */
export type LookAroundState =
  | { state: "loading" }
  | { state: "ready"; away: number }
  | { state: "unavailable" }
  | { state: "error"; message: string };
export type LookAroundViewProps = ViewProps & {
  /** the place's Apple Maps id (without the "apple:" prefix), when it has one */
  placeId?: string | null;
  latitude: number;
  longitude: number;
  /** change to try again */
  attempt?: number;
  /** walk around in it (on by default) */
  navigation?: boolean;
  onLookAroundState?: (e: { nativeEvent: LookAroundState }) => void;
};

/** Apple Look Around for one place: drag to look around, tap the road to move (iOS only). */
export const LookAroundView = requireNativeView<LookAroundViewProps>("LookAround");
