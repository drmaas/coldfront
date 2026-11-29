import { describe, expect, it } from "vitest";
import { shouldApplyDeferredFrameIndex } from "./radarPlayback";

describe("shouldApplyDeferredFrameIndex", () => {
  it("skips deferred index after pause or scrub", () => {
    expect(shouldApplyDeferredFrameIndex(false, 3)).toBe(false);
    expect(shouldApplyDeferredFrameIndex(true, null)).toBe(false);
  });

  it("applies only while playback is still on", () => {
    expect(shouldApplyDeferredFrameIndex(true, 2)).toBe(true);
  });
});