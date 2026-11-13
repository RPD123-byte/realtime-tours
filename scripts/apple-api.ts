import { createSign } from "node:crypto";
const { submit } = await Bun.file(new URL("../app/eas.json", import.meta.url)).json();
const ios = submit.production.ios;
export const appId: string = ios.ascAppId;
export async function appleRequest(path: string, options: RequestInit = {}) {
  if (!path.startsWith('/v1/')) throw new Error('Expected an App Store Connect API path');
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = `${encode({ alg: 'ES256', kid: ios.ascApiKeyId, typ: 'JWT' })}.${encode({
    iss: ios.ascApiKeyIssuerId, iat: now, exp: now + 300, aud: 'appstoreconnect-v1',
  })}`;
  const signer = createSign('SHA256'); signer.update(payload); signer.end();
  const signature = signer.sign({ key: await Bun.file(ios.ascApiKeyPath).text(), dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, { ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${payload}.${signature}` },
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 204) return null;
  const data = await response.json() as any;
  if (!response.ok) throw new Error(JSON.stringify(data.errors));
  return data;
}
