import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { Pedometer } from "expo-sensors";
import { recordDiagnostic } from "./diagnostics";
import { createPaceTracker, RATES, type Pace } from "./pace";
import { TRIGGER, type Fix } from "../../shared/geo";

export type GpsStatus = { error: string | null; slowFix: boolean };
let gpsStatus: GpsStatus = { error: null, slowFix: false };
const statusSubs = new Set<() => void>();
const subscribeGpsStatus = (cb: () => void) => { statusSubs.add(cb); return () => { statusSubs.delete(cb); }; };
const getGpsStatus = () => gpsStatus;
/** Live GPS startup error and slow-fix watchdog state, owned by location.ts without React timer loops. */
export const useGpsStatus = () => useSyncExternalStore(subscribeGpsStatus, getGpsStatus);
function setGpsStatus(patch: Partial<GpsStatus>) {
  const next = { ...gpsStatus, ...patch };
  if (next.error === gpsStatus.error && next.slowFix === gpsStatus.slowFix) return;
  gpsStatus = next;
  statusSubs.forEach((f) => f());
}

const NO_FIX_MS = 15_000;
let hasUsableFix = false;
let lastRoughAcc: number | null = null;
let noFixRestarts = 0;
let noFixTimer: ReturnType<typeof setTimeout> | null = null;
function clearNoFixTimer() {
  if (noFixTimer) clearTimeout(noFixTimer);
  noFixTimer = null;
}
function isUsableFix(f: Fix): boolean {
  return Number.isFinite(f.lat) && Number.isFinite(f.lng) && Math.abs(f.lat) < 90 && Math.abs(f.lng) <= 180
    && (f.acc == null || (Number.isFinite(f.acc) && f.acc <= TRIGGER.maxAccM));
}

type FixListener = (f: Fix) => void;
const listeners = new Set<FixListener>();
// The foreground watcher and the background task can both deliver while the app is open: each fix came twice, and the
// whole fix path (store, research plan, narrator) ran twice. The second copy (same time and place) is dropped, but
// only once the first really reached someone. Build 22 also dropped it when the first had arrived before anything
// was listening (at launch), so a phone standing still never got a fix: the watcher waits for movement.
let lastDelivered: Fix | null = null;
let latest: Fix | null = null; // the newest fix, handed to anyone who starts listening later
let firstFixAt = 0, gpsStartedAt = 0;
const emit = (f: Fix) => {
  if (lastDelivered && lastDelivered.ts === f.ts && lastDelivered.lat === f.lat && lastDelivered.lng === f.lng) return;
  if (!latest || f.ts >= latest.ts) latest = f;
  if (isUsableFix(f)) {
    hasUsableFix = true;
    clearNoFixTimer();
    noFixRestarts = 0;
    setGpsStatus({ error: null, slowFix: false });
  } else if (!hasUsableFix && f.acc != null && Number.isFinite(f.acc)) {
    lastRoughAcc = Math.round(f.acc);
  }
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

// ---------------------------------------------------------------- pace: still, walking or cycling (see pace.ts)
let gpsOn = false;
let lastFixAt = 0, lastRaw: Fix | null = null;
let quietTimer: ReturnType<typeof setTimeout> | null = null;
const paceListeners = new Set<(p: Pace) => void>();
const pace = createPaceTracker((p, why) => {
  recordDiagnostic("gps.pace", { pace: p, why });
  if (__DEV__) console.log(`[gps] pace ${p} (${why})`);
  void applyPace();
  void watchSteps(p === "still");
  paceListeners.forEach((l) => l(p));
});
export const getPace = (): Pace => pace.get();
/** Rates for the current pace (GPS, barometer, position reports). */
export const paceRates = () => RATES[pace.get()];
export function onPace(l: (p: Pace) => void) { paceListeners.add(l); return () => { paceListeners.delete(l); }; }

/** A real fix from either source: feeds the pace, then the app. Standing still, rough low-power fixes only wake the GPS. */
function received(f: Fix) {
  lastFixAt = Date.now(); lastRaw = f;
  pace.fix(f, lastFixAt);
  armQuiet();
  if (pace.get() === "still") return; // a wifi fix 50 m off must not move you into the next block
  emit(f);
}
function armQuiet() {
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = gpsOn && pace.get() !== "still" ? setTimeout(() => { quietTimer = null; pace.quiet(Date.now(), lastFixAt, lastRaw); }, pace.quietMs()) : null;
}

// Standing still, the step counter (motion coprocessor, close to free) notices you walk off long before a rough fix does.
let stepSub: { remove(): void } | null = null;
async function watchSteps(on: boolean) {
  stepSub?.remove(); stepSub = null;
  if (!on || !gpsOn) return;
  try {
    if (!await Pedometer.isAvailableAsync()) return;
    if ((await Pedometer.getPermissionsAsync()).status !== "granted") return;
    if (pace.get() !== "still" || stepSub) return; // woke up meanwhile
    stepSub = Pedometer.watchStepCount(({ steps }) => pace.steps(steps));
  } catch (e) { recordDiagnostic("gps.steps_unavailable", { error: String(e).slice(0, 200) }); }
}

// ---------------------------------------------------------------- compass (for "to your left" while standing still)
// The compass says which way the phone points, which is only which way you face while you look at the screen. In a
// pocket the narrator goes by the way you walk (GPS course), so the magnetometer runs only while the app is on screen.
let compass: number | null = null;
let compassSub: Location.LocationSubscription | null = null;
export const getCompassHeading = () => compass;

async function startCompass() {
  if (compassSub || AppState.currentState === "background") return; // "unknown" at launch counts as on screen
  const sub = await Location.watchHeadingAsync((h) => {
    const v = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
    // accuracy is a calibration level (0–3) or, on some devices, an error in degrees: keep level ≥ 2 or error ≤ 30°
    const ok = h.accuracy == null || (h.accuracy >= 2 && h.accuracy <= 30);
    compass = v >= 0 && ok ? v : null;
  }).catch(() => null);
  if (!sub) return;
  if (compassSub || !gpsOn || AppState.currentState === "background") { sub.remove(); return; } // stopped meanwhile
  compassSub = sub;
}
function stopCompass() {
  compassSub?.remove();
  compassSub = null;
  compass = null;
}
let appStateSub: { remove(): void } | null = null;
function watchAppState() {
  appStateSub?.remove();
  appStateSub = AppState.addEventListener?.("change", (s) => {
    if (s === "active") {
      if (!gpsOn) return;
      pace.wake("opened"); // looking at the app: a precise fix now, not a rough one
      void startCompass().catch((e) => recordDiagnostic("gps.compass_failed", { error: String(e).slice(0, 200) }));
    } else if (s === "background") stopCompass();
  }) ?? null;
}
function stopAppState() {
  appStateSub?.remove();
  appStateSub = null;
}

// ---------------------------------------------------------------- real GPS (works in background too)
const TASK = "tours-location";
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({ data, error }) => {
  if (error) { recordDiagnostic("gps.background_error", { error: String(error.message ?? error).slice(0, 200) }); return; }
  if (!data) return;
  for (const l of data.locations) received(toFix(l));
});

const toFix = (l: Location.LocationObject): Fix => ({ lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy,
  heading: l.coords.heading, speed: l.coords.speed, ts: l.timestamp, alt: l.coords.altitude, altAcc: l.coords.altitudeAccuracy });
let foregroundSub: Location.LocationSubscription | null = null;
let backgroundTask = false; // the background task is delivering: the foreground watcher would only duplicate it
let gpsGeneration = 0;
let gpsWork: Promise<unknown> = Promise.resolve();

/**
 * GPS settings for the current pace. Never navigation mode (BestForNavigation adds sensor fusion meant for a phone
 * on a car charger). iOS doesn't pause by itself (`pausesUpdatesAutomatically` off): an automatic pause doesn't come
 * back on its own, and the tour would stop in your pocket; the still pace above is the pause.
 */
function gpsOptions() {
  const r = paceRates();
  return { accuracy: r.gps === "best" ? Location.Accuracy.Highest : Location.Accuracy.Balanced, distanceInterval: r.gpsDistanceM };
}
let applying: Promise<void> = Promise.resolve();
/** Applies the pace's settings to whatever is running. The background task is reconfigured in place (never stopped). */
function applyPace() {
  const generation = gpsGeneration;
  applying = applying.then(async () => {
    if (!gpsOn || generation !== gpsGeneration) return;
    if (backgroundTask) await startTask();
    else await startWatcher(generation);
    armQuiet();
  }).catch((e) => recordDiagnostic("gps.pace_failed", { error: String(e).slice(0, 200) }));
  return applying;
}
async function startTask() {
  // Starting a running task again only updates its settings (expo-task-manager hands the new options to the same
  // location manager): safe in the background, where a stop and start would not be.
  await Location.startLocationUpdatesAsync(TASK, {
    ...gpsOptions(), activityType: Location.ActivityType.Fitness, pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: { notificationTitle: "Realtime Tours", notificationBody: "Narrating the places around you" },
  });
}
async function startWatcher(generation: number) {
  foregroundSub?.remove();
  foregroundSub = null;
  const sub = await Location.watchPositionAsync(gpsOptions(), (l) => {
    if (generation !== gpsGeneration) return;
    received(toFix(l));
  });
  if (generation !== gpsGeneration || backgroundTask) { sub.remove(); return; }
  foregroundSub = sub;
}

function dropWatcher() { foregroundSub?.remove(); foregroundSub = null; }

function armNoFixWatchdog(generation: number) {
  clearNoFixTimer();
  if (hasUsableFix || !gpsOn || generation !== gpsGeneration) return;
  noFixTimer = setTimeout(() => {
    noFixTimer = null;
    if (hasUsableFix || !gpsOn || generation !== gpsGeneration) return;
    noFixRestarts++;
    recordDiagnostic("gps.no_fix", { restarts: noFixRestarts, roughAcc: lastRoughAcc });
    setGpsStatus({ slowFix: true });
    const stoppedGen = gpsGeneration + 1;
    void stopGps().then(() => { if (gpsGeneration === stoppedGen) return startGps(); });
  }, NO_FIX_MS);
}

export function startGps(): Promise<string | null> {
  clearNoFixTimer();
  const generation = ++gpsGeneration;
  const work = gpsWork.then(async () => {
    foregroundSub?.remove();
    foregroundSub = null;
    const fg = await Location.requestForegroundPermissionsAsync();
    if (generation !== gpsGeneration) return null;
    recordDiagnostic("gps.start", { foreground: fg.status });
    if (fg.status !== "granted") {
      recordDiagnostic("gps.permission_denied", { foreground: fg.status });
      const msg = "Location permission was denied. Turn it on in Settings.";
      setGpsStatus({ error: msg, slowFix: false });
      return msg;
    }
    setGpsStatus({ error: null });
    gpsStartedAt = Date.now(); firstFixAt = 0;
    gpsOn = true;
    watchAppState();
    pace.wake("gps started"); // a start (or restart) wants a precise fix
    lastDelivered = null; // a restarted watcher re-reports the last position: that one must get through
    await startCompass().catch((e) => recordDiagnostic("gps.compass_failed", { error: String(e).slice(0, 200) }));
    await startWatcher(generation);
    if (generation !== gpsGeneration) return null;
    armQuiet();
    armNoFixWatchdog(generation);
    // Standing still, the watcher may say nothing until you move: start from where the phone last knew it was,
    // then ask once for where it is now.
    const seed = (get: () => Promise<Location.LocationObject | null>, what: string) => {
      try {
        void get().then((l) => { if (l && generation === gpsGeneration) emit(toFix(l)); })
          .catch((e) => recordDiagnostic("gps.seed_failed", { what, error: String(e).slice(0, 200) }));
      } catch (e) { recordDiagnostic("gps.seed_failed", { what, error: String(e).slice(0, 200) }); }
    };
    seed(() => Location.getLastKnownPositionAsync({ maxAge: 120_000 }), "last_known");
    seed(() => Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), "current");
    // The step counter wakes the GPS from the still pace. Its permission is Motion & Fitness, which the barometer
    // already asked for; asked here otherwise, while the app is on screen.
    void Pedometer.getPermissionsAsync().then((p) => (p.status === "undetermined" && p.canAskAgain ? Pedometer.requestPermissionsAsync() : p))
      .catch(() => null);
    // Foreground updates already work. Background access is optional and unavailable in Expo Go.
    try {
      if (!await TaskManager.isAvailableAsync()) return null;
      const bg = await Location.requestBackgroundPermissionsAsync();
      // "While Using" only: iOS suspends the app soon after it leaves the screen once no audio plays, so the tour stops
      // following you between passages.
      if (bg.status !== "granted") recordDiagnostic("gps.background_denied", { foreground: fg.status, background: bg.status });
      if (generation !== gpsGeneration || bg.status !== "granted") return null;
      await startTask();
      backgroundTask = await Location.hasStartedLocationUpdatesAsync(TASK);
      if (backgroundTask && generation === gpsGeneration) dropWatcher(); // one stream, not two
      if (!backgroundTask) recordDiagnostic("gps.background_unavailable", { running: false });
    } catch (e) { recordDiagnostic("gps.background_unavailable", { error: String(e).slice(0, 200) }); } // the foreground watcher stays
    return null;
  }).catch((e) => {
    const msg = String(e);
    if (generation === gpsGeneration) setGpsStatus({ error: msg, slowFix: false });
    return msg;
  });
  gpsWork = work.catch(() => {});
  return work;
}

export function stopGps() {
  ++gpsGeneration;
  gpsOn = false;
  clearNoFixTimer();
  stopAppState();
  foregroundSub?.remove();
  foregroundSub = null;
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = null;
  stepSub?.remove(); stepSub = null;
  stopCompass();
  const work = gpsWork.then(async () => {
    if (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(TASK);
    backgroundTask = false;
    stopCompass();
  });
  gpsWork = work.catch(() => {});
  return work;
}
