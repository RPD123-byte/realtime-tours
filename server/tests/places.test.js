import { expect, mock, test } from 'bun:test';
import { tileBounds } from '../../app/shared/geo';
const { placesInTile, UA } = await import('../src/osm');
const b = tileBounds('3948:30989');
const lat=(b.south+b.north)/2, lng=(b.west+b.east)/2;
let raw=[{id:'osm:node/1',lat,lng,tags:{name:'Cached landmark',tourism:'museum'}}];
const save=mock(()=>{});
mock.module('../src/db',()=>({areaFetched:()=>false,rawInBounds:()=>raw,saveArea:save}));
mock.module('../src/osm',()=>({UA,placesInTile,fetchOsmArea:async()=>{throw new Error('Overpass down');}}));
globalThis.fetch=mock(async()=>Response.json({query:{geosearch:[{pageid:2,title:'Wikipedia landmark',lat,lon:lng}]}}));
const {placesForTile}=await import('../src/places');
test('existing local places are usable even when their area refresh fails', async()=>{
  const result=await placesForTile('3948:30989');
  expect(result.complete).toBe(false);
  expect(result.places[0].name).toBe('Cached landmark');
});
test('a cold tile uses geolocated Wikipedia landmarks when Overpass fails',async()=>{
  raw=[];
  const result=await placesForTile('3948:30989');
  expect(result.places[0].id).toBe('wiki:en:2');
  expect(save.mock.calls.at(-1)[2]).toBe(false);
});
