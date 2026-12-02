import { requireNativeModule } from "expo";

const native = requireNativeModule<{
  resolveTailscaleHost(host: string): Promise<string | null>;
}>("TailscaleDns");

/** Resolve a Tailscale MagicDNS short name (e.g. "realtime-tours" or a Mac name) to its full `.ts.net` FQDN. */
export async function resolveTailscaleHost(host: string): Promise<string | null> {
  try {
    return (await native.resolveTailscaleHost(host)) ?? null;
  } catch {
    return null;
  }
}
