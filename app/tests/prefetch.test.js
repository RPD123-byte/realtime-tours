import { expect, test } from "bun:test";
import { distanceM, offset, PREFETCH, prefetchDistanceM, prefetchPoints, RESEARCH_TIME_S, researchTimeSeconds, tileIdAt, tilesWanted } from "../shared/geo";
import { areaRequests, registerAreas } from "../shared/areas";

const fix = { lat: 48.865, lng: 2.357, speed: 1.4, heading: 90, acc: 5, ts: 0 };
test("research lead scales with speed and the model's configured research time", () => {
  expect(prefetchDistanceM(1.4)).toBeCloseTo(210);
  expect(prefetchDistanceM(7)).toBe(1050);
  expect(prefetchDistanceM(20)).toBe(3000);
  expect(prefetchDistanceM(7, 240)).toBe(1890);
  expect(prefetchDistanceM(7, 60)).toBe(630);
  expect(prefetchDistanceM(0.5)).toBe(PREFETCH.minAheadM);
  expect(prefetchDistanceM(1000)).toBe(PREFETCH.maxAheadM);
});
test("stopped, unknown and invalid speed or course do not fan out ahead", () => {
  for (const speed of [0, -1, null, undefined, NaN, Infinity, 0.3]) expect(prefetchDistanceM(speed)).toBe(0);
  for (const heading of [-1, null, undefined, NaN, Infinity, 360]) expect(prefetchPoints({...fix, heading})).toEqual([]);
  expect(prefetchPoints({...fix,acc:100})).toEqual([]);
  expect(prefetchPoints({...fix,acc:NaN})).toEqual([]);
  for (const value of [undefined, 0, -20, Infinity, NaN, 901, "200"]) expect(researchTimeSeconds(value)).toBe(RESEARCH_TIME_S);
});
test("grid requests cover every intermediate sample and the exact bike horizon without duplicates", () => {
  const bike = {...fix, speed:7};
  const points = prefetchPoints(bike);
  expect(distanceM(fix,points.at(-1))).toBeCloseTo(1050, -1);
  const requests = tilesWanted(bike);
  expect(requests[0]).toEqual({tileId:tileIdAt(fix.lat,fix.lng),priority:"high",reason:"current"});
  for (const p of points) expect(requests.some(r=>r.tileId===tileIdAt(p.lat,p.lng))).toBe(true);
  expect(new Set(requests.map(r=>r.tileId)).size).toBe(requests.length);
  expect(requests.length).toBeGreaterThan(tilesWanted(fix).length);
  const longer = prefetchPoints(bike,240).at(-1);
  expect(tilesWanted(bike,240).some(r=>r.tileId===tileIdAt(longer.lat,longer.lng))).toBe(true);
});
function areaAt(id, startM, endM) {
  const sw=offset(offset(fix,90,startM),180,20), ne=offset(offset(fix,90,endM),0,20);
  return {id,name:id,source:"osm-streets",bounds:{south:sw.lat,west:sw.lng,north:ne.lat,east:ne.lng},polygon:[sw,{lat:sw.lat,lng:ne.lng},ne,{lat:ne.lat,lng:sw.lng}]};
}
test("street requests include narrow blocks between probes, nearest first, and extend for cycling", () => {
  const current=areaAt("prefetch-current",-20,30), narrow=areaAt("prefetch-narrow",51,56), far=areaAt("prefetch-bike",900,950);
  registerAreas([far,narrow,current]); // deliberately reverse spatial order
  const walk=areaRequests(fix,90,1.4,current.id);
  const bike=areaRequests(fix,90,7,current.id);
  expect(walk[0]).toBe(current.id);
  expect(walk).toContain(narrow.id);
  expect(walk).not.toContain(far.id);
  expect(bike).toContain(far.id);
  expect(bike.indexOf(narrow.id)).toBeLessThan(bike.indexOf(far.id));
  expect(new Set(bike).size).toBe(bike.length);
});

test('the replaceable plan caps demand and skips guides already ready on the phone',async()=>{
 const {researchPlan,MAX_RESEARCH_PLAN}=await import('../shared/researchPlan');
 expect(researchPlan('here',['here','cached','next','next','later','other'],id=>id==='cached'))
  .toEqual(['here','next','later']);
 expect(researchPlan('here',Array.from({length:90},(_,i)=>`block-${i}`),()=>false)).toHaveLength(MAX_RESEARCH_PLAN);
});
