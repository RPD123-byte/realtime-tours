// Read-only diagnostic report for Apple Support. Never exports credentials or artifact URLs.
import { appleRequest, appId } from "./apple-api";

const result = await appleRequest(`/v1/apps/${appId}/buildUploads?limit=20&include=build`);
const uploads = result.data.filter((u: any) => ["10", "11"].includes(u.attributes.cfBundleVersion));
const files = await Promise.all(uploads.map(async (u: any) => ({
  version: u.attributes.cfBundleVersion,
  files: (await appleRequest(`/v1/buildUploads/${u.id}/buildUploadFiles`)).data.map((f: any) => ({
    name: f.attributes.fileName, size: f.attributes.fileSize, state: f.attributes.assetDeliveryState,
  })),
})));
const earlier = (result.included ?? []).filter((b: any) => b.type === "builds").map((b: any) => ({
  version: b.attributes.version, processing: b.attributes.processingState, buildRecordedAt: b.attributes.uploadedDate,
  uploadReceivedAt: result.data.find((u: any) => u.attributes.cfBundleVersion === b.attributes.version)?.attributes.uploadedDate,
}));
const report = { observedAt: new Date().toISOString(), appId, bundleId: "com.realtimetours.app",
  uploads: uploads.map((u: any) => ({ id: u.id, ...u.attributes, build: u.relationships?.build?.data })), files, earlier };
const time = (s: string) => new Date(s).toLocaleString("en-GB", { timeZone: "Europe/Copenhagen", timeZoneName: "short" });
const text = [
  "Subject: TestFlight build upload processing stalled after HTTP 500/update conflicts",
  "",
  `App: Realtime Tours (App Store ID ${appId}, bundle com.realtimetours.app)`,
  `Observed: ${time(report.observedAt)}`,
  "Version: 0.1.0; affected uploads: builds 10 and 11.",
  "",
  "The upload records remain in Processing without a linked processed build, despite all three uploaded files being Complete and no validation errors or warnings reported. Earlier builds 5–9 processed successfully in the same account/session.",
  "",
  ...report.uploads.flatMap((u: any) => [
    `Build ${u.cfBundleVersion}: upload ID ${u.id}`,
    `Received: ${u.uploadedDate ? time(u.uploadedDate) : "not recorded"}; state: ${u.state?.state}; linked build: ${u.build?.id ?? "none"}`,
    `Files: ${files.find((f) => f.version === u.cfBundleVersion)?.files.map((f: any) => `${f.name}: ${f.state?.state}`).join("; ")}`,
    "",
  ]),
  "Uploader: Apple's altool 26.40.1 (174001), macOS 27.2 (26B123).",
  "Build 10: HTTP 500 responses during file-state completion, followed by terminal HTTP 409 STATE_ERROR.UPDATING (another update still in progress).",
  "Build 11: a fresh build number, same app code, uploaded as Expo's original IPA unchanged. Transient HTTP 500 responses occurred again while committing analysis files, but the uploader ultimately reported success.",
  "",
  "We corrected a packaging difference in our helper: earlier uploads were repacked from the .app, omitting Symbols and adding Mac metadata files. App payload files matched the original. The same helper was used for previously successful builds, so this is not a confirmed cause; build 11 preserves the complete original package.",
  "",
  "Please investigate whether these upload/import jobs are stalled or holding an update/processing lock, and advise how to recover the uploads. No error is currently exposed in the upload status API.",
  "",
  "Supporting timestamps (upload received -> processed build record's uploadedDate; these are API timestamps, not exact processing-duration measurements):",
  ...earlier.map((b: any) => `Build ${b.version}: ${b.uploadReceivedAt ? time(b.uploadReceivedAt) : "unknown"} -> ${time(b.buildRecordedAt)}; ${b.processing}`),
  "",
  "This report excludes credentials, signed download URLs and user location data.",
].join("\n");
await Bun.write(new URL("../server/data/testflight-upload-diagnostics.json", import.meta.url), JSON.stringify(report, null, 2));
const path = new URL("../server/data/apple-processing-support.txt", import.meta.url);
await Bun.write(path, text);
console.log(JSON.stringify({ draft: path.pathname, uploads: report.uploads.map((u: any) => ({ version: u.cfBundleVersion, state: u.state?.state })) }));
