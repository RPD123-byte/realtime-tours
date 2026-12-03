# Realtime Tours

Walk around anywhere; your iPhone narrates a live, researched audio tour of the street block you're standing on, with live relative directions (*"to your right"*, *"about 40 metres ahead"*), Apple Look Around street views, and walking handoffs to nearby landmarks.

Your **Mac** runs the Bun server (Apple MapKit place discovery, OpenStreetMap street blocks + building outlines, Wikipedia/Wikidata enrichment, Claude narrative generation, and Mac GPU Kokoro TTS), and your **iPhone** (distributed via **TestFlight**—not the public App Store) connects privately over **Tailscale**—no public internet exposure, no domains to buy, and no third-party tunnels.

```
setup.sh     One-command first-time Mac setup (deps, Swift helpers, tsnet proxy, Kokoro venv, LaunchAgents)
app/         Expo iOS app: GPS/barometer/compass → WebSocket → Reader UI + Lantern + audio playback
server/      Bun server: SQLite cache, street blocks, Apple MapKit (native/), OSM/Wikipedia, Claude queue, Mac Kokoro TTS, Tailscale proxy (tsproxy/)
app/shared/  Tile & street-block geometry, relevance/direction math, wire types (symlinked at ./shared)
scripts/     Mac LaunchAgents manager (server + virtual realtime-tours Tailscale node) and connectivity check
```

---

## Quick Start (First-Time Setup)

### 1. Mac Prerequisites
Make sure these are installed on the Mac that will run the server:
- **macOS 26+** with **Xcode Command Line Tools** (`xcode-select --install`) — required for the native Apple MapKit helpers (place discovery, Look Around snapshots, walking directions).
- **[Bun](https://bun.sh)** (`curl -fsSL https://bun.sh/install | bash`).
- **[Go](https://go.dev)** (`brew install go`) — builds the dedicated `realtime-tours` Tailscale virtual-node proxy (`server/tsproxy/`), so your Mac keeps its own Tailscale hostname untouched.
- **[Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code)** signed into your Claude account (`claude login`).
- **FFmpeg** (`brew install ffmpeg`) — encodes Mac Kokoro narration audio to MP3.
- **Python 3** (3.11+) — runs the Mac Kokoro TTS worker (`server/src/media/speak.py`).

### 2. Enable Tailscale on Your iPhone (One-Time, ~2 Minutes)
Tailscale's Personal plan is **$0 forever** (up to 6 users, unlimited personal devices) and keeps your server completely private. Your Mac does **not** need its Tailscale hostname renamed (or even the Mac Tailscale app running)—Realtime Tours runs its own lightweight virtual Tailscale node named **`realtime-tours`**.

1. **Install Tailscale on your iPhone** (App Store), **Log in** with a personal Apple/Google/GitHub account, tap **Allow** on the iOS VPN prompt, and toggle Tailscale **ON**.
2. **Enable MagicDNS & HTTPS Certificates** (required so iOS accepts `https://` and `wss://`):
   - Open **[login.tailscale.com/admin/dns](https://login.tailscale.com/admin/dns)**.
   - Ensure **MagicDNS** is enabled.
   - Click **Enable HTTPS Certificates**.

### 3. Run Setup on Your Mac (One Command)
```bash
./setup.sh
```

This single script automatically:
- Verifies all required Mac tools are installed.
- Installs dependencies for `server/` and `app/`.
- Builds the native Swift Apple MapKit helpers (`server/native/`) and the dedicated Tailscale proxy (`server/tsproxy/`).
- Sets up the Mac Kokoro TTS Python environment (`server/tts/.venv`) for fast GPU narration (pass `--skip-tts` to skip installing the Python venv).
- Prompts you once with a Tailscale sign-in link to authorize the virtual **`realtime-tours`** node (your Mac keeps its own Tailscale name, e.g. `macbook-pro-5`).
- Installs and starts the **`com.realtimetours.server`** and **`com.realtimetours.tsproxy`** macOS user LaunchAgents (restart automatically on crash/login, prevent idle sleep with `caffeinate -i`, and serve `https://realtime-tours.<your-tailnet>.ts.net` privately to `http://127.0.0.1:8787`).

*(Pass `--no-services` to install dependencies and build helpers without starting the LaunchAgents.)*

> **Keep the Mac reachable:** Keep the Mac powered, connected to the internet, and its lid open while walking. Logs live in `~/.config/realtime-tours/com.realtimetours.server.log` and `com.realtimetours.tsproxy.log` (owner-only).

To restart or remove the background services later:
```bash
python3 scripts/mac-services.py           # reinstall / restart server + Tailscale proxy LaunchAgents
python3 scripts/mac-services.py --remove  # stop and remove both LaunchAgents
bun scripts/verify-tailscale.ts           # re-verify HTTPS /health and WebSocket welcome (requires Mac Tailscale on)
```

### 4. Install & Connect the iPhone App

**Realtime Tours is distributed via TestFlight (not the public App Store):**
1. Install Apple's **[TestFlight](https://apps.apple.com/app/testflight/id899247664)** app on your iPhone.
2. Open your TestFlight invite link and install **Realtime Tours**.

*(For local development or building from source over USB instead of TestFlight—note that **Expo Go cannot narrate** because audio playback and Look Around use native iOS modules:)*
```bash
cd app && bunx expo run:ios --device
```

On your iPhone:
1. Make sure **Tailscale is toggled ON** in the Tailscale app (tip: enable **VPN On Demand** in the Tailscale iOS app so it stays connected seamlessly across Wi-Fi and cellular).
2. Open **Realtime Tours** and grant permissions when prompted:
   - **Location → Always** — required so narration keeps following you between blocks while your phone is locked in your pocket (*While Using* works while the app stays open on screen).
   - **Motion & Fitness** — used by the barometer (pauses street directions when you go upstairs/indoors) and the low-power step counter (wakes GPS when you start walking again).
3. **Connecting to your Mac (automatic):**
   - On launch, the app automatically looks up **`realtime-tours`** over Tailscale MagicDNS (`wss://realtime-tours.<your-tailnet>.ts.net/ws`)—zero configuration needed.

---

## Manual Development Session

If you want to run the server in a foreground terminal instead of the LaunchAgents:
```bash
python3 scripts/mac-services.py --remove          # free port 8787 first
server/tsproxy/bin/tsproxy &                      # keep virtual realtime-tours HTTPS proxy active
cd server && bun --env-file=.env run src/index.ts
```

And for the iOS Simulator (muted audio output; simulate locations via Xcode Simulator → Features → Location):
```bash
cd app && bunx expo run:ios
```

Useful dev tools:
- `bun --env-file=.env run cli/sim.ts --speed 3` (in `server/`) — simulated phone walking Copenhagen (`Nørreport → Nyhavn`). Add `--url wss://realtime-tours.<tailnet>.ts.net/ws` to test through the Tailscale proxy.
- `bun --env-file=.env run cli/prewarm.ts [lat lng]` — pre-cache OpenStreetMap areas around coordinates.
- `bun --env-file=.env run cli/tile-cli.ts 55.6858 12.5773` — run one block end-to-end and print Claude's guide.
- `curl localhost:8787/api/status` — queue state, recent tiles, and connected devices (loopback-only; returns `404` over Tailscale).

In dev builds (`__DEV__`), the top-left button opens **Connection & diagnostics** (live server status, upstairs/barometer test toggle, block states, and event log).

---

## Troubleshooting & Recovery

When the iPhone shows **"Reconnecting to Mac…"**:
1. **Check the Mac server locally:** `curl http://127.0.0.1:8787/health` — if no answer, check `~/.config/realtime-tours/com.realtimetours.server.log` and re-run `python3 scripts/mac-services.py`.
2. **Check the `realtime-tours` Tailscale proxy:** Check `~/.config/realtime-tours/com.realtimetours.tsproxy.log` and verify **`realtime-tours`** appears online in your [Tailscale Admin Console](https://login.tailscale.com/admin/machines).
3. **Check Tailscale on the iPhone:** Open the Tailscale iOS app and verify it is **Connected** and logged into the same tailnet as `realtime-tours`.

---

## Configuration (`server/.env`)

All settings are optional; sensible defaults are built in:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Local Bun HTTP/WebSocket port (`tsproxy` forwards HTTPS `:443` → this port). |
| `NARRATIVE_MODEL` | `sonnet` | Claude CLI model used for research & story writing. |
| `CLAUDE_CONCURRENCY` | `2` | Max concurrent background block generations (+1 reserved slot for the block you're standing in). |
| `RESEARCH_TIME_S` | `120` | Lead-time budget (seconds) advertised to phones for speed-based corridor prefetching. |
| `NEW_TILES_PER_IP_HOUR` / `NEW_TILES_PER_DAY` | `80` / `500` | Per-client hourly and server-wide daily cap on new Claude block generations. |
| `TOURS_DB_PATH` | `server/data/tours.sqlite` | Override SQLite database path (useful for cold-cache tests). |
| `TTS_PYTHON` | `server/tts/.venv/bin/python` | Python binary for the Mac Kokoro TTS worker. |
| `ENABLE_LOGGING` | `false` | Set to `1` (in `server/.env` and/or when building `app/`) to enable daily JSONL audit logs and phone diagnostic uploads. |

---

## How It Works

### Street Blocks, Places & Stories
- **Street areas (`server/src/geo/areas.ts`):** OpenStreetMap street geometry is extracted into real street-bounded block polygons (cached in `server/data/areas/`) and sent once per connection. GPS must cross a street boundary by 12 m before switching blocks; a 200 m grid fallback is used outside street coverage.
- **Discovery & enrichment (`server/src/geo/apple-places.ts`, `server/src/pipeline/enrich.ts`, `server/src/geo/buildings.ts`, `server/src/pipeline/notability.ts`):** Native Mac MapKit discovers places in the block; OSM building outlines are matched to places for accurate wall distances and line-of-sight hints; Wikidata/Wikipedia supply photos, descriptions, heights, and sitelink fame scores.
- **Narratives (`server/src/pipeline/story.ts`, `server/src/pipeline/storyspec.ts`):** One researched narrative per block—a quick fact-grounded opening streams while Claude web research runs, followed by connected story threads. Completed guides are cached in SQLite (`server/data/tours.sqlite`) and synced to the phone (offline SQLite cache, 30-day TTL).
- **Replaceable prefetch queue (`server/src/pipeline/research-queue.ts`):** The phone calculates a speed-based travel horizon (`speed × (RESEARCH_TIME_S + 30 s)`, 200 m–5 km) and sends a 3-block `tile_plan`; queued blocks no longer on your path are dropped automatically.

### Narration, Live Directions & Audio
- **Mac GPU Kokoro TTS (`server/src/media/speech.ts`, `server/src/media/speak.py`):** Sentences are rendered once on the Mac's GPU (`af_heart`, 24 kHz MP3 with word timestamps) and cached in SQLite, then streamed to the phone for pitch-preserving playback via `react-native-audio-api`.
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

Logging is disabled by default. Set `ENABLE_LOGGING=1` to write append-only daily server + phone diagnostic logs to `server/data/logs/YYYY-MM-DD.jsonl`.
