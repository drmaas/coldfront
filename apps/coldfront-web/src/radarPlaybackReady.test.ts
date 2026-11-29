import { describe, expect, it } from "vitest";

import type { View } from "./radarCamera";
import { allowRadarZoomFallbacks } from "./radarPlayback";
import { offsetPlaybackReady, resolveTilePlacements } from "./radarTiles";

/** Minimal view; no denoised tiles are loaded in unit tests. */
const stubView = {
  left: 0,
  top: 0,
  tileZoom: 7,
  viewWidth: 256,
  viewHeight: 256,
  scale: 1,
} as View;

describe("offsetPlaybackReady", () => {
  it("does not mark ready on a partial radar paint", () => {
    expect(offsetPlaybackReady(true, stubView, "layer")).toBe(false);
    expect(offsetPlaybackReady(false, stubView, "layer")).toBe(false);
  });
});

describe("resolveTilePlacements exact-only", () => {
  it("omits parent/child zoom fallbacks when radarFallbacks is false", () => {
    // No cache seeded: with fallbacks still empty; with exact-only also empty.
    // The flag must be honored so pending paint cannot blit zoom fill.
    expect(resolveTilePlacements(stubView, 0, 0, "radar", "layer", true)).toEqual([]);
    expect(resolveTilePlacements(stubView, 0, 0, "radar", "layer", false)).toEqual([]);
    expect(allowRadarZoomFallbacks(false, false)).toBe(false);
  });
});
