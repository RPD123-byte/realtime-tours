import { expect, test } from "bun:test";
import { parseTileKey, providerFor, provider, tileKey } from "../src/providers";

test("phones are routed to the provider they ask for, Apple Maps by default", () => {
  expect(providerFor(undefined)).toBe("apple");
  expect(providerFor("bogus")).toBe("apple");
  expect(providerFor("osm")).toBe("osm");
  expect(provider("apple").id).toBe("apple");
  expect(typeof provider("osm").discover).toBe("function");
});

test("cache keys keep each provider's guides apart and round-trip to grid ids", () => {
  expect(tileKey("apple", "3946:30991")).toBe("apple/3946:30991");
  expect(tileKey("osm", "3946:30991")).toBe("3946:30991"); // existing OSM cache rows stay valid
  expect(parseTileKey("apple/3946:30991")).toEqual({ provider: "apple", gridId: "3946:30991" });
  expect(parseTileKey("3946:30991")).toEqual({ provider: "osm", gridId: "3946:30991" });
});
