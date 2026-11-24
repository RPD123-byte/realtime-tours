import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { recordDiagnostic } from "./diagnostics";
import { COPENHAGEN_ROUTE, pointAlong, type Fix } from "../../shared/geo";

type FixListener = (f: Fix) => void;
const listeners = new Set<FixListener>();
// The foreground watcher and the background task both deliver while the app is open: each fix came twice, and the
// whole fix path (store, research plan, narrator) ran twice. The second copy (same time and place) is dropped, but
// only once the first really reached someone. Build 22 also dropped it when the first had arrived before anything
// was listening (at launch), so a phone standing still never got a fix: the watcher waits for 5 m of movement.
let lastDelivered: Fix | null = null;
let latest: Fix | null = null; // the newest fix, handed to anyone who starts listening later
let firstFixAt = 0, gpsStartedAt = 0;
const emit = (f: Fix) => {
  if (lastDelivered && lastDelivered.ts === f.ts && lastDelivered.lat === f.lat && lastDelivered.lng === f.lng) return;
  if (!latest || f.ts >= latest.ts) latest = f;
  if (!firstFixAt && gpsStartedAt) { firstFixAt = Date.now(); recordDiagnostic("gps.first_fix", { ms: firstFixAt - gpsStartedAt, acc: f.acc, listeners: listeners.size }); }
  if (!listeners.size) return; // kept in `latest`; not marked delivered
  lastDelivered = f;
  listeners.forEach((l) => l(f));
};
export function onFix(l: FixListener) {
  listeners.add(l);
  const f = latest;
  if (f) queueMicrotask(() => { if (listeners.has(l)) { lastDelivered = f; l(f); } });
  return () => { listeners.delete(l); };
}

// ---------------------------------------------------------------- compass (for "to your left" while standing still)
let compass: number | null = null;
let compassSub: Location.LocationSubscription | null = null;
export const getCompassHeading = () => compass;

async function startCompass() {
  if (compassSub) return;
  compassSub = await Location.watchHeadingAsync((h) => {
    const v = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
    // accuracy is a calibration level (0–3) or, on some devices, an error in degrees: keep level ≥ 2 or error ≤ 30°
    const ok = h.accuracy == null || (h.accuracy >= 2 && h.accuracy <= 30);
    compass = v >= 0 && ok ? v : null;
  }).catch(() => null);
}
function stopCompass() {
  compassSub?.remove();
  compassSub = null;
  compass = null;
}

// ---------------------------------------------------------------- real GPS (works in background too)
const TASK = "tours-location";
let backgroundFixes = 0;
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({ data, error }) => {
  if (error) { recordDiagnostic("gps.background_error", { error: String(error.message ?? error).slice(0, 200) }); return; }
  if (!data) return;
  if (++backgroundFixes % 30 === 1) recordDiagnostic("gps.background_fix", { count: backgroundFixes, batch: data.locations.length });
  for (const l of data.locations) {
    emit({
      lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy,
      heading: l.coords.heading, speed: l.coords.speed, ts: l.timestamp,
        alt: l.coords.altitude, altAcc: l.coords.altitudeAccuracy,
    });
  }
});

const toFix = (l: Location.LocationObject): Fix => ({ lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy,
  heading: l.coords.heading, speed: l.coords.speed, ts: l.timestamp, alt: l.coords.altitude, altAcc: l.coords.altitudeAccuracy });
let foregroundSub: Location.LocationSubscription | null = null;
let gpsGeneration = 0;
let gpsWork: Promise<unknown> = Promise.resolve();

export function startGps(): Promise<string | null> {
  const generation = ++gpsGeneration;
  const work = gpsWork.then(async () => {
    foregroundSub?.remove();
    foregroundSub = null;
    const fg = await Location.requestForegroundPermissionsAsync();
    if (generation !== gpsGeneration) return null;
    recordDiagnostic("gps.start", { foreground: fg.status });
    if (fg.status !== "granted") return "Location permission was denied. Turn it on in Settings, or use the simulated walk.";
    gpsStartedAt = Date.now(); firstFixAt = 0;
    lastDelivered = null; // a restarted watcher re-reports the last position: that one must get through
    await startCompass().catch((e) => recordDiagnostic("gps.compass_failed", { error: String(e).slice(0, 200) }));
    const sub = await Location.watchPositionAsync({
      accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 5, timeInterval: 2000,
    }, (l) => {
      if (generation !== gpsGeneration) return;
      emit({ lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy,
        heading: l.coords.heading, speed: l.coords.speed, ts: l.timestamp,
        alt: l.coords.altitude, altAcc: l.coords.altitudeAccuracy });
    });
    if (generation !== gpsGeneration) { sub.remove(); return null; }
    foregroundSub = sub;
    // Standing still, the watcher may say nothing until you move 5 m: start from where the phone last knew it was,
    // then ask once for where it is now.
    const seed = (get: () => Promise<Location.LocationObject | null>, what: string) => {
      try {
        void get().then((l) => { if (l && generation === gpsGeneration) emit(toFix(l)); })
          .catch((e) => recordDiagnostic("gps.seed_failed", { what, error: String(e).slice(0, 200) }));
      } catch (e) { recordDiagnostic("gps.seed_failed", { what, error: String(e).slice(0, 200) }); }
    };
    seed(() => Location.getLastKnownPositionAsync({ maxAge: 120_000 }), "last_known");
    seed(() => Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), "current");
    // Foreground updates already work. Background access is optional and unavailable in Expo Go.
    try {
      if (!await TaskManager.isAvailableAsync()) return null;
      const bg = await Location.requestBackgroundPermissionsAsync();
      // "While Using" only: iOS suspends the app soon after it leaves the screen once no audio plays, so the tour stops
      // following you between passages. Logged so a report can tell this apart from a narrator fault.
      recordDiagnostic("gps.permissions", { foreground: fg.status, background: bg.status });
      if (generation !== gpsGeneration || bg.status !== "granted") return null;
      if (!await Location.hasStartedLocationUpdatesAsync(TASK)) {
        await Location.startLocationUpdatesAsync(TASK, {
          accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 5, timeInterval: 2000,
          activityType: Location.ActivityType.Fitness, pausesUpdatesAutomatically: false,
          showsBackgroundLocationIndicator: true,
          foregroundService: { notificationTitle: "Realtime Tours", notificationBody: "Narrating the places around you" },
        });
      }
      recordDiagnostic("gps.background_started", { running: await Location.hasStartedLocationUpdatesAsync(TASK) });
    } catch (e) { recordDiagnostic("gps.background_unavailable", { error: String(e).slice(0, 200) }); } // the foreground watcher stays
    return null;
  });
  gpsWork = work.catch(() => {});
  return work;
}

export function stopGps() {
  ++gpsGeneration;
  foregroundSub?.remove();
  foregroundSub = null;
  stopCompass();
  const work = gpsWork.then(async () => {
    if (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(TASK);
    stopCompass();
  });
  gpsWork = work.catch(() => {});
  return work;
}

// ---------------------------------------------------------------- simulated walk (stub event stream)
let simTimer: ReturnType<typeof setInterval> | null = null;
let simWalked = 0;
export const WALK_MPS = 1.4;

export function startSim(speed: number, onDone?: () => void) {
  stopSim();
  const tickMs = 1000;
  const step = () => {
    const { pos, heading, done } = pointAlong(COPENHAGEN_ROUTE, simWalked);
    emit({ ...pos, acc: 6, heading, speed: WALK_MPS * speed, ts: Date.now() });
    simWalked += WALK_MPS * speed * (tickMs / 1000);
    if (done) { stopSim(); onDone?.(); }
  };
  simTimer = setInterval(step, tickMs);
  step();
}

export function stopSim() {
  if (simTimer) clearInterval(simTimer);
  simTimer = null;
}

export function resetSim() {
  simWalked = 0;
}
