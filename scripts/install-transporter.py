#!/usr/bin/env python3
"""Install Apple's signed CLI privately; no system installer or root access needed."""
import pathlib, shutil, subprocess, tempfile

target = pathlib.Path.home() / '.config/realtime-tours/tools/transporter'
if (target / 'bin/iTMSTransporter').exists():
    print(target / 'bin/iTMSTransporter')
    raise SystemExit
workspace = tempfile.TemporaryDirectory(prefix='realtime-transporter-install-')
work = pathlib.Path(workspace.name)
package = work / 'Transporter.pkg'
subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error', '--max-time', '180', '--output', str(package),
    'https://itunesconnect.apple.com/WebObjects/iTunesConnect.woa/ra/resources/download/public/Transporter__OSX/bin/'], check=True)
signature = subprocess.check_output(['pkgutil', '--check-signature', str(package)], text=True)
if 'Developer ID Installer: Apple Inc.' not in signature: raise RuntimeError('Installer is not signed by Apple')
expanded = work / 'expanded'
subprocess.run(['pkgutil', '--expand-full', str(package), str(expanded)], check=True)
launchers = list(expanded.glob('*.pkg/Payload/bin/iTMSTransporter'))
if len(launchers) != 1: raise RuntimeError('Unexpected Transporter installer layout')
target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
shutil.copytree(launchers[0].parent.parent, target, symlinks=True)
target.chmod(0o700)
print(target / 'bin/iTMSTransporter')
