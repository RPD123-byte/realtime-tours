export type DeliveryStatus = {
  uploadState?: string;
  buildState?: string;
  internalState?: string;
  groups: string[];
  errors: string[];
};
export type DeliveryOptions = {
  upload: () => Promise<void>;
  readStatus: () => Promise<DeliveryStatus>;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  onStatus?: (status: DeliveryStatus) => void;
};

export const isInstallable = (s: DeliveryStatus) => s.buildState === "VALID" &&
  s.internalState === "IN_BETA_TESTING" && s.groups.includes("Personal testing");

export async function completeIosDelivery(options: DeliveryOptions): Promise<DeliveryStatus> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeoutMs ?? 10 * 60_000);
  let status = await options.readStatus();
  let uploadError: unknown;
  if (isInstallable(status)) return status;
  // Never resubmit an accepted/pending version. Processing is a waiting state, not success.
  if (!status.buildState && (!status.uploadState || status.uploadState === "AWAITING_UPLOAD")) {
    try { await options.upload(); }
    catch (error) { uploadError = error; }
    status = await options.readStatus();
    if (uploadError && !status.buildState && !["PROCESSING", "COMPLETE"].includes(status.uploadState ?? ""))
      throw uploadError;
  }
  while (true) {
    options.onStatus?.(status);
    if (status.errors.length) throw new Error(`Apple validation failed: ${status.errors.join("; ")}`);
    if (status.uploadState === "FAILED" || ["FAILED", "INVALID"].includes(status.buildState ?? ""))
      throw new Error(`Apple rejected this delivery: ${JSON.stringify(status)}`);
    if (isInstallable(status)) return status;
    if (now() >= deadline) throw new Error(`Upload did not become installable in TestFlight. Last status: ${JSON.stringify(status)}${uploadError ? `; uploader error: ${String(uploadError)}` : ""}`);
    await options.sleep(Math.min(15_000, deadline - now()));
    status = await options.readStatus();
  }
}
