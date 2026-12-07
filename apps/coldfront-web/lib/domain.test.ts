import { describe, expect, it } from "vitest";
import {
  formatClockTime,
  mapBackgroundCss,
  maptilerStyle,
  parseOpenMeteo,
  WEB_MAP_TILE_VERSION,
  webMapTilePath,
} from "./domain";

describe("maptiler appearance helpers", () => {
  it("asks MapTiler for the current dataviz styles", () => {
    expect(maptilerStyle(false)).toBe("dataviz-v4-light");
    expect(maptilerStyle(true)).toBe("dataviz-v4-dark");
    expect(mapBackgroundCss(false)).toBe("#f2f2f0");
    expect(mapBackgroundCss(true)).toBe("#18191c");
  });

  it("puts a version token on tile paths so a style change cannot reuse old tiles", () => {
    expect(WEB_MAP_TILE_VERSION).toBe("2");
    expect(webMapTilePath(7, 30, 46, false)).toBe("/api/map/7/30/46.png?v=2");
    expect(webMapTilePath(7, 30, 46, true)).toBe("/api/map/7/30/46.png?v=2&dark=1");
  });
});

describe("parseOpenMeteo optional fields", () => {
  it("maps null hourly precipitation to null", () => {
    const forecast = parseOpenMeteo({
      latitude: 0,
      longitude: 0,
      timezone: "UTC",
      current: {
        time: "2026-11-17T12:00",
        temperature_2m: 10,
        apparent_temperature: 10,
        relative_humidity_2m: 50,
        wind_speed_10m: 5,
        weather_code: 1,
        is_day: 1,
      },
      hourly: {
        time: ["2026-11-17T12:00", "2026-11-17T13:00"],
        temperature_2m: [10, 11],
        weather_code: [1, 1],
        precipitation_probability: [25, null],
        is_day: [1, 1],
      },
      daily: {
        time: ["2026-11-17"],
        weather_code: [1],
        temperature_2m_max: [12],
        temperature_2m_min: [5],
        precipitation_probability_max: [10],
      },
    });
    expect(forecast.hourly[0].precipProbability).toBe(25);
    expect(forecast.hourly[1].precipProbability).toBeNull();
  });

  it("leaves daily detail fields null when absent", () => {
    const forecast = parseOpenMeteo({
      latitude: 0,
      longitude: 0,
      timezone: "UTC",
      current: {
        time: "2026-11-17T12:00",
        temperature_2m: 10,
        apparent_temperature: 10,
        relative_humidity_2m: 50,
        wind_speed_10m: 5,
        weather_code: 1,
        is_day: 1,
      },
      hourly: {
        time: ["2026-11-17T12:00"],
        temperature_2m: [10],
        weather_code: [1],
        precipitation_probability: [0],
        is_day: [1],
      },
      daily: {
        time: ["2026-11-17"],
        weather_code: [1],
        temperature_2m_max: [12],
        temperature_2m_min: [5],
        precipitation_probability_max: [10],
        sunrise: ["2026-11-17T07:12"],
      },
    });
    const day = forecast.daily[0];
    expect(day.sunrise).toBe("2026-11-17T07:12");
    expect(formatClockTime(day.sunrise!)).toBe("7:12 AM");
    expect(day.sunset).toBeNull();
    expect(day.precipSumMm).toBeNull();
    expect(day.windMaxKmh).toBeNull();
    expect(day.humidityMean).toBeNull();
  });

  it("rounds daily mean humidity when present", () => {
    const forecast = parseOpenMeteo({
      latitude: 0,
      longitude: 0,
      timezone: "UTC",
      current: {
        time: "2026-11-17T12:00",
        temperature_2m: 10,
        apparent_temperature: 10,
        relative_humidity_2m: 50,
        wind_speed_10m: 5,
        weather_code: 1,
        is_day: 1,
      },
      hourly: {
        time: ["2026-11-17T12:00"],
        temperature_2m: [10],
        weather_code: [1],
        precipitation_probability: [0],
        is_day: [1],
      },
      daily: {
        time: ["2026-11-17", "2026-11-18"],
        weather_code: [1, 2],
        temperature_2m_max: [12, 11],
        temperature_2m_min: [5, 4],
        precipitation_probability_max: [10, 20],
        relative_humidity_2m_mean: [58.4, null],
      },
    });
    expect(forecast.daily[0].humidityMean).toBe(58);
    expect(forecast.daily[1].humidityMean).toBeNull();
  });
});