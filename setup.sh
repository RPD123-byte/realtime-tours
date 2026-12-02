#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKIP_TTS=0
NO_SERVICES=0

usage() {
  cat <<'EOF'
Usage: ./setup.sh [options]

First-time Mac setup for Realtime Tours:
  1. Checks required Mac tools (Xcode CLT, Bun, Claude CLI, Python 3, FFmpeg, Tailscale)
  2. Installs server and app dependencies
  3. Builds the native Apple MapKit Swift helpers
  4. Sets up the Mac Kokoro TTS Python environment (server/tts/.venv)
  5. Installs the macOS LaunchAgent, enables Tailscale Serve, and verifies connectivity

Options:
  --skip-tts      Skip the Mac Kokoro Python venv (phone falls back to on-device Kokoro)
  --no-services   Install dependencies and build helpers only; skip LaunchAgent & Tailscale
  -h, --help      Show this help message
EOF
}

for arg in "$@"; do
  case "$arg" in
    --skip-tts) SKIP_TTS=1 ;;
    --no-services) NO_SERVICES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 1 ;;
  esac
done

step() {
  printf '\n==> %s\n' "$1"
}

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: Realtime Tours server setup requires macOS." >&2
  exit 1
fi

# Include common user binary locations on macOS.
export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]] && ! command -v tailscale >/dev/null 2>&1; then
  export PATH="/Applications/Tailscale.app/Contents/MacOS:$PATH"
fi

step "Checking prerequisites"
missing=0

if ! xcode-select -p >/dev/null 2>&1 || ! command -v swift >/dev/null 2>&1; then
  echo "  [missing] Xcode Command Line Tools — run: xcode-select --install" >&2
  missing=1
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "  [missing] Bun — run: curl -fsSL https://bun.sh/install | bash" >&2
  missing=1
fi

if ! command -v claude >/dev/null 2>&1; then
  echo "  [missing] Claude Code CLI — install from https://docs.anthropic.com/en/docs/claude-code and run: claude login" >&2
  missing=1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "  [missing] Python 3 — install Python 3.11+ (e.g. brew install python)" >&2
  missing=1
fi

if [[ "$SKIP_TTS" -eq 0 ]] && ! command -v ffmpeg >/dev/null 2>&1; then
  echo "  [missing] FFmpeg (required for Mac Kokoro TTS) — run: brew install ffmpeg (or re-run with --skip-tts)" >&2
  missing=1
fi

if [[ "$NO_SERVICES" -eq 0 ]] && ! command -v tailscale >/dev/null 2>&1 && [[ ! -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]]; then
  echo "  [missing] Tailscale — install from https://tailscale.com/download/mac (or re-run with --no-services)" >&2
  missing=1
fi

if [[ "$missing" -ne 0 ]]; then
  echo "" >&2
  echo "Install the missing tool(s) above and re-run ./setup.sh." >&2
  exit 1
fi

echo "  All required tools found."

step "Installing server dependencies"
(cd "$ROOT/server" && bun install)

step "Installing app dependencies"
(cd "$ROOT/app" && bun install)

step "Building native Apple MapKit helpers"
(cd "$ROOT/server" && bun run build:native)

if [[ "$SKIP_TTS" -eq 0 ]]; then
  VENV="$ROOT/server/tts/.venv"
  step "Setting up Mac Kokoro TTS environment ($VENV)"
  if [[ ! -x "$VENV/bin/python" ]]; then
    python3 -m venv "$VENV"
  fi
  if "$VENV/bin/python" -c "import kokoro, torch, numpy" >/dev/null 2>&1; then
    echo "  kokoro, torch, and numpy already installed."
  else
    "$VENV/bin/pip" install --upgrade pip
    "$VENV/bin/pip" install kokoro torch numpy
  fi
else
  step "Skipping Mac Kokoro TTS setup (--skip-tts)"
fi

if [[ "$NO_SERVICES" -eq 0 ]]; then
  step "Starting Mac server LaunchAgent & Tailscale Serve"
  python3 "$ROOT/scripts/mac-services.py"

  step "Verifying server over Tailscale"
  # Give the freshly started LaunchAgent a moment to listen on :8787.
  for _ in $(seq 1 20); do
    if curl -fsS http://127.0.0.1:8787/health >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
  bun "$ROOT/scripts/verify-tailscale.ts"
else
  step "Skipping LaunchAgent and Tailscale Serve (--no-services)"
fi

cat <<'EOF'

Setup complete!

Next steps on your iPhone:
  1. Make sure Tailscale is installed, signed into the same account, and toggled ON.
  2. Install the iOS app over USB from this Mac:
       cd app && bunx expo run:ios --device
  3. Open Realtime Tours and allow Location (Always) and Motion & Fitness.
  4. If you haven't signed into Claude Code yet, run:
       claude login
EOF
