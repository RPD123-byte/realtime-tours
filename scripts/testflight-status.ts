// Read-only App Store Connect status; credentials are never printed.
import { appId, appleRequest } from './apple-api';
const data = await appleRequest(`/v1/builds?filter[app]=${appId}&include=buildBetaDetail,betaGroups&sort=-uploadedDate&limit=10`);
const included = new Map((data.included ?? []).map((r: any) => [r.id, r]));
for (const build of data.data) {
  const details = included.get(build.relationships?.buildBetaDetail?.data?.id) as any;
  const groups = (build.relationships?.betaGroups?.data ?? []).map((g: any) => (included.get(g.id) as any)?.attributes?.name);
  console.log(JSON.stringify({ id: build.id, build: build.attributes.version, processing: build.attributes.processingState,
    internal: details?.attributes?.internalBuildState, groups }));
}
const versions = new Set(data.data.map((b: any) => b.attributes.version));
const uploads = await appleRequest(`/v1/apps/${appId}/buildUploads?limit=10`);
for (const upload of uploads.data) {
  if (versions.has(upload.attributes.cfBundleVersion)) continue;
  console.log(JSON.stringify({ id: upload.id, build: upload.attributes.cfBundleVersion,
    upload: upload.attributes.state?.state, errors: upload.attributes.state?.errors }));
}
