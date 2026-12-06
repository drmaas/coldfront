import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  aqiCategory,
  parseAirQuality,
  type AirQuality,
  type AirReading,
} from "../lib/domain";
import { AirSection } from "./AirSection";

const fixtures = resolve(import.meta.dirname, "../../../fixtures");

function reading(aqi: number): AirReading {
  return {
    time: "2026-01-01T12:00",
    usAqi: aqi,
    components: [aqi, aqi - 5, null, null, null, null],
  };
}

function quality(current: AirReading): AirQuality {
  return {
    current,
    hourly: [current],
    daily: [{ date: "2026-01-01", maxAqi: current.usAqi }],
  };
}

describe("AirSection", () => {
  it("shows the unavailable line when air fails", () => {
    const html = renderToStaticMarkup(
      <AirSection quality={null} unavailable anchorTime="2026-01-01T12:00" />,
    );
    expect(html).toContain("Air quality is unavailable right now.");
    expect(html).toContain("The forecast above is unchanged.");
  });

  it.each([
    [32, "Good"],
    [62, "Moderate"],
    [118, "Unhealthy for Sensitive Groups"],
  ])("renders AQI %i category word %s in DOM text", (aqi, category) => {
    const html = renderToStaticMarkup(
      <AirSection quality={quality(reading(aqi))} unavailable={false} anchorTime="2026-01-01T12:00" />,
    );
    expect(aqiCategory(aqi)).toBe(category);
    expect(html).toContain(category);
    expect(html).toContain(String(aqi));
  });

  it("keeps long USG labels in hourly chip text without omitting the category word", () => {
    const reading: AirReading = {
      time: "2026-01-01T12:00",
      usAqi: 118,
      components: [118, 98, null, null, null, null],
    };
    const html = renderToStaticMarkup(
      <AirSection
        quality={{
          current: reading,
          hourly: [{ ...reading, time: "2026-01-01T13:00" }],
          daily: [{ date: "2026-01-01", maxAqi: 118 }],
        }}
        unavailable={false}
        anchorTime="2026-01-01T12:00"
      />,
    );
    expect(html).toContain("Unhealthy for Sensitive Groups");
  });

  it("parses the captured Open-Meteo air fixture", () => {
    const body = JSON.parse(readFileSync(resolve(fixtures, "open-meteo-air-55115.json"), "utf8"));
    const parsed = parseAirQuality(body);
    expect(parsed.daily).toHaveLength(5);
    expect(parsed.hourly).toHaveLength(120);
  });
});