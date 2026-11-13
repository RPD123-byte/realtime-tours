# Realtime Tours — Original spec and implementation notes

The current implementation and run/install instructions are in [README.md](README.md). The initial design below
predates these agreed changes: OpenStreetMap + Wikipedia replace Google Places; edge prefetch is 40 m with
80/160 m heading prefetch; narration stays on the phone, introduces places with live relative directions, promotes
nearby queued places, and drops stale stories. The phone now has a bounded SQLite cache and foreground GPS
fallback. Android's map uses OpenStreetMap without a Google key; iPhone uses Apple Maps. Per-device IDs are
persistent, while the authentication token is shared. Mac services restart automatically. TestFlight/APK builds
are configured; physical walk and locked-screen validation remain device tests.

A phone app that knows where you are on foot and shows a live, AI-written guide to the places in the
~200 m square around you. The layout changes with the place (a museum block looks different from a food street).
A Mac on your desk does the AI work using your local Claude Code subscription and reaches the phones through ngrok.

---

## 1. Architecture

```
 Phone (Expo app, iOS + Android)                Mac (always on)
 ┌───────────────────────────────┐   WSS via    ┌──────────────────────────────────────────┐
 │ GPS (CoreLocation / Fused)    │   ngrok      │ Bun server                               │
 │ Tile math + edge trigger      │──────────────▶│  1. tile lookup in SQLite (cache hit?)   │
 │ Local cache (SQLite) of tiles │◀──────────────│  2. miss → Google Places Nearby (New)    │
 │ Generative-layout renderer    │  tile_ready   │  3. → job queue → `claude -p` (Sonnet)   │
 └───────────────────────────────┘              │     with WebSearch + JSON schema         │
                                                │  4. store TileGuide, push to phone       │
                                                └──────────────────────────────────────────┘
```

There is one AI path: **a tile request that misses the cache**. Everything else is a cache read.

## 2. Spatial model: 200 m square tiles

- World is cut into a fixed grid of 200 m × 200 m cells. Tile id = `"{ix}:{iy}"` where
  `ix = floor(x_m / 200)`, `iy = floor(y_m / 200)` in Web-Mercator metres, corrected by `cos(lat)` so cells are
  ~200 m on the ground. (S2 or H3 are alternatives; a plain grid is simpler and squares are what we want.)
- Because the grid is fixed, the same tile id comes from every phone. That is what makes caching work.
- **Primary key:** `tile_id`. **Spatial index:** an SQLite R*Tree on each place's lat/lng, for "what is within
  X m of me" inside and across tiles.

### When the phone asks for a tile (runs on the phone)
1. On every GPS fix: compute current tile. If it is not in the phone's cache → `tile_request` (priority high).
2. **Edge prefetch:** if you are within **20 m** of a tile edge, request the neighbour across that edge
   (within 20 m of a corner → the 3 neighbours). Priority normal.
3. **Heading prefetch (v1.1):** at walking speed, also request the tile 1–2 ahead along your heading.
4. Ignore fixes with `horizontalAccuracy > 50 m` for triggering (they jitter across edges). Debounce: one request
   per tile per 10 min.

At 1.4 m/s, 20 m is ~14 s of warning; a cold tile takes roughly 30–90 s (see §5), so the edge prefetch alone
will often be late on a first visit. Heading prefetch and a larger trigger distance (40–60 m) fix that. We should
tune this with real walks.

## 3. Phone ↔ Mac protocol

**Transport: WebSocket (WSS) over ngrok, not UDP.** Reasons:
- ngrok tunnels HTTP/TLS/TCP only. It does not carry UDP.
- The traffic is low: a GPS fix every 1–5 s is a few hundred bytes. UDP's speed advantage doesn't matter here,
  and the replies (tile guides, 20–100 KB) must arrive whole, so we'd need TCP for those anyway.
- Expo/React Native has WebSocket built in. UDP would need a native module.

Messages (JSON):
```jsonc
// phone → mac
{ "t": "hello", "device_id": "...", "app_version": "0.1.0" }
{ "t": "fix", "lat": 37.77, "lng": -122.41, "acc": 8, "heading": 92, "speed": 1.3, "ts": 1731... } // optional, for live view/logging
{ "t": "tile_request", "tile_id": "-65812:25407", "priority": "high" | "normal" }
// mac → phone
{ "t": "tile_status", "tile_id": "...", "state": "cached" | "queued" | "running" | "failed", "eta_s": 40 }
{ "t": "tile_ready", "tile_id": "...", "guide": TileGuide }
```
**Several phones at once.** Each phone is identified by `device_id` + a per-device token sent in `hello`,
not by IP. Behind ngrok every connection arrives from ngrok's IP, and phones on the same Wi‑Fi share one public IP,
so IP can't tell devices apart. The server keeps one session object per socket (current tile, pending requests,
last fix). The tile cache is shared on purpose: if two phones walk the same street, the second gets it instantly.
If two phones ask for the same uncached tile, the server runs Claude once and sends the result to both.
Reconnects: the phone resends `hello` + its current tile; the server re-sends anything that finished meanwhile.

A persistent URL: ngrok's free plan includes one static dev domain (`ngrok http --url=<name>.ngrok-free.app 8787`).
Protect it with a shared token in the `hello` message, since anyone with the URL could otherwise spend your
Claude and Google quota.

## 4. Data store (SQLite, on the Mac via `bun:sqlite`; phone keeps a small mirror)

```sql
CREATE TABLE tiles (
  tile_id TEXT PRIMARY KEY,
  center_lat REAL, center_lng REAL,
  status TEXT,             -- pending | running | ready | failed
  guide_json TEXT,         -- TileGuide
  places_hash TEXT,        -- hash of Google place_ids; changes → re-run
  model TEXT, created_at INTEGER, expires_at INTEGER   -- TTL ~30 days
);
CREATE TABLE places (
  place_id TEXT PRIMARY KEY, tile_id TEXT, name TEXT, lat REAL, lng REAL,
  types TEXT, rating REAL, google_json TEXT, enriched_json TEXT
);
CREATE VIRTUAL TABLE places_rtree USING rtree(id, min_lat, max_lat, min_lng, max_lng);
```
A place is enriched once and reused even if a neighbouring tile is later regenerated.

## 5. AI path (Mac)

0. **Why a places API at all.** GPS only produces coordinates. Neither the phone nor its GPS has a list of what is
   at those coordinates, so we need a place database to tell Claude what's in the tile. Web search alone is bad at
   "everything within this 200 m square". Options: Google Places (best coverage, ratings, photos; paid with a
   monthly free allowance), Apple Maps Server API (free with your developer account, no photos), or OpenStreetMap
   + Wikimedia (free, very good in Copenhagen, weaker photos). Default below: Google.
1. **Places fetch.** Google Places API (New) `searchNearby` with a 142 m circle (covers the 200 m square),
   then drop results outside the square. It returns at most 20 places per call, so busy tiles are split into
   4 sub-squares of 100 m. Fields: id, displayName, location, types, rating, userRatingCount, editorialSummary,
   photos, regularOpeningHours, googleMapsUri.
2. **Claude run.** A queue with N=2–3 concurrent workers spawns:
   ```bash
   claude -p "$PROMPT" --model sonnet --output-format json --json-schema "$(cat schema.json)" \
     --allowedTools "WebSearch,WebFetch"
   ```
   Fresh process per tile = fresh session. Claude decides which places are worth including, searches the web for
   each, and returns the schema below.
3. Images: prefer Google Place Photos (licensed for display in the app, reliable). Claude may add
   Wikimedia Commons URLs it finds. We don't hot-link random web images.

Timing estimate (unverified, to measure): Places ~1 s; Claude with ~8 web searches ~30–90 s.

### Prompt (literal)
```
You are writing a walking-tour guide for one 200 m × 200 m city block.
Tile bounds: {sw_lat},{sw_lng} to {ne_lat},{ne_lng}. Local time: {local_time}.
Here are the places Google Maps lists inside the tile (JSON): {places_json}

1. Choose the places a curious visitor on foot would actually want to know about: landmarks, history,
   architecture, notable food, art, views, odd local stories. Skip chains, ATMs, offices and parking unless
   something is genuinely interesting about them. Include at most 12. You may add one place that is not in the
   list if web search shows it is inside the bounds (e.g. a plaque or mural); give its coordinates.
2. For each chosen place, search the web and write facts you found, not guesses. Put the URLs you used in sources.
3. Compose the screen as a list of blocks (see schema). Open with a one-sentence lede that names the 2–3 best
   places. Group the rest into carousels with short, specific titles (e.g. "Royal Copenhagen", "Coffee nearby"),
   not generic ones. Add an "honest take": a plain opinion on what to do here and what to skip.
   End with a map block. Pick the order and grouping that suit this block.
4. For each place write a narration of 30–60 seconds spoken aloud: conversational, starts with where to look
   ("The red building on your left…"), no lists, no URLs.
Return only JSON that matches the schema.
```

### Output schema (TileGuide)
```jsonc
{
  "tile_id": "string",
  "summary": "1–2 sentences: what this block is",
  "vibe": "historic | food | nature | nightlife | arts | civic | shopping | residential | mixed",
  "theme": { "accent": "#hex", "highlight": "#hex" },
  "blocks": [   // rendered top to bottom; Claude chooses order, count and grouping
    { "type": "lede", "text": "If it's your first time here, start with X and Y…", "highlight": ["X", "Y"] },
    { "type": "carousel", "title": "Best first stops", "size": "large | small", "place_ids": ["..."] },
    { "type": "take", "title": "My honest take", "text": "…" },
    { "type": "map", "title": "See them on a map", "place_ids": ["..."] }
  ],
  "tile_narration": "20–30 s spoken intro to the block, played when you enter it",
  "places": [{
    "place_id": "google id or null",
    "name": "string", "lat": 0, "lng": 0,
    "category": "string",
    "icon": "castle | tower | anchor | museum | church | park | food | coffee | bar | art | shop | monument",
    "tags": ["Harbor", "Classic"],          // ≤ 2, shown under the card
    "one_liner": "≤ 90 chars, shown on the card",
    "narration": "30–60 s spoken script",
    "description": "2–4 sentences",
    "why_stop": "the reason to walk over",
    "fun_fact": "string or null",
    "best_time": "e.g. 'sunset', 'weekday mornings', or null",
    "time_needed_min": 5,
    "price_level": "free | $ | $$ | $$$ | null",
    "images": [{ "url": "string", "source": "google | wikimedia", "credit": "string" }],
    "sources": ["url"],
    "importance": 1
  }],
  "suggested_route": ["place_id or name, in walking order"]
}
```

## 6. Phone app

- **Expo (React Native), one codebase.** `expo-location` for foreground + background location,
  `expo-task-manager` for background fixes, `expo-sqlite` for the local tile cache, `react-native-maps` for the map.
- **Screens:**
  1. *Now*: the current tile's guide, rendered with the layout Claude picked. Shows a quiet "preparing next block…"
     state when a tile is running.
  2. *Map*: you, the tile grid (debug toggle), place pins; tap a pin → place sheet.
  3. *Place sheet*: images, description, fun fact, sources, "Open in Google Maps".
- **Generative layout, constrained.** Claude composes the screen from four native block types; the app renders
  them. Claude does not write UI code. Taken from Monogram's travel answer (screenshots, Nov 2026):
  - *Lede*: one large sentence in regular weight, place names on a soft yellow highlight. It's an answer, not a heading.
  - *Carousel*: bold section title, horizontally scrolling photo cards with large rounded corners, a bookmark on
    the photo, then name (semibold), a two-line grey description, and "Tag · Tag". Large and small card sizes.
    The next card peeks in at the right edge so you know it scrolls.
  - *Take*: "My honest take" — a plain paragraph of opinion, including what to skip. This gives it a voice.
  - *Map*: rounded inset map, orange circular pins with a category icon and a label.
  - Chrome: floating round glass buttons top-left (menu, back/forward) and top-right (share, saved); content
    scrolls under them. Light, warm off-white background, lots of space, photos carry the colour.
  What changes per place: which blocks, their order, the titles, the grouping, and the accent/highlight colour.
  What stays fixed: type, spacing, card shapes. Monogram feels calm and editorial, like a well-travelled friend;
  we keep that and add one thing it doesn't have: it updates as you walk.
- **Bottom bar:** instead of Monogram's "Ask" field, a now-playing bar: place name, play/pause, skip. Mic for
  asking questions about what's around you is v1.1.
- **Audio.** On entering a new tile, play `tile_narration`; when you come within ~30 m of a place
  (and are moving slowly), queue its `narration`. Voice: on-device TTS first (`expo-speech`, free, instant,
  works offline). The agreed implementation keeps speech on the phone; no Mac-generated audio is streamed.
  Background audio needs `UIBackgroundModes: audio`. Text always mirrors what's being spoken.

## 7. Builds and install

- **iOS / TestFlight:** needs a paid Apple Developer account ($99/yr). `eas build -p ios` then `eas submit`.
  Internal testers (up to 100 people on your App Store Connect team) get builds without Apple review, usually
  within ~15–30 min of upload. Background location needs the `UIBackgroundModes: location` key and usage strings.
- **Android:** `eas build -p android --profile preview` produces an `.apk`. Send the link; the phone asks once to
  allow "Install unknown apps" for the browser. No store and no review.
- Fastest dev loop: Expo dev build on your own phone over the ngrok URL.

## 8. Milestones (step by step, review after each)

1. Mac server: tile math, SQLite, Places fetch, one `claude -p` run printing a TileGuide for a hard-coded tile
   (first test area: Nørre Voldgade / Nørreport, Copenhagen — Ørstedsparken, Rosenborg and the Round Tower are in walking range).
2. WebSocket + ngrok + auth token; simulate a walk from a GPX file.
3. Expo app: location → tile requests → render one fixed layout.
4. The four block types + accent colour from Claude, then audio narration.
5. Background location, edge/heading prefetch tuning on a real walk.
6. EAS builds → TestFlight + APK.

## 9. Risks

- **Claude subscription use.** Running `claude -p` from your Mac for yourself is fine. Serving other people's
  phones from your personal subscription may break Anthropic's consumer terms and will hit rate limits. For
  friends/testers, switching to an API key is the safe path. Worth deciding before sharing widely.
- Google Places cost: Nearby Search (New) with photo/editorial fields is a paid SKU per call; ~4 calls per busy
  tile. Caching by tile keeps this small for personal use.
- First-visit latency (§2). Cache warms quickly in places you walk often.
- Mac must stay awake and online.
