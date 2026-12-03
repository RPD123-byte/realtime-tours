import { expect, mock, test } from 'bun:test';
// Phone telemetry stopped for good at 13:09:23 on 24 Nov: a 240,000-character guide was logged as one event, too big
// for a batch, and as the oldest unsent row it left every later batch empty. Oversized rows now go as a stand-in.
let pending = [];
const acknowledged = [];
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: {} } } }));
let appended = 0;
mock.module('../src/lib/cache', () => ({
  appendDiagnostic() { appended++; }, deviceId: () => 'phone-test',
  pendingDiagnostics: () => pending.filter((r) => !acknowledged.includes(r.id)).slice(0, 50),
  acknowledgeDiagnostics: (ids) => acknowledged.push(...ids),
}));
const posted = [];
globalThis.fetch = async (_url, init) => { posted.push(JSON.parse(init.body)); return { ok: true, status: 200 }; };
const { isLoggingEnabled, recordDiagnostic, setLoggingEnabled, startDiagnostics } = await import('../src/lib/diagnostics');

test('logging is disabled by default: records and uploads nothing', async () => {
  expect(isLoggingEnabled()).toBe(false);
  recordDiagnostic('guide.ready', { tile_id: '1:1' });
  startDiagnostics('http://test');
  await Bun.sleep(20);
  expect(appended).toBe(0);
  expect(posted).toHaveLength(0);
});

test('an event too big for a batch is sent as a short stand-in, and the ones after it still go', async () => {
  setLoggingEnabled(true);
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
  setLoggingEnabled(false);
});

test('only faults and new block guides are kept; the chatter is not', async () => {
  const { kept } = await import('../src/lib/diagnostics');
  for (const e of ['socket.send', 'socket.receive', 'playback.sentence', 'playback.start', 'app.log', 'gps.background_fix', 'voice.session', 'gps.pace'])
    expect(kept(e, {})).toBe(false);
  for (const e of ['guide.ready', 'voice.repair', 'voice.synthesis_failed', 'voice.synthesis_cut', 'gps.no_fix', 'gps.background_error', 'tile.failed', 'server.error', 'playback.voice_lost'])
    expect(kept(e, {})).toBe(true);
  expect(kept('voice.status', { state: 'failed' })).toBe(true);
  expect(kept('voice.status', { state: 'ready' })).toBe(false);
});
