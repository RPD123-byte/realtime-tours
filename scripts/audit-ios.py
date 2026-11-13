#!/usr/bin/env python3
"""Read-only audit of the original IPA, its signing seal and App Store profile."""
import argparse, datetime, json, pathlib, plistlib, subprocess, sys, tempfile, zipfile

p = argparse.ArgumentParser()
p.add_argument('archive')
p.add_argument('--expected-version')
p.add_argument('--expected-bundle', default='com.realtimetours.app')
args = p.parse_args()
archive = pathlib.Path(args.archive).resolve()
errors = []
workspace = tempfile.TemporaryDirectory(prefix='realtime-ipa-audit-')
work = pathlib.Path(workspace.name)

def command(argv):
    return subprocess.run(argv, capture_output=True)

if archive.suffix == '.ipa':
    with zipfile.ZipFile(archive) as z:
        if z.testzip(): errors.append('ZIP checksum failure')
        roots = sorted({name.split('/')[0] for name in z.namelist()})
        extra_metadata = [n for n in z.namelist() if pathlib.PurePosixPath(n).name.startswith('._')]
        if extra_metadata: errors.append('IPA contains unexpected AppleDouble metadata files')
    extracted = command(['ditto', '-x', '-k', str(archive), str(work)])
    if extracted.returncode: raise RuntimeError(extracted.stderr.decode())
    apps = list((work / 'Payload').glob('*.app'))
    if len(apps) != 1: raise RuntimeError('Expected exactly one app in Payload')
    app = apps[0]
else:
    app, roots = archive, ['app-directory']

info = plistlib.loads((app / 'Info.plist').read_bytes())
signature = command(['codesign', '--verify', '--deep', '--strict', '--verbose=2', str(app)])
if signature.returncode: errors.append('Code signature invalid: ' + signature.stderr.decode().strip())
encoded_entitlements = command(['codesign', '-d', '--entitlements', ':-', str(app)]).stdout
start = encoded_entitlements.find(b'<?xml')
ent = plistlib.loads(encoded_entitlements[start:]) if start >= 0 else {}
profile_data = command(['security', 'cms', '-D', '-i', str(app / 'embedded.mobileprovision')])
if profile_data.returncode: raise RuntimeError('Unable to decode provisioning profile')
profile = plistlib.loads(profile_data.stdout)
profile_ent = profile['Entitlements']
bundle, version = info.get('CFBundleIdentifier'), str(info.get('CFBundleVersion'))
if bundle != args.expected_bundle: errors.append('Unexpected bundle identifier')
if args.expected_version and version != args.expected_version: errors.append('Unexpected build number')
if info.get('CFBundleSupportedPlatforms') != ['iPhoneOS'] or info.get('DTPlatformName') != 'iphoneos':
    errors.append('Archive is not a physical iPhoneOS build')
if profile.get('ProvisionedDevices') or profile.get('ProvisionsAllDevices'):
    errors.append('Provisioning is development/ad hoc/enterprise, not App Store')
if profile['ExpirationDate'] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):
    errors.append('Provisioning profile expired')
for key in ['application-identifier', 'com.apple.developer.team-identifier', 'get-task-allow']:
    if ent.get(key) != profile_ent.get(key): errors.append('Profile/signature entitlement mismatch: ' + key)
if ent.get('get-task-allow') is not False: errors.append('Debug signing is enabled')
if not ent.get('application-identifier', '').endswith('.' + bundle): errors.append('App identifier does not match bundle')
certificate_base = str(work / 'signer-')
command(['codesign', '-d', '--extract-certificates=' + certificate_base, str(app)])
certificate = pathlib.Path(certificate_base + '0')
if not certificate.exists() or certificate.read_bytes() not in profile.get('DeveloperCertificates', []):
    errors.append('Signing certificate is not authorized by embedded profile')

report = {'ok': not errors, 'archive': str(archive), 'roots': roots, 'bundle': bundle, 'version': version,
          'sdk': info.get('DTSDKName'), 'xcode': info.get('DTXcodeBuild'), 'minimum_ios': info.get('MinimumOSVersion'),
          'profile_expires': str(profile['ExpirationDate']), 'team': profile.get('TeamIdentifier'),
          'signature_valid': signature.returncode == 0, 'errors': errors}
print(json.dumps(report, indent=2))
sys.exit(1 if errors else 0)
