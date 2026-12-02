import { expect, test } from "bun:test";
import { clientIp, isLocal, Window } from "../src/http/limits";

test("a window allows max uses, then frees up as old ones age out", () => {
  const w = new Window(3, 1000);
  expect([w.take("a", 0), w.take("a", 10), w.take("a", 20), w.take("a", 30)]).toEqual([true, true, true, false]);
  expect(w.take("b", 30)).toBe(true); // each client has its own budget
  expect(w.take("a", 1005)).toBe(true); // the first use has aged out
  expect(w.take("a", 1006)).toBe(false);
});

test("the client is Tailscale Serve's forwarded address, else the socket's", () => {
  const via = new Request("http://x/ws", { headers: { "x-forwarded-for": "100.64.0.9" } });
  expect(clientIp(via, "127.0.0.1")).toBe("100.64.0.9");
  const chained = new Request("http://x/ws", { headers: { "x-forwarded-for": "198.51.100.1, 100.64.0.9" } });
  expect(clientIp(chained, "127.0.0.1")).toBe("100.64.0.9");
  expect(clientIp(new Request("http://x/ws"), "192.168.1.20")).toBe("192.168.1.20");
});

test("debug endpoints are local only: loopback and not forwarded by Tailscale Serve", () => {
  expect(isLocal(new Request("http://localhost/api/status"), "127.0.0.1")).toBe(true);
  expect(isLocal(new Request("http://localhost/api/status"), "::1")).toBe(true);
  expect(isLocal(new Request("http://x/api/status", { headers: { "x-forwarded-for": "100.64.0.9" } }), "127.0.0.1")).toBe(false);
  expect(isLocal(new Request("http://x/api/status", { headers: { "tailscale-user-login": "user@example.com" } }), "127.0.0.1")).toBe(false);
  expect(isLocal(new Request("http://x/api/status"), "192.168.1.20")).toBe(false);
});
