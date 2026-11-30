/** SPDX-License-Identifier: GPL-3.0-only */

import { describe, expect, it } from "vitest";
import { TILE_SIZE } from "../lib/domain";
import { scaleTileSourceRect } from "./radarTiles";

describe("scaleTileSourceRect", () => {
  it("keeps 256-space rects on native 256 tiles", () => {
    expect(scaleTileSourceRect(0, 0, TILE_SIZE, TILE_SIZE, 256, 256)).toEqual({
      sx: 0,
      sy: 0,
      sw: 256,
      sh: 256,
    });
    expect(scaleTileSourceRect(128, 0, 128, 128, 256, 256)).toEqual({
      sx: 128,
      sy: 0,
      sw: 128,
      sh: 128,
    });
  });

  it("scales rects onto MapTiler default 512 tiles so the full tile is sampled", () => {
    // Bare MapTiler XYZ is 512×512 for the same mercator index. Drawing only the
    // top-left 256×256 (old bug) showed disconnected geography in each slot.
    expect(scaleTileSourceRect(0, 0, TILE_SIZE, TILE_SIZE, 512, 512)).toEqual({
      sx: 0,
      sy: 0,
      sw: 512,
      sh: 512,
    });
    expect(scaleTileSourceRect(128, 64, 128, 128, 512, 512)).toEqual({
      sx: 256,
      sy: 128,
      sw: 256,
      sh: 256,
    });
  });
});
