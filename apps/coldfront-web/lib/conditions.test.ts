import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import contract from "../../../fixtures/contract.json";
import { parseOpenMeteo } from "./domain";

function fixture(name: string): unknown {
  const path = resolve(import.meta.dirname, "../../../fixtures", name);
  return JSON.parse(readFileSync(path, "utf8"));
}
import {
  cloudCoverCategory,
  compassDirection16,
  dayHeaderLabel,
  dayListLabel,
  daytimeDisplayCondition,
  daytimeSummary,
  hourDisplayCondition,
  nighttimeSummary,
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
      clear_night_label: string;
      vote_overcast_label: string;
      vote_tie_winner_label: string;
      daily0_derived_label: string;
      night_summary_low_f: string;
      night_summary_low_fragment: string;
      day0_summary_high_f: string;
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
    expect(cloudCoverCategory(40, true).label).toBe("Partly cloudy");
    expect(cloudCoverCategory(5, false).label).toBe(spec.clear_night_label);

    const forecast = parseOpenMeteo(fixture("open-meteo-55115.json"));
    const date = forecast.daily[0].date;
    expect(daytimeDisplayCondition(forecast, date).label).toBe(spec.daily0_derived_label);
    const nightSummary = nighttimeSummary(forecast, date, true);
    expect(nightSummary).toContain(spec.night_summary_low_f);
    expect(nightSummary).toContain(spec.night_summary_low_fragment);
    const daySummary = daytimeSummary(forecast, date, true);
    expect(daySummary).toContain(spec.day0_summary_high_f);

    const cloudy = {
      ...hour,
      time: "2026-06-01T12:00",
      weatherCode: 3,
      cloudCoverPercent: 82,
    };
    const overcast = { ...cloudy, time: "2026-06-01T13:00", cloudCoverPercent: 92 };
    const voteForecast = {
      ...forecast,
      hourly: [cloudy, overcast],
      daily: [],
    };
    expect(daytimeDisplayCondition(voteForecast, "2026-06-01").label).toBe(spec.vote_overcast_label);

    const rain = {
      ...hour,
      time: "2026-06-01T11:00",
      weatherCode: 61,
      precipProbability: 35,
      cloudCoverPercent: 80,
    };
    const partly = {
      ...hour,
      time: "2026-06-01T12:00",
      weatherCode: 3,
      precipProbability: 0,
      cloudCoverPercent: 35,
    };
    const tieForecast = { ...forecast, hourly: [rain, partly], daily: [] };
    expect(daytimeDisplayCondition(tieForecast, "2026-06-01").label).toBe(spec.vote_tie_winner_label);
  });
});