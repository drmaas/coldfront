import { describe, expect, it } from "vitest";
import { initialRadarPlaying, playingAfterMotionChange } from "./radarAutoplay";

describe("initialRadarPlaying", () => {
  it("starts paused when the reader asked for reduced motion", () => {
    expect(initialRadarPlaying()).toBe(false);
  });
});

describe("playingAfterMotionChange", () => {
  it("pauses when reduced motion matches", () => {
    expect(playingAfterMotionChange(true, { matches: true })).toBe(false);
  });

  it("stays paused when already paused and motion is allowed", () => {
    expect(playingAfterMotionChange(false, { matches: false })).toBe(false);
  });

  it("keeps playing when motion is allowed and the user pressed Play", () => {
    expect(playingAfterMotionChange(true, { matches: false })).toBe(true);
  });

  it("starts paused when matchMedia is unavailable", () => {
    expect(initialRadarPlaying()).toBe(false);
    expect(playingAfterMotionChange(true, null)).toBe(true);
    expect(playingAfterMotionChange(false, null)).toBe(false);
  });
});