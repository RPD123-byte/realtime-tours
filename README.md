# Realtime Tours

Walk around; the phone shows and narrates a guide to the 200 m block you're in. A Mac runs the AI with your
local Claude Code login and reaches phones through ngrok. Design: [SPEC.md](SPEC.md), references: [research/patterns.md](research/patterns.md).

```
app/      Expo app (iOS + Android): GPS or simulated walk → WebSocket → blocks UI + spoken narration
server/   Bun server: tile grid, SQLite cache, OpenStreetMap + Wikipedia, `claude -p` (Sonnet) queue, WebSocket
app/shared/ tile math, trigger logic, Copenhagen test route, wire types (used by both)
shared/     symlink to app/shared for the server
```

## Run it

The Mac now runs the server and its fixed ngrok domain as user LaunchAgents. They restart after crashes
and start when you log into macOS. The server prevents idle system sleep while it runs. Keep the Mac powered,
connected to the internet, and its lid open; a shutdown, logout, or closed laptop can still interrupt tours.

```bash
python3 scripts/mac-services.py                 # install/restart both services
python3 scripts/mac-services.py --remove        # stop and remove both
```

Logs live in `~/.config/realtime-tours/com.realtimetours.{server,tunnel}.log` (owner-only).
For a manual development session instead, remove the services first to free their ports:


```bash
cd server && bun --env-file=.env run src/server.ts        # :8787, token in server/.env
ngrok http 8787                                             # your account's fixed dev domain (see app/eas.json)
cd app && START_SIM=1 bunx expo start --go --ios                      # simulator, starts on the simulated walk
```

- `bun --env-file=.env run src/sim.ts --speed 3` — fake phone walking Nørreport → Nyhavn; prints whether each block
  was ready before you arrived. Add `--url wss://<ngrok-domain>/ws` to go through the tunnel.
- `bun --env-file=.env run src/prewarm.ts [lat lng]` — cache OpenStreetMap for the ~1 km areas around a point
  (public Overpass servers are often overloaded; a cold area can take 20–100 s, a cached one 0 ms).
- `bun --env-file=.env run src/tile-cli.ts 55.6858 12.5773` — run one block end to end and print Claude's guide.
- `curl "localhost:8787/api/status?token=$TOURS_TOKEN"` — queue, recent tiles with timings, connected devices.

In the app: the left dot opens the walk/debug sheet (speed 1×/3×/10×, block states, event log); the walker/GPS
button switches between the simulated route and real GPS; the speaker mutes narration.

## How a block gets built

1. Phone sends `tile_request` for the block it's in (high priority), blocks within 40 m of an edge, and 80/160 m ahead.
2. iPhone requests **Apple Maps place discovery** through the Mac's native MapKit helper (`scripts/apple-places.swift`), including Apple IDs, coordinates, categories, websites, phone numbers and addresses where available. Searches cover smaller cells inside the tile and subdivide dense responses; results are deduplicated by Apple ID, with no application result cap. This needs macOS 26+ and Xcode tools on the Mac, with no additional Maps API key. Android uses the existing OpenStreetMap/Wikipedia discovery. The providers have separate server caches; iPhone drops old OSM phone caches.
3. **Quick guide** includes every discovered place, including ordinary businesses and chains. Its timing depends on source refresh and enrichment.
4. **Full guide**: `claude -p --model sonnet` sessions research every discovered place in batches of 12, using an exact-count/allowed-ID JSON schema. Missing records get one repair attempt; incomplete output is never saved as a complete guide. Every place is reachable through a card and the map. Each completed batch streams into the exhaustive quick guide while research continues, retaining the unresearched places. A phone standing in a block gets a reserved Claude slot. A measured 126-place tile took ~2 s for its quick guide and 7 min 15 s for all research; cached guides arrive immediately.

Discovery includes all named OSM shops, amenities, offices, crafts, tourism, historic, leisure, building and man-made features, plus features with Wikidata. It has no result-count cap. This covers mapped features, not a guarantee of every real-world business. Old narrow discovery areas and capped guide caches are versioned out. If Overpass is unavailable, cached/Wikipedia coverage is marked partial and retried rather than treated as exhaustive.

The iPhone map uses native Apple Maps and shows an **APPLE MAPS** source label. A place sheet refreshes when richer details arrive. Apple search results can contain multiple listings at one address and are still subject to Apple's search coverage; neither provider guarantees an exhaustive list of real-world businesses.

**Photos, map and resilience (13 Nov 2026).** Apple places use their Wikimedia photo when a same-named OpenStreetMap feature within ~150 m links to Wikidata (landmarks). Otherwise they use an Apple **Look Around** street view framed on the place. The Mac renders these on first request at `/img/apple/<id>.jpg` (`scripts/apple-lookaround.swift`, cached in `server/data/img`), and places without coverage fall back to the icon tile. The place sheet's main text is exactly what is spoken, with the written facts under "Details". On iPhone, overlapping pins merge into count bubbles: a tap zooms in, or for small or same-address groups lists the places. Apple's own POIs are hidden. MapKit throttles searches per app (`MKError` 3), so the helper waits and retries, and the block a phone stands in jumps the search queue. Full-guide research resumes from the saved partial guide after a restart, so finished batches are not redone. Uncategorised Apple listings (offices, sole traders, housing associations) rank last and are not announced unless research rates them importance 2 or higher.

### Place providers (13 Nov 2026)

Places come through an adapter, so the source can be switched later without touching the rest of the pipeline.
- The interface is in `server/src/providers/types.ts`: `discover`, plus optional `promote` and `supplement`.
- The adapters are `apple` (MapKit on the Mac, the default) and `osm` (Overpass).
- Everything after discovery is shared: Wikipedia/Wikidata facts, notability, Claude and lazy research.
- Cached guides are stored per provider (`apple/<grid>`; OSM keeps bare grid ids).

Choosing a provider:
- **Server default:** `PLACE_PROVIDER` in `server/.env` (defaults to `apple`).
- **App:** a build asks for one with `PLACE_PROVIDER=apple|osm` at build time (`app.config.ts`, defaults to `apple`).
- **Adding one** (e.g. Google Places): write `server/src/providers/<name>.ts`, register it in `server/src/providers/index.ts`, and add it to `shared/providers.ts`.

**Android builds are paused.** iOS (TestFlight) is the target for now. If Android resumes, it uses Apple Maps places on its Leaflet map.

MapKit has no API for Wikipedia text, photos or building heights. Apple draws 3D buildings on its own maps but doesn't expose their heights. So those facts come from the shared enrichment step (Wikidata, Wikipedia, and OSM tags matched by name and location), whatever the provider.

### Notable first, the rest on demand (13 Nov 2026)

Every place in a block gets a notability score (0–100) on the server, in `server/src/notability.ts`:
- **Fame:** how many Wikipedia language editions cover it, from Wikidata sitelinks. This counts for up to 45 points.
- **Kind:** castles, towers and museums count for more than cafés, and cafés for more than shops or unnamed listings.
- **Map facts:** heritage, `tourism=attraction` and a Wikipedia link each add points.
- **Penalties:** chains, hotels and transit stops lose points.

The tiers:
- **Top 20 ("notable"):** Claude writes these in two batches of 10. A full guide for a 481-place block takes about 75 s.
- **Next 50 ("lazy"):** written only when you tap one or walk within 80 m (`place_request` → `server/src/lazy.ts`), then merged into the saved guide.
- **The rest ("minor"):** keep their map facts and are never sent to Claude.

The narrator only tells stories about notable places, plus lazy ones once written. Shops and cafés are never narrated alone and never interrupt a story. A story is cut only when a new notable place is within 40 m and the one playing is not. Stories open from a café you can see, for example: "To your right is Café Norden. Just around the corner, about 60 metres to your left, is the Round Tower."

**Which way you face.** Directions are relative to you and also give the compass point, for example "About 60 metres ahead to your right, to the northeast, is …". The app picks "facing" like this:
- While the app is open on screen, it uses the way the phone points (the compass), ignoring readings from an uncalibrated compass.
- With the phone in a pocket, it uses the way you're walking (GPS course).
- If neither is available, it keeps the last direction for 30 s, then falls back to compass points only.

**Height.** Your location and the places are different cases:
- **Your location:** the phone does report altitude, but the app doesn't use it to place you.
- **Apple Maps places:** they're flat points with no floor, so an office upstairs and the shop at street level share one point.
- **Buildings:** they do have height. The app takes it from Wikidata (height, P2048), then OpenStreetMap `height`, then `building:levels` × 3 m.
  - Tall places (15 m or more, within 150 m) open with "Look up: it rises about N metres."
  - Claude gets the height as a fact. To stop "You're right at …" firing when you're only near something, it now needs a fix accurate to 10 m. Fixes worse than 30 m (indoors, upstairs) never snap to anything nearby.

## Offline and GPS behavior

The phone saves up to 300 guides in SQLite for 30 days and keeps its device ID across restarts. A quick guide
cannot overwrite a saved full guide. Cached text remains available when the connection drops; new areas and
uncached photos/map tiles still need internet. Reopening the app reconnects to the Mac and retries unfinished blocks.

Fixes less accurate than 50 m do not change the active block or narration.
Foreground GPS works with “While Using” permission, including in Expo Go. Allow background location in the
installed app to keep receiving fixes with the screen locked. Background access is optional; denying it keeps
foreground GPS working. Force-quitting the app stops the tour until it is reopened. Lock-screen behavior still
needs confirmation on a physical phone.

## Narration (on the phone)

- Entering a block: a short intro (full guide only), then its 3 most important places (Claude's importance, else OSM/Wikipedia score).
- Passing within 10 m of any place jumps the queue, including low-importance businesses and places already queued. This is a proximity trigger, not a limit on what appears in the guide. Ten metres is about 33 feet; the previous proposed 20 m would be about 66 feet. Coordinates can represent building centres and GPS has uncertainty, so every card and map pin remains available for manual selection.
- Each place starts with a live direction from your course (or the compass when standing still): "To your left is …",
  "Ahead to your right is …", "You're right at …".
- Dropped: anything you've walked 30 m farther from since it was queued, anything >120 m away, anything behind you
  and >60 m away, and the previous block's queue when you enter a new one. Same-named places aren't repeated within 10 min.
- Android pause stops the current utterance; resume restarts that story because its native speech engine has no pause API.
- Voice: best installed on-device voice (Premium > Enhanced). Download a Premium voice in iOS Settings › Accessibility ›
  Spoken Content › Voices for a much more natural sound; the debug sheet shows which voice is in use.

## Install on phones

Verified 13 November 2026: **iPhone 0.1.0 (12)** is VALID, IN_BETA_TESTING and in the Personal testing TestFlight group. [Build 12](https://expo.dev/accounts/rpd123byte/projects/realtime-tours/builds/41b93139-5f92-4e21-b193-1fa0a405847b) includes Apple Maps place discovery, exhaustive results and the 10 m trigger. Builds 10 and 11 have also completed processing. The matching [Android build](https://expo.dev/accounts/rpd123byte/projects/realtime-tours/builds/b4d65962-d28d-4ac7-8bfa-7197c22e7681) is complete and uses OSM discovery.

The upload audit found a false-success bug: a failed upload plus a Processing API record was previously treated as success. The uploader now requires actual TestFlight readiness. Original IPAs pass strict signature, profile, certificate and identity checks; a deliberately altered signed resource is rejected. Earlier IPA repacking omitted Symbols and added Mac metadata, so uploads now preserve Expo's original IPA, although earlier successful builds used the repacking too and it is not a proven cause of the stall.

A controlled Transporter attempt for build 12 stopped after uploading its analysis file with “Failed to refresh upload container.” Recovering the same build with altool completed the IPA upload, and App Store Connect now confirms it is installable. Since builds 10 and 11 also became ready, the evidence does not establish an app-binary defect or prove the uploader change resolved Apple's earlier processing delay.

Apple Developer Support case **30000013826787** was submitted through the TestFlight email support form with the owner's approval. The report includes upload IDs, file states, timestamps and HTTP 500/409 symptoms, excluding credentials and location data. Local evidence: `server/data/apple-processing-support.txt`, `server/data/testflight-upload-diagnostics.json`, and `server/data/apple-support-confirmation.png`. `bun scripts/apple-upload-report.ts` refreshes the local diagnostic report without sending anything.


The EAS project is linked as `@rpd123byte/realtime-tours`. The server token is configured in EAS's preview and
production environments. The App Store Connect record is `6834039824`, with the “Personal testing” internal group.
The Apple API private key is outside this repository in `~/.config/realtime-tours/`, readable only by its owner.
The submission profile references that local path; another build machine needs its own secure copy/configuration.

```bash
cd app
bunx eas-cli build -p ios --profile production --auto-submit
bunx eas-cli build -p android --profile preview
```

On iPhone, install through the TestFlight invitation for your Apple account. On Android, open the APK build link
and allow installation from your browser. **No Google Maps key is needed:** iPhone uses Apple Maps, and Android
uses OpenStreetMap with a bundled Leaflet renderer and tappable place pins.

The direct uploader uses Apple's installed altool with the existing API key and Expo's unmodified IPA. An optional `--uploader=transporter` uses the privately installed standalone Transporter for diagnostics. Before upload, it checks ZIP integrity, bundle/build identity, strict code signatures, profile expiration, App Store entitlements and signing-certificate membership. It skips duplicate uploads already accepted by Apple and only reports success after the build is VALID, IN_BETA_TESTING and in Personal testing. Processing timeouts and validation failures exit nonzero. Reaching Processing alone is never success. The Transporter installer verifies Apple's installer signature and installs privately without root access.

```bash
python3 scripts/install-transporter.py  # optional alternative transport
bun scripts/upload-ios.ts <EAS-build-id> --verify-only  # read-only archive audit
bun scripts/upload-ios.ts <EAS-build-id>
bun scripts/testflight-status.ts
```

## Verification

```bash
bun test scripts/tests/ios-delivery.test.ts
cd app
bunx tsc --noEmit
bunx expo lint
bun test tests/walk.test.js
bun test tests/apple-source.test.js
cd ..
bun test server/tests/places.test.js
bun test server/tests/guide.test.ts
bun test server/tests/db.test.ts
bun test server/tests/apple-places.test.ts
bun --env-file=server/.env scripts/verify-server.ts
bun --env-file=server/.env scripts/verify-live.ts
bun --env-file=server/.env scripts/verify-exhaustive.ts 3945:30992
bun --env-file=server/.env scripts/verify-apple.ts 3946:30994
```

`verify-server.ts` checks simultaneous phones, authentication, malformed messages, and cached-guide delivery
both locally and through ngrok. `verify-live.ts` chooses one uncached Copenhagen tile and waits for a shared quick
and full guide for two phones; it makes one real Claude generation and uses subscription capacity.
`verify-exhaustive.ts` checks both phones receive exactly every currently discovered ID in the quick guide, final guide, cards and map. It researches every batch for the tile and uses more subscription capacity than the old curated guide.

Automated checks cover foreground permission fallback, queue promotion and pruning, Android pause, stale speech
callbacks, SQLite guide persistence, stable device identity, and connection recovery. Both production JavaScript
bundles are checked with `bunx expo export --platform ios|android`.

Before relying on it during a walk, check GPS and relative directions on the phone, lock the screen during narration,
walk away from a queued place, and briefly disable data to confirm a saved guide remains available. Those physical
GPS, compass, audio, and battery checks cannot be completed in a simulator.
