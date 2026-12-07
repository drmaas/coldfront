/** SPDX-License-Identifier: GPL-3.0-only */

import { describe, expect, it } from "vitest";
import { camerasEqual, DEFAULT_MAP_CAMERA, resetMapCamera } from "./mapCamera";

describe("mapCamera", () => {
  it("defaults to zoom 6 centered on the pin", () => {
    expect(DEFAULT_MAP_CAMERA).toEqual({ zoom: 6, pan: { x: 0, y: 0 } });
    expect(resetMapCamera()).toEqual(DEFAULT_MAP_CAMERA);
  });

  it("returns a fresh pan object from resetMapCamera", () => {
    const first = resetMapCamera();
    const second = resetMapCamera();
    expect(first).toEqual(second);
    expect(first.pan).not.toBe(second.pan);
  });

  it("compares cameras by zoom and pan", () => {
    expect(camerasEqual(resetMapCamera(), DEFAULT_MAP_CAMERA)).toBe(true);
    expect(camerasEqual(resetMapCamera(), { zoom: 7, pan: { x: 0, y: 0 } })).toBe(false);
    expect(camerasEqual(resetMapCamera(), { zoom: 6, pan: { x: 1, y: 0 } })).toBe(false);
  });
});
