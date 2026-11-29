import { describe, expect, it } from "vitest";

import type { View } from "./radarCamera";
import { offsetPlaybackReady } from "./radarTiles";

/** Minimal view; no denoised tiles are loaded in unit tests. */
const stubView = { left: 0, top: 0 } as View;

describe("offsetPlaybackReady", () => {
  it("does not mark ready on a partial radar paint", () => {
    expect(offsetPlaybackReady(true, stubView, "layer")).toBe(false);
    expect(offsetPlaybackReady(false, stubView, "layer")).toBe(false);
  });
});