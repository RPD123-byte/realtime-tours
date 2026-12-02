#!/usr/bin/env python3
"""Install/remove the Realtime Tours Mac server LaunchAgent and configure Tailscale Serve (HTTPS -> :8787)."""
import argparse, json, os, pathlib, plistlib, shutil, signal, subprocess, sys, time

root = pathlib.Path(__file__).resolve().parent.parent
home = pathlib.Path.home()
state = home / ".config/realtime-tours"
launch = home / "Library/LaunchAgents"
uid = str(os.getuid())

parser = argparse.ArgumentParser(description="Manage the Realtime Tours Mac server and Tailscale Serve.")
parser.add_argument("--remove", action="store_true", help="Stop the server LaunchAgent and turn off Tailscale Serve.")
args = parser.parse_args()

SERVER_LABEL = "com.realtimetours.server"
LEGACY_LABELS = ["com.realtimetours.tunnel"]  # clean up old tunnel LaunchAgent if present

tailscale = shutil.which("tailscale") or (
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
    if pathlib.Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale").exists()
    else None
)

for label in [SERVER_LABEL, *LEGACY_LABELS]:
    subprocess.run(["launchctl", "bootout", f"gui/{uid}/{label}"], capture_output=True)
for label in LEGACY_LABELS:
    (launch / f"{label}.plist").unlink(missing_ok=True)

if args.remove:
    (launch / f"{SERVER_LABEL}.plist").unlink(missing_ok=True)
    if tailscale:
        subprocess.run([tailscale, "serve", "--https=443", "off"], capture_output=True)
    print("Removed Realtime Tours LaunchAgent and disabled Tailscale Serve.")
    raise SystemExit(0)

bun = shutil.which("bun")
if not bun:
    sys.exit("bun must be installed (https://bun.sh)")
if not tailscale:
    sys.exit("tailscale must be installed and running (https://tailscale.com/download/mac)")

# Verify Tailscale is logged in with MagicDNS + HTTPS certificates enabled.
ts_raw = subprocess.run([tailscale, "status", "--json"], capture_output=True, text=True)
if ts_raw.returncode != 0:
    sys.exit(f"Tailscale is not ready: {ts_raw.stderr.strip() or ts_raw.stdout.strip()}")
ts = json.loads(ts_raw.stdout)
if ts.get("BackendState") != "Running":
    sys.exit(f"Tailscale is not running (state: {ts.get('BackendState')}). Open the Tailscale app and sign in.")
dns_name = (ts.get("Self") or {}).get("DNSName", "").rstrip(".")
cert_domains = ts.get("CertDomains") or []
if not dns_name or not cert_domains:
    sys.exit(
        "Tailscale MagicDNS and HTTPS Certificates must be enabled first:\n"
        "  1. Open https://login.tailscale.com/admin/dns\n"
        "  2. Enable MagicDNS and Enable HTTPS Certificates\n"
        "  3. Re-run: python3 scripts/mac-services.py"
    )

state.mkdir(parents=True, exist_ok=True, mode=0o700)
launch.mkdir(parents=True, exist_ok=True)

# Replace any manually started server running out of this workspace.
for line in subprocess.check_output(["ps", "-axo", "pid=,command="], text=True).splitlines():
    parts = line.strip().split(maxsplit=1)
    if len(parts) != 2:
        continue
    pid, command = parts
    if "src/index.ts" not in command:
        continue
    cwd = subprocess.run(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"], capture_output=True, text=True).stdout
    if f"n{root}" not in cwd:
        continue
    try:
        os.kill(int(pid), signal.SIGTERM)
    except ProcessLookupError:
        pass

for _ in range(50):
    busy = subprocess.run(["lsof", "-tiTCP:8787", "-sTCP:LISTEN"], capture_output=True, text=True).stdout.strip()
    if not busy:
        break
    time.sleep(0.1)
else:
    sys.exit("Port 8787 is still in use by another process. Stop it and re-run.")

env_file = root / "server/.env"
server_cmd = ["/usr/bin/caffeinate", "-i", bun]
if env_file.exists():
    server_cmd.append(f"--env-file={env_file}")
server_cmd.extend(["run", str(root / "server/src/index.ts")])

log = state / f"{SERVER_LABEL}.log"
log.touch(mode=0o600, exist_ok=True)
os.chmod(log, 0o600)
config = {
    "Label": SERVER_LABEL,
    "ProgramArguments": server_cmd,
    "WorkingDirectory": str(root / "server"),
    "RunAtLoad": True,
    "KeepAlive": True,
    "ThrottleInterval": 10,
    "EnvironmentVariables": {
        "PATH": f"{home}/.local/bin:{home}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    },
    "StandardOutPath": str(log),
    "StandardErrorPath": str(log),
}
plist_path = launch / f"{SERVER_LABEL}.plist"
plist_path.write_bytes(plistlib.dumps(config))
os.chmod(plist_path, 0o600)
subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(plist_path)], check=True)
print(f"Started {SERVER_LABEL}")

# Expose localhost:8787 over private Tailscale HTTPS (persists across reboots inside Tailscale).
serve = subprocess.run([tailscale, "serve", "--bg", "--yes", "8787"], capture_output=True, text=True)
if serve.returncode != 0:
    sys.exit(f"tailscale serve failed: {serve.stderr.strip() or serve.stdout.strip()}")

short_name = dns_name.split(".")[0]
print(f"Tailscale Serve active: https://{dns_name}  (wss://{dns_name}/ws)")
if short_name == "realtime-tours":
    print("Your Mac is named 'realtime-tours' on Tailscale — the iPhone app will connect automatically.")
else:
    print(f"In the iPhone app, enter '{short_name}' if prompted — or rename this Mac to 'realtime-tours' in Tailscale for zero-config auto-connect.")
