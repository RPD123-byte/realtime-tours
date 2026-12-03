import { useNarrator } from "../lib/narrator";
import { Reader } from "../reader/Reader";

/**
 * The player: once a story starts, the reader is the app (the story full screen, Lantern on its ground line). There is
 * no way back to the guide underneath; a finished story stays up so it can be replayed, and the next one replaces it.
 * `onDev` (dev builds) puts the walk and connection settings in the reader's free top-left corner.
 */
export function SunPlayer({ onDev }: { onDev?: () => void }) {
  const visible = useNarrator((n) => !!(n.now ?? n.last));
  return <Reader visible={visible} onDev={onDev} />;
}
