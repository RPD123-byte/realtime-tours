// Verify automatic delivery of a processed build to the existing personal internal group.
import { strict as assert } from 'node:assert';
import { appId, appleRequest } from './apple-api';
const version = process.argv[2];
assert(version && /^\d+$/.test(version), 'Provide the build number');
const groupId = 'e5f9f718-b325-4394-b91b-7fba5eb6bd1f';
const group = await appleRequest(`/v1/betaGroups/${groupId}`);
assert(group.data.attributes.isInternalGroup && group.data.attributes.name === 'Personal testing', 'Unexpected testing group');
const data = await appleRequest(`/v1/builds?filter[app]=${appId}&filter[version]=${version}&include=betaGroups,buildBetaDetail`);
const build = data.data[0];
assert(build && build.attributes.processingState === 'VALID', 'Apple is still processing this build');
const detail = (data.included ?? []).find((r: any) => r.id === build.relationships?.buildBetaDetail?.data?.id);
assert(detail?.attributes?.internalBuildState, 'Apple is still finalizing TestFlight metadata');
if (group.data.attributes.hasAccessToAllBuilds) {
  console.log(`Automatic internal distribution is enabled for build ${version}. Apple attaches it after processing finishes.`);
} else {
  throw new Error('This internal group requires manual build assignment in App Store Connect.');
}
