// Direct upload with Apple's installed CLI, avoiding Expo's submission queue.
// Usage: bun scripts/upload-ios.ts <EAS-build-id> OR <local.ipa> --build-number=<number>
import { mkdtempSync, mkdirSync, symlinkSync, existsSync, unlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { appleRequest, appId } from "./apple-api";
import { completeIosDelivery, type DeliveryStatus } from "./ios-delivery";

const input = process.argv[2];
const localIpa = input?.endsWith(".ipa") ? resolve(input) : undefined;
const expectedLocalBuild = process.argv.find((arg) => arg.startsWith("--build-number="))?.split("=")[1];
if (!input || (!localIpa && !/^[a-f0-9-]{36}$/.test(input))) throw new Error("Provide an EAS build ID or a local IPA");
if (localIpa && (!existsSync(localIpa) || !/^\d+$/.test(expectedLocalBuild ?? "")))
  throw new Error("A local IPA requires an existing file and --build-number=<number>");
const app = new URL("../app/", import.meta.url).pathname;
const config = await Bun.file(join(app, "eas.json")).json();
const ios = config.submit.production.ios;
const uploader = process.argv.find((a) => a.startsWith("--uploader="))?.split("=")[1] ?? "altool";
if (!["altool", "transporter"].includes(uploader)) throw new Error("Expected --uploader=altool or --uploader=transporter");
async function run(command: string[], capture = false, cwd = app) {
  const proc = Bun.spawn(command, { cwd, env: { ...process.env,
    API_PRIVATE_KEYS_DIR: ios.ascApiKeyPath.slice(0, ios.ascApiKeyPath.lastIndexOf("/")) },
    stdout: capture ? "pipe" : "inherit", stderr: "inherit" });
  const output = capture ? await new Response(proc.stdout).text() : "";
  if (await proc.exited !== 0) throw new Error(`Command failed: ${command[0]}${capture ? `: ${output.slice(-2500)}` : " (see output above)"}`);
  return output;
}
const dir = mkdtempSync(join(tmpdir(), "realtime-tours-upload-"));
let ipa: string;
let expectedBuild: string;
if (localIpa) {
  ipa = localIpa;
  expectedBuild = expectedLocalBuild!;
} else {
  const output = await run(["bunx", "eas-cli", "build:view", input, "--json"], true);
  const build = JSON.parse(output.slice(output.indexOf("{")));
  if (build.status !== "FINISHED" || build.platform !== "IOS" || !build.artifacts?.buildUrl)
    throw new Error("Expected a finished iOS build with an original IPA artifact");
  expectedBuild = String(build.appBuildVersion);
  ipa = join(dir, "RealtimeTours.ipa");
  await run(["curl", "--fail", "--location", "--max-time", "120", "--silent", "--show-error", "--output", ipa, build.artifacts.buildUrl]);
}
// Reject archive/signature/profile problems before contacting the upload endpoint.
const metadata = JSON.parse(await run(["python3", new URL("./audit-ios.py", import.meta.url).pathname,
  ipa, "--expected-version", expectedBuild], true));
const version = metadata.version;
if (String(version) !== expectedBuild || metadata.bundle !== "com.realtimetours.app")
  throw new Error("Original IPA identity does not match the requested Realtime Tours build");
console.log(`Verified original signed IPA for build ${version}.`);
if (process.argv.includes("--verify-only")) process.exit(0);
const timeoutArg = process.argv.find((a) => a.startsWith("--processing-timeout-ms="));
const timeoutMs = timeoutArg ? Number(timeoutArg.split("=")[1]) : 10 * 60_000;
if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error("Invalid processing timeout");
async function readStatus(): Promise<DeliveryStatus> {
  const [uploads, builds] = await Promise.all([
    appleRequest(`/v1/apps/${appId}/buildUploads?limit=50`),
    appleRequest(`/v1/builds?filter[app]=${appId}&filter[version]=${version}&include=buildBetaDetail,betaGroups`),
  ]);
  const u = uploads.data.find((u: any) => u.attributes.cfBundleVersion === version);
  const b = builds.data[0];
  const included = new Map((builds.included ?? []).map((x: any) => [x.id, x]));
  const detail = included.get(b?.relationships?.buildBetaDetail?.data?.id) as any;
  return { uploadState: u?.attributes.state?.state, buildState: b?.attributes.processingState,
    internalState: detail?.attributes?.internalBuildState,
    groups: (b?.relationships?.betaGroups?.data ?? []).map((g: any) => (included.get(g.id) as any)?.attributes?.name),
    errors: (u?.attributes.state?.errors ?? []).map((e: any) => typeof e === "string" ? e : JSON.stringify(e)),
  };
}
await completeIosDelivery({
  upload: async () => {
    if (uploader === "altool") {
      await run(["xcrun", "altool", "--upload-package", ipa, "--api-key", ios.ascApiKeyId,
        "--api-issuer", ios.ascApiKeyIssuerId, "--output-format", "json"]);
      return;
    }
    const transporter = process.env.TRANSPORTER_PATH ?? join(homedir(), ".config/realtime-tours/tools/transporter/bin/iTMSTransporter");
    if (!existsSync(transporter)) throw new Error("Run python3 scripts/install-transporter.py before uploading");
    const privateKeys = join(dir, "private_keys");
    mkdirSync(privateKeys, { mode: 0o700 });
    const keyLink = join(privateKeys, `AuthKey_${ios.ascApiKeyId}.p8`);
    symlinkSync(ios.ascApiKeyPath, keyLink);
    try {
      await run([transporter, "-m", "upload", "-assetFile", ipa, "-apiKey", ios.ascApiKeyId,
        "-apiIssuer", ios.ascApiKeyIssuerId, "-v", "informational", "-t", "HTTP"], false, dir);
    } finally { unlinkSync(keyLink); }
  },
  readStatus, sleep: (ms) => Bun.sleep(ms),
  timeoutMs,
  onStatus: (status) => console.log(JSON.stringify({ version, ...status })),
});
console.log(`Build ${version} is VALID, IN_BETA_TESTING and available to Personal testing.`);
