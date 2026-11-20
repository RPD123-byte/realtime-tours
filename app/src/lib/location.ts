import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { COPENHAGEN_ROUTE, pointAlong, type Fix } from "../../shared/geo";

type FixListener = (f: Fix) => void;
const listeners = new Set<FixListener>();
const emit = (f: Fix) => listeners.forEach((l) => l(f));
export function onFix(l: FixListener) {
  listeners.add(l);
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
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({ data, error }) => {
  if (error || !data) return;
  for (const l of data.locations) {
    emit({
      lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy,
      heading: l.coords.heading, speed: l.coords.speed, ts: l.timestamp,
        alt: l.coords.altitude, altAcc: l.coords.altitudeAccuracy,
    });
  }
});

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
    if (fg.status !== "granted") return "Location permission was denied. Turn it on in Settings, or use the simulated walk.";
    await startCompass();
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
    // Foreground updates already work. Background access is optional and unavailable in Expo Go.
    try {
      if (!await TaskManager.isAvailableAsync()) return null;
      const bg = await Location.requestBackgroundPermissionsAsync();
      if (generation !== gpsGeneration || bg.status !== "granted") return null;
      if (!await Location.hasStartedLocationUpdatesAsync(TASK)) {
        await Location.startLocationUpdatesAsync(TASK, {
          accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 5, timeInterval: 2000,
          activityType: Location.ActivityType.Fitness, pausesUpdatesAutomatically: false,
          showsBackgroundLocationIndicator: true,
          foregroundService: { notificationTitle: "Realtime Tours", notificationBody: "Narrating the places around you" },
        });
      }
    } catch { /* keep the foreground watcher when background access is unavailable */ }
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
