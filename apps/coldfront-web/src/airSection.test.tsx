import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AIR_CATEGORY_LEGEND,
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

function hourlyBlock(html: string): string {
  const start = html.indexOf('class="air-hour-scroll"');
  const end = html.indexOf('<p class="air-hour-legend">');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

describe("AirSection", () => {
  it("shows the unavailable line when air fails", () => {
    const html = renderToStaticMarkup(
      <AirSection quality={null} unavailable anchorTime="2026-01-01T12:00" />,
    );
    expect(html).toContain("Air quality is unavailable right now.");
    expect(html).toContain("The weather forecast is unaffected.");
  });

  it("can omit its heading when a tab labels the section", () => {
    const html = renderToStaticMarkup(
      <AirSection
        quality={quality(reading(32))}
        unavailable={false}
        anchorTime="2026-01-01T12:00"
        showHeading={false}
        labelledBy="forecast-tab-air"
      />,
    );
    expect(html).not.toContain("Air &amp; allergies");
    expect(html).toContain('aria-labelledby="forecast-tab-air"');
  });

  it("separates AirNow observations and Open-Meteo model into source cards", () => {
    const airNowReading: AirReading = {
      time: "2026-01-01T12:00",
      usAqi: 43,
      components: [43, null, 13, null, null, null],
    };
    const modelReading: AirReading = {
      time: "2026-01-01T12:00",
      usAqi: 63,
      components: [63, 58, 30, 20, 10, 5],
    };
    const html = renderToStaticMarkup(
      <AirSection
        quality={quality(modelReading)}
        airNow={{
          reading: airNowReading,
          category: "Good",
          reportingArea: "Twin Cities",
          observedLabel: "2026-01-01 12:00 CST",
        }}
        unavailable={false}
        anchorTime="2026-01-01T12:00"
      />,
    );
    const airNowCard = html.slice(html.indexOf("air-card-airnow"), html.indexOf("air-card-model"));
    const modelCard = html.slice(html.indexOf("air-card-model"));
    expect(airNowCard).toContain("<h3 class=\"air-card-title\">AirNow</h3>");
    expect(airNowCard).toContain("Twin Cities");
    expect(airNowCard).toContain("2026-01-01 12:00 CST");
    expect(airNowCard).toContain('class="air-current-value">43<');
    expect(airNowCard).not.toContain("Next 24 hours forecast");
    expect(modelCard).toContain("<h3 class=\"air-card-title\">Open-Meteo</h3>");
    expect(modelCard).toContain('class="air-current-value">63<');
    expect(modelCard).toContain("Next 24 hours forecast");
    expect(modelCard).toContain("5-day forecast peak");
    expect(html).not.toContain("AirNow current");
    expect(html).not.toContain("Open-Meteo model current");
  });

  it("shows only the Open-Meteo card when AirNow is absent", () => {
    const html = renderToStaticMarkup(
      <AirSection quality={quality(reading(30))} unavailable={false} anchorTime="2026-01-01T12:00" />,
    );
    expect(html).not.toContain("air-card-airnow");
    expect(html).toContain("air-card-model");
    expect(html).toContain("Next 24 hours forecast");
  });

  it("shows only the AirNow card when the Open-Meteo model is unavailable", () => {
    const html = renderToStaticMarkup(
      <AirSection
        quality={null}
        airNow={{
          reading: reading(43),
          category: "Good",
          reportingArea: "Twin Cities",
          observedLabel: "2026-01-01 12:00 CST",
        }}
        unavailable={false}
        anchorTime="2026-01-01T12:00"
      />,
    );
    expect(html).toContain("air-card-airnow");
    expect(html).not.toContain("air-card-model");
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

  it("labels the floored anchor hour Now when anchor has minutes", () => {
    const row: AirReading = {
      time: "2026-11-17T16:00",
      usAqi: 38,
      components: [38, 30, null, null, null, null],
    };
    const html = renderToStaticMarkup(
      <AirSection
        quality={{
          current: { ...row, time: "2026-11-17T16:45" },
          hourly: [row, { ...row, time: "2026-11-17T17:00", usAqi: 40 }],
          daily: [{ date: "2026-11-17", maxAqi: 40 }],
        }}
        unavailable={false}
        anchorTime="2026-11-17T16:45"
      />,
    );
    const block = hourlyBlock(html);
    expect(block).toContain("<span>Now</span>");
    expect(block).toContain("<span>5p</span>");
    expect(block.indexOf("<span>Now</span>")).toBeLessThan(block.indexOf("<span>5p</span>"));
  });

  it("gives each hourly chip a visible and spoken category", () => {
    const current: AirReading = {
      time: "2026-01-01T12:00",
      usAqi: 118,
      components: [118, 98, null, null, null, null],
    };
    const html = renderToStaticMarkup(
      <AirSection
        quality={{
          current,
          hourly: [
            current,
            { ...current, time: "2026-01-01T13:00", usAqi: 120 },
          ],
          daily: [{ date: "2026-01-01", maxAqi: 118 }],
        }}
        unavailable={false}
        anchorTime="2026-01-01T12:00"
      />,
    );
    const block = hourlyBlock(html);
    expect(html).toContain('role="list"');
    expect(html).toContain('aria-label="AQI for the next 24 hours"');
    expect(block).toContain('title="Unhealthy for Sensitive Groups"');
    expect(block).toContain('class="air-hour-value"');
    expect(block).toContain("air-hour-swatch");
    // Short word for sighted keyboard users, full name for screen readers.
    expect(block).toContain('class="air-hour-category" aria-hidden="true">USG<');
    expect(block).toContain(
      'class="visually-hidden">AQI 118, Unhealthy for Sensitive Groups<',
    );
    expect(html).toContain(`Categories: ${AIR_CATEGORY_LEGEND}`);
  });

  it("styles hourly chips for horizontal scroll without mid-word breaks", () => {
    const css = readFileSync(resolve(import.meta.dirname, "styles.css"), "utf8");
    const block = css.match(/\.air-hour-scroll[\s\S]*?\.air-hour-legend[\s\S]*?}/)?.[0] ?? "";
    expect(block).toContain("flex: 0 0 auto");
    expect(block).toContain("white-space: nowrap");
    expect(block).toContain("padding: 2px 2px 16px");
    expect(block).toContain("overflow-y: hidden");
    expect(block).not.toMatch(/word-break|overflow-wrap/);
    expect(block).not.toContain("max-width: 9rem");
  });

  it("keeps an hourly slot with a dash when that hour has no reading", () => {
    const current: AirReading = {
      time: "2026-01-01T12:00",
      usAqi: 32,
      components: [32, 30, null, null, null, null],
    };
    const html = renderToStaticMarkup(
      <AirSection
        quality={{
          current,
          hourly: [current, { ...current, time: "2026-01-01T13:00", usAqi: null }],
          daily: [{ date: "2026-01-01", maxAqi: 32 }],
        }}
        unavailable={false}
        anchorTime="2026-01-01T12:00"
      />,
    );
    const block = hourlyBlock(html);
    expect(block).toContain("<span>1p</span>");
    expect(block).toContain('class="air-hour-aqi air-hour-missing"');
  });

  it("parses the captured Open-Meteo air fixture", () => {
    const body = JSON.parse(readFileSync(resolve(fixtures, "open-meteo-air-55115.json"), "utf8"));
    const parsed = parseAirQuality(body);
    expect(parsed.daily).toHaveLength(5);
    expect(parsed.hourly).toHaveLength(120);
  });
});