import { describe, expect, it } from "vitest";
import contract from "../../../fixtures/contract.json";
import {
  cloudCoverCategory,
  compassDirection16,
  dayHeaderLabel,
  dayListLabel,
  hourDisplayCondition,
  windVaneRotationDegrees,
} from "./conditions";

describe("conditions helpers", () => {
  it("matches contract compass, vane, dates, and precip thresholds", () => {
    const spec = contract.conditions as {
      compass_e_deg: number;
      compass_e: string;
      vane_from_e: number;
      header_today: string;
      list_tue: string;
      low_pop_snow_label: string;
    };
    expect(compassDirection16(spec.compass_e_deg)).toBe(spec.compass_e);
    expect(windVaneRotationDegrees(spec.compass_e_deg)).toBeCloseTo(spec.vane_from_e, 3);
    expect(dayHeaderLabel("2026-11-17", "2026-11-17")).toBe(spec.header_today);
    expect(dayListLabel("2026-11-17", "2026-11-18")).toBe(spec.list_tue);
    const hour = {
      time: "2026-12-05T12:00",
      temperatureC: 5,
      weatherCode: 71,
      precipProbability: 9,
      isDay: true,
      cloudCoverPercent: 40,
      windKmh: 8,
      windDirectionDeg: 90,
      precipitationMm: 0,
      visibilityM: 10_000,
    };
    expect(hourDisplayCondition(hour).label).toBe(spec.low_pop_snow_label);
    expect(cloudCoverCategory(40).label).toBe("Partly cloudy");
  });
});