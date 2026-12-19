import { describe, expect, it } from "vitest";
import type { AirFrame } from "../lib/airFrame";
import { frameInView } from "./airFrameRender";
import { readView, viewportBounds } from "./radarCamera";

const zipLat = 45.071;
const zipLon = -92.9391;

function frame(west: number, south: number, east: number, north: number): AirFrame {
  return {
    width: 2,
    height: 2,
    west,
    south,
    east,
    north,
    aqiMax: 255,
    hourSec: 1_700_000_000,
    pollutant: "combined",
    kind: "current",
    cells: new Uint8Array(4),
  };
}

describe("viewportBounds", () => {
  it("wraps the viewport corners and contains the ZIP pin", () => {
    const view = readView(400, 280, zipLat, zipLon, 6, { x: 0, y: 0 }, 1);
    expect(view).not.toBeNull();
    const bounds = viewportBounds(view!);
    expect(bounds.west).toBeLessThan(zipLon);
    expect(bounds.east).toBeGreaterThan(zipLon);
    expect(bounds.south).toBeLessThan(zipLat);
    expect(bounds.north).toBeGreaterThan(zipLat);
    expect(bounds.east - bounds.west).toBeGreaterThan(0);
    expect(bounds.north - bounds.south).toBeGreaterThan(0);
  });
});

describe("frameInView", () => {
  it("detects overlap and misses, and treats a missing frame as out of view", () => {
    const view = readView(400, 280, zipLat, zipLon, 6, { x: 0, y: 0 }, 1)!;
    expect(frameInView(view, frame(-100, 40, -85, 50))).toBe(true);
    expect(frameInView(view, frame(10, 10, 20, 20))).toBe(false);
    expect(frameInView(view, null)).toBe(false);
  });
});
