import { requireOptionalNativeModule } from "expo";

const native = requireOptionalNativeModule<{
  resolveTailscaleHost(host: string): Promise<string | null>;
}>("TailscaleDns");

/** Resolve a Tailscale MagicDNS short name (e.g. "realtime-tours" or a Mac name) to its full `.ts.net` FQDN. */
export async function resolveTailscaleHost(host: string): Promise<string | null> {
  if (!native) return null;
  try {
    return (await native.resolveTailscaleHost(host)) ?? null;
  } catch {
    return null;
  }
}
