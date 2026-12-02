import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createProviders, parseTileKey, providerFor, tileKey } from "../src/providers";
import { TourStore } from "../src/storage/db";

test("phones are routed to the provider they ask for, Apple Maps by default", () => {
  const store = new TourStore({ database: new Database(":memory:") });
  const providers = createProviders(store);
  expect(providerFor(undefined)).toBe("apple");
  expect(providerFor("bogus")).toBe("apple");
  expect(providerFor("osm")).toBe("osm");
  expect(providers.apple.id).toBe("apple");
  expect(typeof providers.osm.discover).toBe("function");
});

test("cache keys keep each provider's guides apart and round-trip to grid ids", () => {
  expect(tileKey("apple", "3946:30991")).toBe("apple/3946:30991");
  expect(tileKey("osm", "3946:30991")).toBe("3946:30991");
  expect(parseTileKey("apple/3946:30991")).toEqual({ provider: "apple", gridId: "3946:30991" });
  expect(parseTileKey("3946:30991")).toEqual({ provider: "osm", gridId: "3946:30991" });
});
