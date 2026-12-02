import { expect, test } from "bun:test";
import { streetAreas, type StreetWay } from "../src/geo/areas";
import { activeAreaId, areaIdAt, containsArea, distanceToArea, registerAreas } from "../../app/shared/areas";
import { tileBounds } from "../../app/shared/geo";

const points = new Map([[1,{lat:48,lng:2}],[2,{lat:48,lng:2.002}],[3,{lat:48.001,lng:2.002}],
  [4,{lat:48.001,lng:2}],[5,{lat:48,lng:2.004}],[6,{lat:48.001,lng:2.004}],[7,{lat:48.0005,lng:2.0005}]]);
const way = (id: number, ids: number[], name = `Street ${id}`): StreetWay => ({id,nodes:ids,geometry:ids.map(n=>({lat:points.get(n)!.lat,lon:points.get(n)!.lng})),tags:{highway:"residential",name}});
const ways = [way(1,[1,2,5]),way(2,[5,6,3,4,1]),way(3,[2,3])];
test("street geometry creates adjacent real blocks with stable ids and no exterior face", () => {
  const areas = streetAreas(ways);
  expect(areas).toHaveLength(2);
  expect(streetAreas([...ways].reverse()).map(a=>a.id).sort()).toEqual(areas.map(a=>a.id).sort());
  registerAreas(areas);
  expect(areaIdAt({lat:48.0005,lng:2.001})).not.toBe(areaIdAt({lat:48.0005,lng:2.003}));
  expect(tileBounds(areas[0].id)).toEqual(areas[0].bounds);
  const left = areas.find(a=>containsArea(a,{lat:48.0005,lng:2.001}))!;
  expect(distanceToArea(left,{lat:48.0005,lng:2.001})).toBe(0);
  expect(activeAreaId({lat:48.0005,lng:2.00205},left.id)).toBe(left.id); // a noisy fix on the other sidewalk
  expect(activeAreaId({lat:48.0005,lng:2.003},left.id)).not.toBe(left.id);
});
test("a cul-de-sac does not split its containing block, and a bridge does not create a surface block", () => {
  expect(streetAreas([...ways,way(4,[1,7])])).toHaveLength(2);
  const bridge = {...way(3,[2,3]),tags:{highway:"residential",bridge:"yes"}};
  expect(streetAreas([ways[0],ways[1],bridge])).toHaveLength(1);
});

test("street geometry is loaded through the speed-based research horizon", async () => {
  const {ensureStreetCorridor}=await import('../src/geo/areas');
  const {distanceM,prefetchDistanceM}=await import('../../app/shared/geo');
  const fix={lat:48.865,lng:2.357,heading:90,speed:7,acc:5,ts:0};
  const visits: {lat:number;lng:number}[]=[];
  const result=await ensureStreetCorridor(fix,240,async p=>{visits.push(p);return [{id:'dedupe'} as any];});
  expect(Math.max(...visits.map(p=>distanceM(fix,p)))).toBeCloseTo(prefetchDistanceM(7,240),-1);
  expect(result).toHaveLength(1);
  expect(visits.length).toBeGreaterThan(2);
  const chunks=visits.map(p=>`${Math.floor(p.lng/.006)}:${Math.floor(p.lat/.004)}`);
  expect(new Set(chunks).size).toBe(chunks.length);
});
