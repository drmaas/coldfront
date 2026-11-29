import { describe, expect, it } from "vitest";
import {
  resolveDeferredFrameIndex,
  shouldApplyDeferredFrameOffset,
} from "./radarPlayback";

describe("shouldApplyDeferredFrameOffset", () => {
  it("skips deferred offset after pause or scrub", () => {
    expect(shouldApplyDeferredFrameOffset(false, 40)).toBe(false);
    expect(shouldApplyDeferredFrameOffset(true, null)).toBe(false);
  });

  it("applies only while playback is still on", () => {
    expect(shouldApplyDeferredFrameOffset(true, 40)).toBe(true);
  });
});

describe("resolveDeferredFrameIndex", () => {
  const oneHour = [
    { offsetMinutes: 50 },
    { offsetMinutes: 40 },
    { offsetMinutes: 30 },
    { offsetMinutes: 20 },
    { offsetMinutes: 10 },
    { offsetMinutes: 0 },
  ];
  const twoHour = [
    { offsetMinutes: 120 },
    { offsetMinutes: 110 },
    { offsetMinutes: 100 },
    { offsetMinutes: 90 },
    { offsetMinutes: 80 },
    { offsetMinutes: 70 },
    { offsetMinutes: 60 },
    ...oneHour,
  ];

  it("maps deferred offset to index in the current list after lookback grows", () => {
    // Was going to 40 min (index 1 in 1h); after 2h grow, 40 is index 8 — not index 0 (120).
    expect(resolveDeferredFrameIndex(twoHour, true, 40)).toBe(8);
    expect(resolveDeferredFrameIndex(twoHour, true, 120)).toBe(0);
  });

  it("drops deferred offset that is not in the current list", () => {
    expect(resolveDeferredFrameIndex(oneHour, true, 120)).toBeNull();
  });

  it("returns null when playback is off", () => {
    expect(resolveDeferredFrameIndex(oneHour, false, 40)).toBeNull();
  });
});