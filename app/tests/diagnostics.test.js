import { expect, mock, test } from 'bun:test';
// Phone telemetry stopped for good at 13:09:23 on 24 Nov: a 240,000-character guide was logged as one event, too big
// for a batch, and as the oldest unsent row it left every later batch empty. Oversized rows now go as a stand-in.
let pending = [];
const acknowledged = [];
mock.module('../src/lib/cache', () => ({
  appendDiagnostic() {}, deviceId: () => 'phone-test',
  pendingDiagnostics: () => pending.filter((r) => !acknowledged.includes(r.id)).slice(0, 50),
  acknowledgeDiagnostics: (ids) => acknowledged.push(...ids),
}));
const posted = [];
globalThis.fetch = async (_url, init) => { posted.push(JSON.parse(init.body)); return { ok: true, status: 200 }; };
const { startDiagnostics } = await import('../src/lib/diagnostics');

test('an event too big for a batch is sent as a short stand-in, and the ones after it still go', async () => {
  const guide = { t: 'tile_ready', tile_id: '3150:26187', guide: { places: 'x'.repeat(240_000) } };
  const row = (id, data, event = 'socket.receive') => ({ id, json: JSON.stringify({ ts: '2026-11-24T13:09:23.452Z', session: 's', event, data }) });
  pending = [row(1, guide), row(2, { key: 'place:a' }, 'playback.start'), row(3, { t: 'fix' }, 'socket.send')];
  startDiagnostics('http://test');
  await Bun.sleep(20);
  expect(acknowledged).toEqual([1, 2, 3]);
  const [big, ...rest] = posted[0].events;
  expect(big).toMatchObject({ id: 1, event: 'socket.receive', data: { truncated: true, t: 'tile_ready', tile_id: '3150:26187' } });
  expect(big.data.chars).toBeGreaterThan(240_000);
  expect(rest.map((e) => e.event)).toEqual(['playback.start', 'socket.send']);
});
