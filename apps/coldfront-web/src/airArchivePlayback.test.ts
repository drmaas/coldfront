import { describe, expect, it } from "vitest";
import {
  airFrameDate,
  frameKey,
  nextArchiveHour,
  parseArchiveHours,
} from "./airArchivePlayback";

describe("parseArchiveHours", () => {
  it("keeps finite hours, sorts them oldest first, and rejects malformed input", () => {
    expect(parseArchiveHours({ hours: [3, 1, "x", null, 2, Number.NaN, 3] })).toEqual([1, 2, 3, 3]);
    expect(parseArchiveHours({ hours: "nope" })).toEqual([]);
    expect(parseArchiveHours(null)).toEqual([]);
  });
});

describe("airFrameDate", () => {
  it("defaults daily max to yesterday and leaves current undated", () => {
    expect(airFrameDate("daily-max", null, "2026-12-17")).toBe("2026-12-16");
    expect(airFrameDate("daily-max", "2026-12-10", "2026-12-17")).toBe("2026-12-10");
    expect(airFrameDate("forecast-today", null, "2026-12-17")).toBe("2026-12-17");
    expect(airFrameDate("forecast-tomorrow", null, "2026-12-17")).toBe("2026-12-18");
    expect(airFrameDate("current", null, "2026-12-17")).toBeNull();
  });
});

describe("nextArchiveHour", () => {
  it("loops from the live frame to the oldest hour and wraps at the newest", () => {
    const hours = [10, 20, 30];
    expect(nextArchiveHour(hours, null)).toBe(10);
    expect(nextArchiveHour(hours, 10)).toBe(20);
    expect(nextArchiveHour(hours, 30)).toBe(10);
    expect(nextArchiveHour([], null)).toBeNull();
  });
});

describe("frameKey", () => {
  it("separates kind, pollutant, date, and archived hour", () => {
    expect(frameKey("current", "combined", null)).toBe("current|combined||");
    expect(frameKey("daily-max", "combined", "2026-12-16")).toBe("daily-max|combined|2026-12-16|");
    expect(frameKey("current", "ozone", null, 1_700_000_000)).toBe(
      "current|ozone||1700000000",
    );
  });
});
