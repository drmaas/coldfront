import { describe, expect, it } from "vitest";
import { formatRadarClock, webRadarFramesFor } from "../lib/domain";
import {
  frameForShownOffset,
  nextFrameAfterShown,
  radarCaptionAndClock,
} from "./radarShownFrame";

const now = new Date("2026-11-20T12:00:00.000Z");

describe("frameForShownOffset across lookback change", () => {
  it("keeps caption and clock on shown offset when index is stale (1h -> 3h)", () => {
    const oneHour = webRadarFramesFor(1, now);
    const threeHour = webRadarFramesFor(3, now);
    const shownOffset = 40;
    const staleIndex = oneHour.findIndex((item) => item.offsetMinutes === shownOffset);
    expect(staleIndex).toBeGreaterThanOrEqual(0);

    const staleFrame = threeHour[staleIndex];
    expect(staleFrame.offsetMinutes).not.toBe(shownOffset);

    const ui = radarCaptionAndClock(threeHour, shownOffset, "America/Chicago");
    expect(ui.offsetMinutes).toBe(40);
    expect(ui.caption).toBe("40 min ago");
    expect(ui.caption).not.toBe(staleFrame.label);

    const shown = frameForShownOffset(threeHour, shownOffset);
    expect(ui.clock).toBe(formatRadarClock(shown.instantMs, "America/Chicago"));
    expect(ui.clock).not.toBe(formatRadarClock(staleFrame.instantMs, "America/Chicago"));
  });

  it("pairs settle layers with shown offset after lookback grow", () => {
    const threeHour = webRadarFramesFor(3, now);
    const shown = frameForShownOffset(threeHour, 40);
    const next = nextFrameAfterShown(threeHour, 40);
    expect(shown.layer).toBeTruthy();
    expect(next.offsetMinutes).toBe(35);
    expect(shown.layer).not.toBe(threeHour[3]?.layer);
  });
});