# Realtime Tours

Walk around anywhere; your iPhone narrates a live, researched audio tour of the street block you're standing on, with live relative directions (*"to your right"*, *"about 40 metres ahead"*), Apple Look Around street views, and walking handoffs to nearby landmarks.

Your **Mac** runs the Bun server (Apple MapKit place discovery, OpenStreetMap street blocks + building outlines, Wikipedia/Wikidata enrichment, Claude narrative generation, and Mac GPU Kokoro TTS), and your **iPhone** connects privately over **Tailscale**—no public internet exposure, no domains to buy, and no third-party tunnels.

```
setup.sh     One-command first-time Mac setup (deps, Swift helpers, Kokoro venv, LaunchAgent, Tailscale)
app/         Expo iOS app: GPS/barometer/compass → WebSocket → Reader UI + Lantern + audio playback
server/      Bun server: SQLite cache, street blocks, Apple MapKit (native/), OSM/Wikipedia, Claude queue, Mac Kokoro TTS
app/shared/  Tile & street-block geometry, relevance/direction math, wire types (symlinked at ./shared)
scripts/     Mac LaunchAgent + Tailscale Serve manager and Tailscale connectivity check
```

---

## Quick Start (First-Time Setup)

### 1. Mac Prerequisites
Make sure these are installed on the Mac that will run the server:
- **macOS 26+** with **Xcode Command Line Tools** (`xcode-select --install`) — required for the native Apple MapKit helpers (place discovery, Look Around snapshots, walking directions).
- **[Bun](https://bun.sh)** (`curl -fsSL https://bun.sh/install | bash`).
- **[Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code)** signed into your Claude account (`claude login`).
- **FFmpeg** (`brew install ffmpeg`) — encodes Mac Kokoro narration audio to MP3.
- **Python 3** (3.11+) — runs the Mac Kokoro TTS worker (`server/tts/speak.py`).
- **[Tailscale](https://tailscale.com/download/mac)** (free Personal plan).

### 2. Connect Your Mac & iPhone on Tailscale (One-Time, ~2 Minutes)
Tailscale's Personal plan is **$0 forever** (up to 6 users, unlimited personal devices) and keeps your server completely private.

1. **Install Tailscale on your Mac** (Mac App Store or [tailscale.com/download/mac](https://tailscale.com/download/mac)), open it, and **Log in** with a personal Apple/Google/GitHub account.
2. **Install Tailscale on your iPhone** (App Store), **Log in** with the **same account**, tap **Allow** on the iOS VPN prompt, and toggle Tailscale **ON**.
3. **Enable MagicDNS & HTTPS Certificates** (required so iOS accepts `https://` and `wss://`):
   - Open **[login.tailscale.com/admin/dns](https://login.tailscale.com/admin/dns)**.
   - Ensure **MagicDNS** is enabled.
   - Click **Enable HTTPS Certificates**.
4. *(Optional — for 100% zero-config auto-connect on any iPhone)*:
   - Open **[login.tailscale.com/admin/machines](https://login.tailscale.com/admin/machines)**, click `...` next to your Mac → **Edit machine name**, and rename it to **`realtime-tours`**.
   - If you prefer to keep your Mac's existing name (e.g. `macbook-pro-5`), that works too—you just enter that one word in the iPhone app once (or local builds from your Mac auto-detect it automatically).

### 3. Run Setup on Your Mac (One Command)
```bash
./setup.sh
```

This single script automatically:
- Verifies all required Mac tools are installed.
- Installs dependencies for `server/` and `app/`.
- Builds the native Swift Apple MapKit helpers (`server/native/`).
- Sets up the Mac Kokoro TTS Python environment (`server/tts/.venv`) for fast GPU narration (pass `--skip-tts` to skip and rely on on-device Kokoro).
- Installs and starts the **`com.realtimetours.server`** macOS user LaunchAgent (restarts automatically on crash/login and runs under `caffeinate -i` to prevent idle sleep).
- Configures **`tailscale serve --bg --yes 8787`** so `https://<your-mac>.<your-tailnet>.ts.net` proxies privately to `http://127.0.0.1:8787` (persists inside Tailscale across reboots).
- Verifies HTTPS `/health` and WebSocket `welcome` end-to-end over Tailscale.

*(Pass `--no-services` to install dependencies and build helpers without starting the LaunchAgent or Tailscale Serve.)*

> **Keep the Mac reachable:** Keep the Mac powered, connected to the internet, and its lid open while walking. Logs live in `~/.config/realtime-tours/com.realtimetours.server.log` (owner-only).

To restart or remove the background service later:
```bash
python3 scripts/mac-services.py           # reinstall / restart LaunchAgent + Tailscale Serve
python3 scripts/mac-services.py --remove  # stop LaunchAgent and disable Tailscale Serve
bun scripts/verify-tailscale.ts           # re-verify HTTPS /health and WebSocket welcome
```

### 4. Install & Connect the iPhone App

Build and install on your iPhone over USB (requires a native build—**Expo Go cannot narrate** because Kokoro and Look Around use native iOS modules):
```bash
cd app && bunx expo run:ios --device
```

On your iPhone:
1. Make sure **Tailscale is toggled ON** in the Tailscale app (tip: enable **VPN On Demand** in the Tailscale iOS app so it stays connected seamlessly across Wi-Fi and cellular).
2. Open **Realtime Tours** and grant permissions when prompted:
   - **Location → Always** — required so narration keeps following you between blocks while your phone is locked in your pocket (*While Using* works while the app stays open on screen).
   - **Motion & Fitness** — used by the barometer (pauses street directions when you go upstairs/indoors) and the low-power step counter (wakes GPS when you start walking again).
3. **Connecting to your Mac (automatic):**
   - On launch, the app resolves the server in order:
     1. A saved Tailscale Mac name or URL in Settings (if you set one).
     2. Automatic Tailscale MagicDNS lookup for **`realtime-tours`** (`realtime-tours.<your-tailnet>.ts.net`).
     3. Build-time default from `app/app.config.ts` (automatically detects your Mac's Tailscale hostname during local builds, or reads `TOURS_URL` if set).
   - If the app can't reach your Mac yet (e.g., you kept your Mac's default name like `macbook-pro-5`), an input box appears on the waiting screen: type your Mac's **1-word Tailscale name** and tap **Save**. iOS MagicDNS automatically expands it to `wss://<name>.<your-tailnet>.ts.net/ws` and remembers it across updates.

---

## Manual Development Session

If you want to run the server in a foreground terminal instead of the LaunchAgent:
```bash
python3 scripts/mac-services.py --remove          # free port 8787 first
tailscale serve --bg --yes 8787                   # keep Tailscale HTTPS proxy active
cd server && bun --env-file=.env run src/index.ts
```

And for the iOS Simulator (muted audio output; simulate locations via Xcode Simulator → Features → Location):
```bash
cd app && bunx expo run:ios
```

Useful dev tools:
- `bun --env-file=.env run cli/sim.ts --speed 3` (in `server/`) — simulated phone walking Copenhagen (`Nørreport → Nyhavn`). Add `--url wss://<tailscale-host>/ws` to test through Tailscale Serve.
- `bun --env-file=.env run cli/prewarm.ts [lat lng]` — pre-cache OpenStreetMap areas around coordinates.
- `bun --env-file=.env run cli/tile-cli.ts 55.6858 12.5773` — run one block end-to-end and print Claude's guide.
- `curl localhost:8787/api/status` — queue state, recent tiles, and connected devices (loopback-only; returns `404` over Tailscale Serve).

In dev builds (`__DEV__`), the top-left button opens **Connection & diagnostics** (live Tailscale server switcher, upstairs/barometer test toggle, block states, and event log).

---

## Troubleshooting & Recovery

When the iPhone shows **"Reconnecting to Mac…"**:
1. **Check the Mac server locally:** `curl http://127.0.0.1:8787/health` — if no answer, check `~/.config/realtime-tours/com.realtimetours.server.log` and re-run `python3 scripts/mac-services.py`.
2. **Check Tailscale Serve:** `tailscale serve status` and `bun scripts/verify-tailscale.ts` — verify `https://<mac>.<tailnet>.ts.net` proxies to `http://127.0.0.1:8787`.
3. **Check Tailscale on the iPhone:** Open the Tailscale iOS app and verify it is **Connected** and logged into the same tailnet as your Mac.
4. **Check your Mac's Tailscale name:** Run `tailscale status` on your Mac; if it isn't `realtime-tours`, enter that short name (e.g. `macbook-pro-5`) in the app's server field.

---

## Configuration (`server/.env`)

All settings are optional; sensible defaults are built in:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Local Bun HTTP/WebSocket port (`tailscale serve` proxies HTTPS `:443` → this port). |
| `PLACE_PROVIDER` | `apple` | Place discovery backend (`apple` uses Mac MapKit; `osm` uses OpenStreetMap Overpass). |
| `NARRATIVE_MODEL` | `sonnet` | Claude CLI model used for research & story writing. |
| `CLAUDE_CONCURRENCY` | `2` | Max concurrent background block generations (+1 reserved slot for the block you're standing in). |
| `RESEARCH_TIME_S` | `120` | Lead-time budget (seconds) advertised to phones for speed-based corridor prefetching. |
| `NEW_TILES_PER_IP_HOUR` / `NEW_TILES_PER_DAY` | `80` / `500` | Per-client hourly and server-wide daily cap on new Claude block generations. |
| `TOURS_DB_PATH` | `server/data/tours.sqlite` | Override SQLite database path (useful for cold-cache tests). |
| `TTS_PYTHON` | `server/tts/.venv/bin/python` | Python binary for the Mac Kokoro TTS worker. |

---

## How It Works

### Street Blocks, Places & Stories
- **Street areas (`server/src/geo/areas.ts`):** OpenStreetMap street geometry is extracted into real street-bounded block polygons (cached in `server/data/areas/`) and sent once per connection. GPS must cross a street boundary by 12 m before switching blocks; a 200 m grid fallback is used outside street coverage.
- **Discovery & enrichment (`server/src/providers/apple-places.ts`, `server/src/pipeline/enrich.ts`, `server/src/geo/buildings.ts`, `server/src/pipeline/notability.ts`):** Native Mac MapKit discovers places in the block; OSM building outlines are matched to places for accurate wall distances and line-of-sight hints; Wikidata/Wikipedia supply photos, descriptions, heights, and sitelink fame scores.
- **Narratives (`server/src/pipeline/story.ts`, `server/src/pipeline/storyspec.ts`):** One researched narrative per block—a quick fact-grounded opening streams while Claude web research runs, followed by connected story threads. Completed guides are cached in SQLite (`server/data/tours.sqlite`) and synced to the phone (offline SQLite cache, 30-day TTL).
- **Replaceable prefetch queue (`server/src/pipeline/research-queue.ts`):** The phone calculates a speed-based travel horizon (`speed × (RESEARCH_TIME_S + 30 s)`, 200 m–5 km) and sends a 3-block `tile_plan`; queued blocks no longer on your path are dropped automatically.

### Narration, Live Directions & Audio
- **Mac GPU Kokoro TTS (`server/src/media/speech.ts`, `server/tts/speak.py`):** Sentences are rendered once on the Mac's GPU (`af_heart`, 24 kHz MP3 with word timestamps) and cached in SQLite, with on-device Kokoro (`react-native-executorch`) kept only as an offline fallback.
- **Live inline cues (`app/src/lib/inline.ts`, `app/shared/subject.ts`):** Just before a place name is spoken, the phone checks your live GPS position, compass/course, and OSM building walls to insert natural cues (*"That's to your right."*, *"About 40 metres ahead, past the buildings in between."*).
- **Indoor & relevance awareness (`app/src/lib/level.ts`, `app/shared/subject.ts`):** The barometer detects going upstairs/indoors and suppresses street directions; walking away from every subject in a playing part cleanly stops it.
- **Reader UI (`app/src/reader/Reader.tsx`, `GroundLine.tsx`, `Lantern.tsx`):** Full-screen book-like transcript highlighting the spoken sentence, inline Apple Look Around street views, swipe left/right through story history, and Lantern on the ground line (tap to pause/play, press & drag to scrub).

---

## Verification & Logs

```bash
# Server tests, typecheck & lint
cd server && bun test && bun run typecheck && bun run lint && cd ..

# App typecheck & lint
cd app && bunx tsc --noEmit && bunx expo lint && cd ..

# Live Tailscale connectivity check
bun scripts/verify-tailscale.ts
```

Append-only daily server + phone diagnostic logs are stored locally in `server/data/logs/YYYY-MM-DD.jsonl`.
