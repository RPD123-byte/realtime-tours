import { expect, test } from "bun:test";
import { completeIosDelivery, type DeliveryStatus } from "../ios-delivery";

const processing: DeliveryStatus = { uploadState: "PROCESSING", groups: [], errors: [] };
const ready: DeliveryStatus = { uploadState: "COMPLETE", buildState: "VALID", internalState: "IN_BETA_TESTING", groups: ["Personal testing"], errors: [] };

test("a failed upload plus a Processing record cannot be reported as success", async () => {
  let now = 0;
  let reads = 0;
  await expect(completeIosDelivery({ upload: async () => { throw new Error("HTTP 409 STATE_ERROR.UPDATING"); },
    readStatus: async () => reads++ ? processing : ({ groups: [], errors: [] }), sleep: async (ms) => { now += ms; }, now: () => now, timeoutMs: 1000,
  })).rejects.toThrow("did not become installable");
});

test("a successful transfer still waits for the actual installable TestFlight state", async () => {
  const states = [{ groups: [], errors: [] }, processing, { ...ready, groups: [] }, ready];
  let reads = 0, now = 0;
  const actual = await completeIosDelivery({ upload: async () => {}, readStatus: async () => states[Math.min(reads++, states.length - 1)],
    sleep: async (ms) => { now += ms; }, now: () => now, timeoutMs: 60_000 });
  expect(actual).toEqual(ready);
  expect(reads).toBe(4);
});

test("server validation errors fail immediately instead of being hidden by Processing", async () => {
  await expect(completeIosDelivery({ upload: async () => {}, readStatus: async () => ({ ...processing, errors: ["invalid signing"] }), sleep: async () => {},
  })).rejects.toThrow("invalid signing");
});

test("an already installable build is recognized without starting a duplicate upload", async () => {
  let calls = 0;
  await completeIosDelivery({ upload: async () => { calls++; }, readStatus: async () => ready, sleep: async () => {} });
  expect(calls).toBe(0);
});

test("an upload failure before Apple accepts the IPA fails immediately", async () => {
  let reads = 0;
  await expect(completeIosDelivery({
    upload: async () => { throw new Error("Failed to refresh upload container"); },
    readStatus: async () => ({ uploadState: reads++ ? "AWAITING_UPLOAD" : undefined, groups: [], errors: [] }),
    sleep: async () => { throw new Error("must not wait on a failed transfer"); },
  })).rejects.toThrow("Failed to refresh upload container");
});

test("an awaiting-upload record still needs the IPA to be transferred", async () => {
  let reads = 0, uploads = 0;
  await completeIosDelivery({
    readStatus: async () => reads++ ? ready : ({ uploadState: 'AWAITING_UPLOAD', groups: [], errors: [] }),
    upload: async () => { uploads++; },
    sleep: async () => { throw new Error('must upload before waiting'); },
  });
  expect(uploads).toBe(1);
});
