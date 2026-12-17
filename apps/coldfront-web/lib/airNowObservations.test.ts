import { describe, expect, it } from "vitest";
import { parseAirNowObservations } from "./airNowObservations";

const observationFixture = [
  {
    dateObserved: "2026-03-06",
    hourObserved: "14:00",
    localTimeZone: "CST",
    reportingAreaName: "Minneapolis-St. Paul",
    parameterName: "PM2.5",
    nowcastAQI: 42,
    aqiCategoryName: "Good",
  },
  {
    dateObserved: "2026-03-06",
    hourObserved: "14:00",
    localTimeZone: "CST",
    reportingAreaName: "Minneapolis-St. Paul",
    parameterName: "OZONE",
    nowcastAQI: 31,
    aqiCategoryName: "Good",
  },
];

describe("airNowObservations", () => {
  it("builds a current reading from observation rows", () => {
    const parsed = parseAirNowObservations(observationFixture);
    expect(parsed).not.toBeNull();
    expect(parsed?.reading.usAqi).toBe(42);
    expect(parsed?.reading.components[0]).toBe(42);
    expect(parsed?.reading.components[1]).toBe(31);
    expect(parsed?.reading.components[2]).toBeNull();
    expect(parsed?.category).toBe("Good");
    expect(parsed?.reportingArea).toBe("Minneapolis-St. Paul");
    expect(parsed?.observedLabel).toContain("2026-03-06");
    expect(parsed?.observedLabel).toContain("14:00");
  });

  it("returns null for an empty list", () => {
    expect(parseAirNowObservations([])).toBeNull();
    expect(parseAirNowObservations(null)).toBeNull();
  });
});
