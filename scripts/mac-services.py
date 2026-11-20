#!/usr/bin/env python3
"""Install/remove the two user LaunchAgents for Realtime Tours. No secrets in plists."""
import argparse, os, pathlib, plistlib, shutil, signal, subprocess, time
root = pathlib.Path(__file__).resolve().parent.parent
home = pathlib.Path.home()
state = home / '.config/realtime-tours'
launch = home / 'Library/LaunchAgents'
uid = str(os.getuid())
parser = argparse.ArgumentParser()
parser.add_argument('--remove', action='store_true')
args = parser.parse_args()
labels = ['com.realtimetours.server', 'com.realtimetours.tunnel']
for label in labels:
    subprocess.run(['launchctl', 'bootout', f'gui/{uid}/{label}'], capture_output=True)
if args.remove:
    for label in labels:
        (launch / (label + '.plist')).unlink(missing_ok=True)
    print('Removed Realtime Tours LaunchAgents.')
    raise SystemExit
state.mkdir(parents=True, exist_ok=True, mode=0o700)
launch.mkdir(parents=True, exist_ok=True)
# The tunnel: Cloudflare (free, named tunnel) once scripts/cloudflare-tunnel.sh has written its config, else ngrok.
cloudflare = state / 'cloudflared.yml'
bun = shutil.which('bun')
tunnel = shutil.which('cloudflared') if cloudflare.exists() else shutil.which('ngrok')
assert bun and tunnel, 'bun and ' + ('cloudflared' if cloudflare.exists() else 'ngrok') + ' must be installed'
# Replace only the old processes serving this project, after verifying their working directories.
for line in subprocess.check_output(['ps', '-axo', 'pid=,command='], text=True).splitlines():
    parts = line.strip().split(maxsplit=1)
    if len(parts) != 2: continue
    pid, command = parts
    if command not in ('bun --env-file=.env run src/server.ts', 'ngrok http 8787 --log stdout --log-format logfmt'): continue
    cwd = subprocess.run(['lsof', '-a', '-p', pid, '-d', 'cwd', '-Fn'], capture_output=True, text=True).stdout
    if str(root) not in cwd: continue
    os.kill(int(pid), signal.SIGTERM)
for _ in range(50):
    busy = subprocess.run(['lsof', '-tiTCP:8787', '-sTCP:LISTEN'], capture_output=True).stdout
    if not busy: break
    time.sleep(.1)
commands = [
    ['/usr/bin/caffeinate', '-i', bun, '--env-file=' + str(root / 'server/.env'), 'run', str(root / 'server/src/server.ts')],
    [tunnel, 'tunnel', '--no-autoupdate', '--config', str(cloudflare), 'run', 'realtime-tours'] if cloudflare.exists()
    else [tunnel, 'http', '8787', '--url=https://unfraternal-nonpaternally-amina.ngrok-free.dev', '--log=stdout', '--log-format=logfmt'],
]
for label, command in zip(labels, commands):
    log = state / (label + '.log')
    log.touch(mode=0o600, exist_ok=True)
    os.chmod(log, 0o600)
    config = {'Label': label, 'ProgramArguments': command,
        'WorkingDirectory': str(root / 'server'), 'RunAtLoad': True, 'KeepAlive': True, 'ThrottleInterval': 10,
        'EnvironmentVariables': {'PATH': f'{home}/.local/bin:{home}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'},
        'StandardOutPath': str(log), 'StandardErrorPath': str(log)}
    path = launch / (label + '.plist')
    path.write_bytes(plistlib.dumps(config))
    os.chmod(path, 0o600)
    subprocess.run(['launchctl', 'bootstrap', f'gui/{uid}', str(path)], check=True)
    print('Started ' + label)
