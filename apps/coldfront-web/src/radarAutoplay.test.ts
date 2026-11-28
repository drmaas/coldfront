import { describe, expect, it } from "vitest";
import { initialRadarPlaying, playingAfterMotionChange } from "./radarAutoplay";

describe("radar autoplay", () => {
  it("starts paused when reduced motion matches", () => {
    expect(initialRadarPlaying()).toBe(false);
    expect(playingAfterMotionChange(true, { matches: true })).toBe(false);
  });

  it("starts paused when matchMedia is unavailable", () => {
    expect(initialRadarPlaying()).toBe(false);
    expect(playingAfterMotionChange(true, null)).toBe(true);
  });

  it("motion change pauses and never auto-starts", () => {
    expect(playingAfterMotionChange(false, { matches: true })).toBe(false);
    expect(playingAfterMotionChange(false, { matches: false })).toBe(false);
  });

  it("keeps explicit play when motion is allowed", () => {
    expect(playingAfterMotionChange(true, { matches: false })).toBe(true);
  });
});