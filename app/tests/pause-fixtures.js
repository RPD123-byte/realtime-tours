// Two neighbouring street blocks and their guides, shared by the pause tests.
export const A_ID = 'block-aaaaaaaaaaaaaaaa', B_ID = 'block-bbbbbbbbbbbbbbbb';
const box = (id, name, west, east) => ({ id, name, source: 'osm-streets',
  bounds: { south: 47.0450, north: 47.0470, west, east },
  polygon: [{ lat: 47.0450, lng: west }, { lat: 47.0450, lng: east }, { lat: 47.0470, lng: east }, { lat: 47.0470, lng: west }] });
export const AREA_A = box(A_ID, 'Morgartenstrasse', 8.3060, 8.3080), AREA_B = box(B_ID, 'Zentralstrasse', 8.3080, 8.3100);
export const inA = { lat: 47.0460, lng: 8.3070 }, inB = { lat: 47.0460, lng: 8.3090 };
export const fixAt = (p, more = {}) => ({ ...p, acc: 5, heading: 90, speed: 1.2, ts: Date.now(), ...more });
const place = (id, at) => ({ id, name: id, lat: at.lat, lng: at.lng, category: 'landmark', icon: 'landmark', tags: [], one_liner: '', description: '', narration: `About ${id}.`, images: [], sources: [], importance: 5, tier: 'notable' });
export const guideFor = (area, at, summary, parts = 3) => ({
  content_version: 9, place_source: 'apple', tile_id: area.id, draft: false, tile_narration: '', summary, area,
  theme: { accent: '#FF6400', highlight: '#FFF000' }, blocks: [], places: [place(`${area.name} Hall`, at)],
  story: Array.from({ length: parts }, (_, i) => ({ place_id: `${area.name} Hall`, text: `${area.name} part ${i + 1} is told here, with a sentence that runs on for a while.` })),
});
