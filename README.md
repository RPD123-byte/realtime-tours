# Realtime Tours

Walk around; the phone shows and narrates a guide to the street-bounded area you're in (a 200 m grid is used where street geometry is unavailable). A Mac runs the AI with your
local Claude Code login and reaches phones through a free Cloudflare named tunnel (ngrok until 20 Nov 2026). Design: [SPEC.md](SPEC.md), references: [research/patterns.md](research/patterns.md).

```
app/      Expo app (iOS): GPS or simulated walk → WebSocket → blocks UI + spoken narration
server/   Bun server: tile grid, SQLite cache, OpenStreetMap + Wikipedia, `claude -p` (Sonnet) queue, WebSocket
app/shared/ tile math, trigger logic, Copenhagen test route, wire types (used by both)
shared/     symlink to app/shared for the server
```

## Run it

The Mac runs the server and its tunnel as user LaunchAgents. They restart after crashes
and start when you log into macOS. The server prevents idle system sleep while it runs. Keep the Mac powered,
connected to the internet, and its lid open; a shutdown, logout, or closed laptop can still interrupt tours.

```bash
python3 scripts/mac-services.py                 # install/restart both services
python3 scripts/mac-services.py --remove        # stop and remove both
```

Logs live in `~/.config/realtime-tours/com.realtimetours.{server,tunnel}.log` (owner-only).

### The tunnel (Cloudflare, free)

ngrok's free plan ran out of monthly bandwidth on 20 Nov 2026 (ERR_NGROK_725): a server bug resent the ~250 KB
street-area catalog on almost every GPS fix (fixed: each area is now sent once per connection). Phones now reach the
Mac through a free Cloudflare named tunnel on a hostname of a domain in your Cloudflare account. The hostname is fixed,
so app builds keep working across restarts; it's set as `TOURS_URL` in `app/eas.json` (`wss://<host>/ws`).

One-time setup (or after moving to a new Mac):

```bash
cloudflared tunnel login                        # browser: pick the domain; writes ~/.cloudflared/cert.pem
scripts/cloudflare-tunnel.sh tours.<your-domain>  # tunnel "realtime-tours", one CNAME, own config, LaunchAgent
bun scripts/verify-tunnel.ts wss://tours.<your-domain>/ws   # HTTPS /health + WebSocket welcome, from outside
```

It writes `~/.config/realtime-tours/cloudflared.yml` (only `localhost:8787` is exposed) and leaves
`~/.cloudflared/config.yml`, which belongs to another project, alone. While that file exists,
`scripts/mac-services.py` runs cloudflared instead of ngrok.

Recovery, when phones show "Reconnecting to your Mac":
1. `curl localhost:8787/health` — no answer: the server is down; `python3 scripts/mac-services.py` restarts both.
2. `bun scripts/verify-tunnel.ts wss://tours.<your-domain>/ws` — fails while step 1 works: check
   `~/.config/realtime-tours/com.realtimetours.tunnel.log`, then `python3 scripts/mac-services.py`.
3. `cloudflared tunnel info realtime-tours` shows its connections; credentials are in `~/.cloudflared/<tunnel-id>.json`.
   If they're lost: `cloudflared tunnel delete realtime-tours`, then run `scripts/cloudflare-tunnel.sh` again (same hostname, so no app update).
For a manual development session instead, remove the services first to free their ports:


```bash
cd server && bun --env-file=.env run src/server.ts        # :8787
cloudflared tunnel --config ~/.config/realtime-tours/cloudflared.yml run realtime-tours   # the public hostname
cd app && START_SIM=1 bunx expo start --go --ios                      # simulator, starts on the simulated walk
```

- `bun --env-file=.env run src/sim.ts --speed 3` — fake phone walking Nørreport → Nyhavn; prints whether each block
  was ready before you arrived. Add `--url wss://<tunnel-host>/ws` to go through the tunnel.
- `bun --env-file=.env run src/prewarm.ts [lat lng]` — cache OpenStreetMap for the ~1 km areas around a point
  (public Overpass servers are often overloaded; a cold area can take 20–100 s, a cached one 0 ms).
- `bun --env-file=.env run src/tile-cli.ts 55.6858 12.5773` — run one block end to end and print Claude's guide.
- `curl localhost:8787/api/status` — queue, recent tiles with timings, connected devices. Only answers on this Mac, never through the tunnel.

In the app: the left dot opens the walk/debug sheet (speed 1×/3×/10×, block states, event log); the walker/GPS
button switches between the simulated route and real GPS.

**No sign-in.** Anyone with the app can connect, so instead of a secret the server limits what one connection can
cost ([limits.ts](server/src/limits.ts)). Blocks already written are always served. Writing a new one (the Claude
call) is capped per client IP per hour (`NEW_TILES_PER_IP_HOUR`, 80) and for the whole server per day
(`NEW_TILES_PER_DAY`, 500); past that the phone hears "busy" and asks again 30 s later. Walking directions and Look
Around photos are capped per IP per minute (`ROUTES_PER_IP_MINUTE`, `IMAGES_PER_IP_MINUTE`).

## How a block gets built

1. Phone sends `tile_request` for the block it's in (high priority), blocks within 40 m of an edge, and 80/160 m ahead.
2. iPhone requests **Apple Maps place discovery** through the Mac's native MapKit helper (`scripts/apple-places.swift`), including Apple IDs, coordinates, categories, websites, phone numbers and addresses where available. Searches cover smaller cells inside the tile and subdivide dense responses; results are deduplicated by Apple ID, with no application result cap. This needs macOS 26+ and Xcode tools on the Mac, with no additional Maps API key. The providers have separate server caches; the phone drops guides from a different provider.
3. **Quick guide** includes every discovered place, including ordinary businesses and chains. Its timing depends on source refresh and enrichment.
4. **The narrative** (15 Nov 2026): one spoken narrative per block, made for the blocks around you before you reach them, and stored with the guide. A block that already has one is never regenerated; the phone just plays it. See "Narration" below. The cards are no longer researched: they show what Apple Maps and Wikipedia give (name, photo, category, a short listing line or Wikipedia summary). A phone standing in a block gets a reserved Claude slot.

Discovery includes all named OSM shops, amenities, offices, crafts, tourism, historic, leisure, building and man-made features, plus features with Wikidata. It has no result-count cap. This covers mapped features, not a guarantee of every real-world business. Old narrow discovery areas and capped guide caches are versioned out. If Overpass is unavailable, cached/Wikipedia coverage is marked partial and retried rather than treated as exhaustive.

The iPhone map uses native Apple Maps and shows an **APPLE MAPS** source label. A place sheet refreshes when richer details arrive. Apple search results can contain multiple listings at one address and are still subject to Apple's search coverage; neither provider guarantees an exhaustive list of real-world businesses.

**Photos, map and resilience (13 Nov 2026).** Apple places use their Wikimedia photo when a same-named OpenStreetMap feature within ~150 m links to Wikidata (landmarks). Otherwise they use an Apple **Look Around** street view framed on the place. The Mac renders these on first request at `/img/apple/<id>.jpg` (`scripts/apple-lookaround.swift`, cached in `server/data/img`), and places without coverage fall back to the icon tile. The place sheet's main text is exactly what is spoken, with the written facts under "Details". On iPhone, overlapping pins merge into count bubbles: a tap zooms in, or for small or same-address groups lists the places. Apple's own POIs are hidden. MapKit throttles searches per app (`MKError` 3), so the helper waits and retries, and the block a phone stands in jumps the search queue. Full-guide research resumes from the saved partial guide after a restart, so finished batches are not redone. Uncategorised Apple listings (offices, sole traders, housing associations) rank last and are not announced unless research rates them importance 2 or higher.

### Reading icons and indoor detection (13 Nov 2026)

**Reading icons.** Text shows small 3D icons in front of key words, e.g. "built as a ⛪ church". The icons are Microsoft Fluent Emoji 3D (MIT licence), 44 of them in `app/assets/icons`, defined in `shared/icons.ts`.
- Claude wraps the words an icon belongs to, `[[coffee:coffee stop]]`, from that fixed list, so it works in any language without a translation API. (The older `[[id]] word` form put the icon on whatever word followed, which is how "stop" once got a coffee cup; it is still read for old guides.) Place names always get their place's icon.
- Text with no markers (quick drafts, older guides) gets icons from each icon's English trigger words: at most one per sentence, each icon once.
- Markers are stripped before speaking.

**Up in a building.** The barometer (`expo-sensors`, with GPS altitude as a fallback) tracks your height relative to the street (`app/src/lib/level.ts`).
- The baseline resets whenever you enter a new block, since you got there on foot.
- Brisk walking with good GPS re-anchors the baseline, so sloped streets don't count.
- "Up" needs at least 4 m of climb that is steeper than any street (stairs, lifts).
- While up (or below street level), the narrator says nothing about being indoors. The simulator has no barometer: test indoors with the dev sheet's "Pretend upstairs" switch (development builds only). Stories just start without left/right or compass directions, and nothing snaps to nearby places. Back at street level, directions return.

**Narration fixes.**
- A story is cut only after you've walked away from it.
- Places scoring under 15 (the shops that pad a block's top 20) are never narrated.
- A café opens at most one story every 10 minutes.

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

**iOS only.** The Android code was removed on 15 Nov 2026; iOS (TestFlight) is the target.

MapKit has no API for Wikipedia text, photos or building heights. Apple draws 3D buildings on its own maps but doesn't expose their heights. So those facts come from the shared enrichment step (Wikidata, Wikipedia, and OSM tags matched by name and location), whatever the provider.

### Notable first, the rest on demand (13 Nov 2026)

Every place in a block gets a notability score (0–100) on the server, in `server/src/notability.ts`:
- **Fame:** how many Wikipedia language editions cover it, from Wikidata sitelinks. This counts for up to 45 points.
- **Kind:** castles, towers and museums count for more than cafés, and cafés for more than shops or unnamed listings.
- **Map facts:** heritage, `tourism=attraction` and a Wikipedia link each add points.
- **Penalties:** chains, hotels and transit stops lose points.

The tiers:
- **Top 20 ("notable")** and **next 50 ("lazy")**: these 70 go into the block's narrative, most notable first.
- **The rest ("minor"):** keep their map facts and are never sent to Claude.

When a block has no narrative yet, the narrator falls back to notable places only. Shops and cafés are never narrated alone and never interrupt a story. A story is cut only when a new notable place is within 40 m and the one playing is not. Stories open from a café you can see, for example: "To your right is Café Norden. Just around the corner, about 60 metres to your left, is the Round Tower."

**Which way you face.** Directions are relative to you and also give the compass point, for example "About 60 metres ahead to your right, to the northeast, is …". The app picks "facing" like this:
- While the app is open on screen, it uses the way the phone points (the compass), ignoring readings from an uncalibrated compass.
- With the phone in a pocket, it uses the way you're walking (GPS course).
- If neither is available, it keeps the last direction for 30 s, then falls back to compass points only.

**Height.** Your location and the places are different cases:
- **Your location:** the phone does report altitude, but the app doesn't use it to place you.
- **Apple Maps places:** they're flat points with no floor, so an office upstairs and the shop at street level share one point.
- **Buildings:** they do have height. The app takes it from Wikidata (height, P2048), then OpenStreetMap `height`, then `building:levels` × 3 m.
  - In the quick fallback, tall places (15 m or more, within 150 m) open with "Look up: it rises about N metres." The narrative doesn't add this.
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

- **One narrative per block (15 Nov 2026)** (`TileGuide.story`, `server/src/story.ts`), as long as the block deserves: a plain block gets one or two short parts, a block with real stories four or five (each part two to four sentences, at most 80 words; a block takes about 2.5 minutes to walk, and 934 words took 5 min 45 s with the iOS voice). Told as a story. There are no separate stories for single places, no continuation and no "honest take". It takes two Claude calls (Sonnet 5.5, `NARRATIVE_MODEL`):
  1. **Research**: the block's top 70 places (with their map facts, Wikipedia extracts and own websites) go to Claude with web search. It returns up to 12 findings as JSON. Nothing from this call is streamed.
  2. **Writing**: Claude writes the narrative from those findings with no tools. A tool-free call is one message, so all it can produce is the narrative. It's read as `claude -p --output-format stream-json --include-partial-messages`, and each part goes to any phone already on the block (`story_part`) the moment its `@@ <place id>` header closes it. Sonnet sometimes "thinks" 10–15 s before writing, and neither `MAX_THINKING_TOKENS=0` nor `--effort` stops it reliably; a line in the prompt ("start writing at once…") does.
  - If research fails, the narrative is still written from the facts on hand.
  - **What it says** is specified once in `server/src/storyspec.ts`: a story with a shape, not a ranked list. A two-or-three-sentence hook, then a few threads (an era, an event and what it led to, a person, the street's trade, the food), each told in order, with the interesting material woven in where it belongs: the detail to look for when the story reaches that building, the place to eat when a thread brings you there, a warning where it matters. Threads are linked by something real (the same fire, family, street), and it ends on something to see or do now. No addresses, heights, opening hours or filler, and a list of AI writing tells to avoid (contrast frames, lists of three, moral endings, puffery words, em dashes…), drawn from Wikipedia's "Signs of AI writing".
  - Parts play in the order they were written: walking near a place doesn't reorder or cut the narrative. (Snapping to a nearby place only applies to the quick fallback.)
  - No narrative 25 s after entering a block (it isn't written yet, or failed): a short intro and the 3 most notable places with a Wikipedia-length summary, until it arrives.
  - **Models.** Haiku 5.5 was compared on an earlier version (`bun src/compare-models.ts <tile> haiku sonnet` now compares the narrative): it tagged no parts with places (so no directions) and put URLs and talk about its research into the spoken text.
- **Where things are, inside the story** (`app/src/lib/inline.ts`). The narrative names places exactly as the guide does. Before a part is spoken, the phone finds the first mention of each place on the block (longest names first, whole words, not possessives, at most 3 per part) and splits the part right after each name. About 10 words before a name is reached, it reads your position and heading and adds where that place is: "…by morning Copenhagen Court House, ahead of you, stood…". The phrases are "right here", "right beside you" and eight 45° sectors (ahead, ahead to your right, to your right, behind you to the right, behind you, behind you to the left, to your left, ahead to your left), shared with the opening lines, with the distance ("about 40 metres to your right") for anything over 10 m, so "to your right" never stands for something down the street. When a known building outline (`walls`: the OpenStreetMap outlines around the block, sent with each guide) crosses the straight line to the place, the cue adds ", past the buildings in between"; with no outline in the way it claims nothing either way. Cues give a bearing, not a walking instruction: only the routed hand-off sentence says which way to walk. Each cue is worked out when the voice reaches the last ~10 words of the audio it already has (plus any words before the name in its sentence), from your position then and your walking direction averaged over 8 s (or the compass while the screen is on); audio already handed to Kokoro is not rewritten. A later mention of the same place (up to 2 per part) gets a fresh cue only if the place is now on a different side and 12 s have passed since its last cue. Distance and bearing go to the place's building outline when the server matched one (`server/src/buildings.ts`: an OpenStreetMap outline containing the Apple pin, or a same-named one within 20 m), else to the pin. Nothing is said when the fix is less precise than the distance, or a pin-only place is over 120 m away (an outline: 200 m). There is no "around the block": an outline or a route can't show what is in view.
- **Pause** stops the voice at once, mid-sentence, and holds it until you resume: the button state flips on the tap (rapid taps can't race), and if the audio clock won't hold, the speech is stopped and picked up from the current word on resume. Skipping or choosing a place while paused releases the held audio.
- **Speed** (1×, 1.25×, 1.5×) is a playback rate, not a synthesis setting: Kokoro always speaks at 1× and react-native-audio-api plays it faster with its pitch-preserving time stretch (`pitchCorrection`). A tap changes the sound playing now in place and reschedules what is queued; nothing is synthesized again, so there is no stall, and word reports (transcript, next-piece timing, live cues) follow the new speed. Kokoro's own speed input was dropped: asked for 1.25 it is only ~1.17× faster (`experimentation/playback-speed/`).
- **Leaving the app and coming back.** Nothing unpauses on return. The voice watches itself: if audio is due but the audio clock stops for 4 s, a synthesis returns no audio for 25 s, an interruption (call, Siri) ends, or play is pressed on a context that won't resume, it builds a fresh audio context and the narrator says the current sentence again from the word it was on (`voice.repair` / `playback.voice_lost` diagnostics). On return, a story about something you've walked away from is dropped, and pressing play on a paused one you've since left starts what's relevant now. The socket reconnects only after a real trip to the background, not on every Control Center or notification flick. Following you between passages with the screen off needs location set to "Always"; with "While Using", iOS suspends the app once no audio plays (logged as `gps.permissions`).
- **When a story part stops** (`app/shared/subject.ts`). Research areas (street blocks or 200 m grid cells) only batch content; playback follows what each part is about: its place and the places it names, or for a part naming nothing, the topic of the part before. Once you're beyond every subject's leave distance (60 m from an outline, 110 m from a pin, 20 m past a street block used as the subject, plus the fix's uncertainty) and farther than when the part started, on 2 consecutive fixes of 25 m accuracy or better, the voice stops at once and the story's later parts about those subjects are dropped. Nothing plays until something near is ready. Standing still, jitter and poor fixes never cut a part. `app/tests/relevance.test.js` replays the recorded Luzern walk and held-out outlines (Manhattan, Paris, Copenhagen) plus GPS cases. The voice reports each word as it's spoken, and the next piece is queued straight behind the current one, so there's no gap. Up in a building, nothing is added.
- **Handing off to a nearby block** (`server/src/nearby.ts`). The writer also gets the 3 most notable places in each block up to 3 blocks away (48 blocks): from places already stored for that block, else from one Wikipedia geosearch for the whole area, leaving out cities, events and organisations. It gets names and what they are, never where they are. A plain block may end with exactly "There will be more action at <name>." The server keeps it only if the name is on that list (it stores the place as `TileGuide.handoff`) and drops the sentence otherwise. When that part starts, the phone asks the server for Apple Maps walking directions (`route_request`, `scripts/apple-directions.swift`, about 1 s), and adds "To get to <name>, turn to your right and walk about 2 blocks, then turn left…" from your heading at that moment.
- The quick fallback (before a block has a narrative) still opens each place with a live direction: "To your left is …", "You're right at …".
- Dropped: anything you've walked 30 m farther from since it was queued, anything >120 m away, anything behind you
  and >60 m away, and the previous block's queue when you enter a new one. Same-named places aren't repeated within 10 min.
- **Voice: Kokoro on the phone** (`app/src/lib/voice.ts`, react-native-executorch), American English, voice `af_heart`.
  The model downloads once on first launch and is cached. Narration waits for Kokoro to be ready, with download
  progress in the player. A failed load stays silent and offers Retry voice; there is no system-voice fallback. It runs the CPU (XNNPACK) build so it keeps working with
  the phone locked: iOS doesn't let a backgrounded app use the GPU. Audio plays through react-native-audio-api, each
  chunk scheduled straight after the last; the word timings drive the transcript and the next piece's directions.
  Kokoro needs a development or TestFlight build (`bunx expo run:ios`), not Expo Go. The debug sheet shows the voice.

## Install on phones

Verified 24 November 2026: **iPhone 0.1.0 (21)** is VALID, IN_BETA_TESTING and available to Personal testing.
It removes the 15-second/system-voice fallback: narration waits for Kokoro readiness and the player shows
first-launch download progress or Retry voice after failure. Voice state changes and loading errors are now
recorded in diagnostics. The old logs confirm system playback but cannot distinguish a timeout from a loading
failure. Startup, failure/retry, cancellation, pause/resume and streamed-playback tests pass. Expo's cloud allowance
was exhausted, so this signed IPA was built locally with EAS, audited and uploaded through altool.
Local artifacts and delivery evidence: `server/data/build-21.ipa`, `build-21.log` and `upload-21.log`.

Verified 13 November 2026: **iPhone 0.1.0 (12)** is VALID, IN_BETA_TESTING and in the Personal testing TestFlight group. [Build 12](https://expo.dev/accounts/rpd123byte/projects/realtime-tours/builds/41b93139-5f92-4e21-b193-1fa0a405847b) includes Apple Maps place discovery, exhaustive results and the 10 m trigger. Builds 10 and 11 have also completed processing.

The upload audit found a false-success bug: a failed upload plus a Processing API record was previously treated as success. The uploader now requires actual TestFlight readiness. Original IPAs pass strict signature, profile, certificate and identity checks; a deliberately altered signed resource is rejected. Earlier IPA repacking omitted Symbols and added Mac metadata, so uploads now preserve Expo's original IPA, although earlier successful builds used the repacking too and it is not a proven cause of the stall.

A controlled Transporter attempt for build 12 stopped after uploading its analysis file with “Failed to refresh upload container.” Recovering the same build with altool completed the IPA upload, and App Store Connect now confirms it is installable. Since builds 10 and 11 also became ready, the evidence does not establish an app-binary defect or prove the uploader change resolved Apple's earlier processing delay.

Apple Developer Support case **30000013826787** was submitted through the TestFlight email support form with the owner's approval. The report includes upload IDs, file states, timestamps and HTTP 500/409 symptoms, excluding credentials and location data. Local evidence: `server/data/apple-processing-support.txt`, `server/data/testflight-upload-diagnostics.json`, and `server/data/apple-support-confirmation.png`. `bun scripts/apple-upload-report.ts` refreshes the local diagnostic report without sending anything.


The EAS project is linked as `@rpd123byte/realtime-tours`. The App Store Connect record is `6834039824`, with the “Personal testing” internal group.
The Apple API private key is outside this repository in `~/.config/realtime-tours/`, readable only by its owner.
The submission profile references that local path; another build machine needs its own secure copy/configuration.

```bash
cd app
bunx eas-cli build -p ios --profile production --auto-submit
```

Install through the TestFlight invitation for your Apple account. The app uses Apple Maps, so no Google Maps key is needed.

The direct uploader uses Apple's installed altool with the existing API key and Expo's unmodified IPA. An optional `--uploader=transporter` uses the privately installed standalone Transporter for diagnostics. Before upload, it checks ZIP integrity, bundle/build identity, strict code signatures, profile expiration, App Store entitlements and signing-certificate membership. It skips duplicate uploads already accepted by Apple and only reports success after the build is VALID, IN_BETA_TESTING and in Personal testing. Processing timeouts and validation failures exit nonzero. Reaching Processing alone is never success. The Transporter installer verifies Apple's installer signature and installs privately without root access.

```bash
python3 scripts/install-transporter.py  # optional alternative transport
bun scripts/upload-ios.ts <EAS-build-id> --verify-only  # read-only archive audit
bun scripts/upload-ios.ts <EAS-build-id>
bun scripts/testflight-status.ts
```

If the Expo cloud build allowance is exhausted, build on this Mac (Xcode, CocoaPods and fastlane required):

```bash
cd app
bunx eas-cli build -p ios --profile production --local --non-interactive --output ../server/data/build.ipa
cd ..
bun scripts/upload-ios.ts server/data/build.ipa --build-number=<reserved-build-number>
```

For a local retry after EAS has already reserved a build number, use `--profile production-local` to reuse that
number. Local uploads receive the same signature, identity and TestFlight-readiness checks as cloud artifacts.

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

Automated checks cover foreground permission fallback, queue promotion and pruning, pause, stale speech
callbacks, SQLite guide persistence, stable device identity, and connection recovery. The production JavaScript
bundle is checked with `bunx expo export --platform ios`.

Before relying on it during a walk, check GPS and relative directions on the phone, lock the screen during narration,
walk away from a queued place, and briefly disable data to confirm a saved guide remains available. Those physical
GPS, compass, audio, and battery checks cannot be completed in a simulator.

### Review history for pacing and coverage

After restarting the updated server and loading the updated app, append-only UTC daily JSONL archives live in `server/data/logs/YYYY-MM-DD.jsonl`. These are separate from the expiring/overwritten guide cache and have no automatic deletion. Back up this directory with `server/data/tours.sqlite`; it contains precise locations and full generated text.

Archives include server console log/info/warn/error/debug calls, generation start/progress/failure, every saved draft and final guide (full text, model, timings, word/character counts, and 200 m tile bounds), and outgoing socket messages with device, connection and last location context. Phone diagnostics retain incoming messages, requests, tile entry logs, playback starts/stops/completion, sentence text with live directions, GPS context, rate changes and pause requests. Sentence events record submission to the voice engine, not measured audible onset; simulator events are marked silent. Generation completion time is the archive timestamp; earlier streamed parts have their own timestamps.

Phone history is kept in the `diagnostics` table of `tours-cache.sqlite`, separately from guide eviction. Pending events upload through `/api/telemetry`, retry after connectivity failures, and are marked uploaded only after successful server persistence; uploaded records remain on the phone. Retries may create duplicate server events: deduplicate by device + session + event id. Device timestamps and server receive timestamps are both retained to identify clock differences. Deleting the app removes its local history; upload requires the app to run with connectivity.

Export a chronological file-day archive for review:

```sh
bun scripts/export-logs.ts 2026-11-16 > review.jsonl
```

Omit the date to export all days. Client batches are expanded into individual events; sort by `ts` for a combined device/server timeline. History starts with this implementation; earlier overwritten guides and unrecorded phone playback cannot be reconstructed. Native OS logs and audio recordings are not captured.


### Street areas and deeper narration (18 November 2026)

Street blocks are extracted from OpenStreetMap street geometry and sent to the phone as polygons.
Apple Maps still supplies places. Areas are cached on the server and saved with guides on the phone;
GPS must cross a boundary by 12 m before switching. Outside coverage, the original grid remains available.
The app prepares nearby areas and looks up to 400 m ahead while walking.

A short opening from supplied facts now streams while web research runs. The researched continuation
receives that opening so it can continue the story. Sparse map metadata no longer forces a 150-word
narrative: research can establish depth, with 600–900 words for rich areas and 250–450 where fewer facts
are available, without padding. Version 9 refreshes older short guides. Long player titles shrink and
can use two lines inside the sun's curved bounds.

Measured experiments and limitations are kept in `experimentation/`, which is local only (not in git).
These changes require the updated phone JavaScript bundle for street areas and the title layout.


### Prefetch by travel time

The app recalculates its research horizon from GPS movement speed and course on each accepted fix:
`distance = speed_m_per_s × (RESEARCH_TIME_S + 30 seconds)`, with a 200 m minimum when moving
and a 5 km maximum. It requests intervening blocks in travel order, before nearby side streets,
and loads street geometry along the same projected corridor. Stopped/unknown speeds and invalid
courses do not trigger forward fan-out; local/current blocks are still prepared.

`RESEARCH_TIME_S` defaults to **120 seconds**, the budget for discovery, research and writing.
The shared fallback constant is in `app/shared/geo.ts`. Set `RESEARCH_TIME_S=180` in `server/.env`
and restart the server when a slower model needs more lead. The server advertises the value on
connection; updated phones apply it on reconnect without another build. Accepted overrides are
positive seconds up to 900; invalid settings fall back to 120. The 30-second margin and distance
limits are in the shared `PREFETCH` settings.

With the default 150-second lead: walking at 1.4 m/s prepares about 210 m ahead, cycling at
7 m/s about 1.05 km, and driving at 20 m/s about 3 km. This predicts continued travel on the GPS
course; it does not know future turns. A cold start, changed direction, provider throttling,
server capacity or generation exceeding the budget can still leave a block unfinished. No timing
estimate can guarantee readiness if blocks are entered faster than the server can generate them.

### Replaceable research queue

Updated phones send a complete `tile_plan`: the current block plus at most two upcoming uncached
blocks. Each changed prediction replaces the previous plan. Queued work no longer wanted by any
phone is dropped before place discovery starts. Already-running work finishes and is cached;
another phone's demand keeps shared queued work alive. Disconnecting removes that phone's queued
demand. Finishing a guide refills the plan, and failures retry after 30 seconds.

The scheduler limits the entire discovery-to-narration pipeline to two concurrent jobs, with one
additional slot available for a current block. Running stale jobs can therefore temporarily coexist
with the new three-block plan, but unstarted jobs cannot accumulate from past turns. Old clients
remain compatible with individual tile requests; the replaceable plan requires the updated app.

For isolated cold-cache performance tests, `TOURS_DB_PATH` selects a separate SQLite file. The live
route runner accepts `--db <path>` to inspect the same snapshot's initial cache state. Do not infer
cold readiness from a rerun against guides generated in an earlier test.
