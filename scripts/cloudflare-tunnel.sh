#!/bin/bash
# Free Cloudflare named tunnel for the tour server (replaces ngrok).
#
#   1. cloudflared tunnel login          # once, in a browser: pick the domain (zone) to use
#   2. scripts/cloudflare-tunnel.sh tours.<your-domain>
#
# Creates (or reuses) the tunnel "realtime-tours", adds ONE DNS record (a CNAME for that hostname) and nothing else,
# writes its own config (~/.config/realtime-tours/cloudflared.yml; ~/.cloudflared/config.yml belongs to another
# project and is not touched), and has scripts/mac-services.py run cloudflared instead of ngrok as com.realtimetours.tunnel.
# Only the tour server (localhost:8787) is exposed. Safe to re-run.
set -euo pipefail
HOST="${1:?usage: scripts/cloudflare-tunnel.sh <hostname, e.g. tours.example.com>}"
NAME=realtime-tours
DIR="$HOME/.config/realtime-tours"
CFG="$DIR/cloudflared.yml"
CF=/opt/homebrew/bin/cloudflared

[ -f "$HOME/.cloudflared/cert.pem" ] || { echo "Not logged in: run 'cloudflared tunnel login' first." >&2; exit 1; }
mkdir -p "$DIR"

ID=$($CF tunnel list --output json | /usr/bin/python3 -c "import sys,json; print(next((t['id'] for t in (json.load(sys.stdin) or []) if t['name']=='$NAME'), ''))")
if [ -z "$ID" ]; then
  $CF tunnel create "$NAME"
  ID=$($CF tunnel list --output json | /usr/bin/python3 -c "import sys,json; print(next(t['id'] for t in (json.load(sys.stdin) or []) if t['name']=='$NAME'))")
fi
CREDS="$HOME/.cloudflared/$ID.json"
[ -f "$CREDS" ] || { echo "Missing $CREDS (tunnel created on another machine?). Delete the tunnel or copy its credentials." >&2; exit 1; }

$CF tunnel route dns "$NAME" "$HOST"   # one CNAME: $HOST -> $ID.cfargotunnel.com

cat > "$CFG" <<EOF
tunnel: $ID
credentials-file: $CREDS
ingress:
  - hostname: $HOST
    service: http://localhost:8787
  - service: http_status:404
EOF
$CF tunnel --config "$CFG" ingress validate

python3 "$(dirname "$0")/mac-services.py"   # restarts the server and runs cloudflared as com.realtimetours.tunnel
echo "Tunnel $NAME ($ID) -> https://$HOST  (wss://$HOST/ws)"
echo "Verify: bun scripts/verify-tunnel.ts wss://$HOST/ws"
