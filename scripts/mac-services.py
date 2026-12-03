#!/usr/bin/env python3
"""Install/remove the Realtime Tours Mac server + dedicated `realtime-tours` Tailscale virtual node (tsnet)."""
import argparse, os, pathlib, plistlib, shutil, signal, subprocess, sys, time

root = pathlib.Path(__file__).resolve().parent.parent
home = pathlib.Path.home()
state = home / ".config/realtime-tours"
tsnet_dir = state / "tsnet"
launch = home / "Library/LaunchAgents"
uid = str(os.getuid())

parser = argparse.ArgumentParser(description="Manage the Realtime Tours Mac server and dedicated realtime-tours Tailscale node.")
parser.add_argument("--remove", action="store_true", help="Stop and remove the server and Tailscale proxy LaunchAgents.")
args = parser.parse_args()

SERVER_LABEL = "com.realtimetours.server"
PROXY_LABEL = "com.realtimetours.tsproxy"
LEGACY_LABELS = ["com.realtimetours.tunnel"]

for label in [SERVER_LABEL, PROXY_LABEL, *LEGACY_LABELS]:
    subprocess.run(["launchctl", "bootout", f"gui/{uid}/{label}"], capture_output=True)
for label in LEGACY_LABELS:
    (launch / f"{label}.plist").unlink(missing_ok=True)

if args.remove:
    for label in [SERVER_LABEL, PROXY_LABEL]:
        (launch / f"{label}.plist").unlink(missing_ok=True)
    print("Removed Realtime Tours server and Tailscale proxy LaunchAgents.")
    raise SystemExit(0)

bun = shutil.which("bun")
if not bun:
    sys.exit("bun must be installed (https://bun.sh)")

tsproxy = root / "server/tsproxy/bin/tsproxy"
if not tsproxy.exists():
    go = shutil.which("go")
    if not go:
        sys.exit("go must be installed to build the Tailscale proxy (brew install go)")
    print("Building server/tsproxy/bin/tsproxy...")
    subprocess.run([go, "build", "-o", str(tsproxy), "."], cwd=str(root / "server/tsproxy"), env={**os.environ, "CGO_ENABLED": "0"}, check=True)

state.mkdir(parents=True, exist_ok=True, mode=0o700)
tsnet_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
launch.mkdir(parents=True, exist_ok=True)

# Read optional PORT from server/.env so tsproxy targets the same local port.
port = "8787"
env_file = root / "server/.env"
if env_file.exists():
    for line in env_file.read_text().splitlines():
        if line.startswith("PORT=") and line.split("=", 1)[1].strip().isdigit():
            port = line.split("=", 1)[1].strip()
target = f"http://127.0.0.1:{port}"

# One-time interactive sign-in for the dedicated `realtime-tours` Tailscale virtual node.
# Keeps this Mac's own Tailscale hostname completely untouched.
dns_file = tsnet_dir / "dns-name"
if not (tsnet_dir / "tailscaled.state").exists() or not dns_file.exists():
    print("Authorizing dedicated 'realtime-tours' Tailscale node (one-time; open the login link if prompted)...")
    subprocess.run(
        [str(tsproxy), "-hostname", "realtime-tours", "-state-dir", str(tsnet_dir), "-target", target, "-login-only"],
        check=True,
    )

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
    busy = subprocess.run(["lsof", f"-tiTCP:{port}", "-sTCP:LISTEN"], capture_output=True, text=True).stdout.strip()
    if not busy:
        break
    time.sleep(0.1)
else:
    sys.exit(f"Port {port} is still in use by another process. Stop it and re-run.")

path_env = f"{home}/.local/bin:{home}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

def install_agent(label: str, program_args: list[str], workdir: pathlib.Path) -> None:
    log = state / f"{label}.log"
    log.touch(mode=0o600, exist_ok=True)
    os.chmod(log, 0o600)
    config = {
        "Label": label,
        "ProgramArguments": program_args,
        "WorkingDirectory": str(workdir),
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 10,
        "EnvironmentVariables": {"PATH": path_env},
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
    }
    plist_path = launch / f"{label}.plist"
    plist_path.write_bytes(plistlib.dumps(config))
    os.chmod(plist_path, 0o600)
    subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(plist_path)], check=True)
    print(f"Started {label}")

server_cmd = ["/usr/bin/caffeinate", "-i", bun]
if env_file.exists():
    server_cmd.append(f"--env-file={env_file}")
server_cmd.extend(["run", str(root / "server/src/index.ts")])
install_agent(SERVER_LABEL, server_cmd, root / "server")

proxy_cmd = [str(tsproxy), "-hostname", "realtime-tours", "-state-dir", str(tsnet_dir), "-target", target]
install_agent(PROXY_LABEL, proxy_cmd, root / "server")

dns_name = dns_file.read_text().strip() if dns_file.exists() else "realtime-tours.<your-tailnet>.ts.net"
print(f"Dedicated Tailscale node active: https://{dns_name}  (wss://{dns_name}/ws)")
print("Your Mac keeps its own Tailscale hostname; the iPhone app connects to 'realtime-tours' automatically.")
