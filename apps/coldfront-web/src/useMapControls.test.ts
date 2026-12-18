import { describe, expect, it } from "vitest";
import { mapSettleDue } from "./useMapControls";

describe("mapSettleDue", () => {
  it("waits while gesturing or inside the quiet window", () => {
    expect(mapSettleDue(true, 0, 500, 50)).toBe(false);
    expect(mapSettleDue(false, 990, 1000, 50)).toBe(false);
  });

  it("allows settle once the quiet window passes", () => {
    expect(mapSettleDue(false, 950, 1000, 50)).toBe(true);
    expect(mapSettleDue(false, 0, 50)).toBe(true);
  });
});
