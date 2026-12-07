import { describe, expect, it } from "vitest";
import { applyAirNowCurrent } from "./forecastLoad";
import { parseAirNowObservations } from "./airNowObservations";
import type { AirQuality } from "./domain";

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

  it("merges AirNow pollutants over Open-Meteo and keeps model gaps filled", () => {
    const model: AirQuality = {
      current: {
        time: "2026-03-06T14:00",
        usAqi: 38,
        components: [38, 30, 20, 10, 5, 2],
      },
      hourly: [
        {
          time: "2026-03-06T14:00",
          usAqi: 38,
          components: [38, 30, null, null, null, null],
        },
        {
          time: "2026-03-06T15:00",
          usAqi: 40,
          components: [40, 32, null, null, null, null],
        },
      ],
      daily: [{ date: "2026-03-06", maxAqi: 40 }],
    };
    const observation = parseAirNowObservations(observationFixture);
    expect(observation).not.toBeNull();
    const merged = applyAirNowCurrent(model, observation!);
    expect(merged.current?.usAqi).toBe(42);
    // AirNow PM2.5 + Ozone; Open-Meteo keeps PM10 / NO2 / CO / SO2.
    expect(merged.current?.components).toEqual([42, 31, 20, 10, 5, 2]);
    expect(merged.hourly).toHaveLength(2);
    expect(merged.hourly[1].usAqi).toBe(40);
    expect(merged.daily[0].maxAqi).toBe(40);
  });
});
