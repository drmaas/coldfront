import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { nextForecastView, ViewSwitcher, type ForecastView } from "./ViewSwitcher";

const weather = { icon: "sunny", temperature: 28, condition: "Sunny" };

function render(view: ForecastView, aqi: number | null = 32) {
  return renderToStaticMarkup(
    <ViewSwitcher
      view={view}
      onView={() => undefined}
      weather={weather}
      air={{ aqi, category: aqi === null ? null : "Good" }}
    />,
  );
}

describe("ViewSwitcher", () => {
  it("renders both views as tabs with the active one selected", () => {
    const html = render("weather");
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Forecast view"');
    expect(html).toContain('id="forecast-tab-weather"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-controls="forecast-panel-weather"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('id="forecast-tab-air"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('aria-controls="forecast-panel-air"');
    expect(html).toContain('tabindex="-1"');
  });

  it("shows weather and air summaries", () => {
    const html = render("weather");
    expect(html).toContain("28° · Sunny");
    expect(html).toContain("32");
    expect(html).toContain("Good");
    expect(html).toContain("rgb(158, 255, 145)");
  });

  it("marks the air tab selected when air quality is open", () => {
    const html = render("air");
    expect(html).toMatch(/id="forecast-tab-air"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="forecast-tab-weather"[^>]*aria-selected="false"/);
    expect(html).toMatch(/id="forecast-tab-air"[^>]*tabindex="0"/);
  });

  it("shows unavailable air without a category swatch", () => {
    const html = render("air", null);
    expect(html).toContain("—");
    expect(html).toContain("Unavailable");
    expect(html).not.toContain("view-tab-swatch");
  });

  it.each([
    ["weather", "ArrowRight", "air"],
    ["air", "ArrowRight", "weather"],
    ["weather", "ArrowLeft", "air"],
    ["air", "ArrowLeft", "weather"],
    ["air", "Home", "weather"],
    ["weather", "End", "air"],
    ["weather", "Enter", null],
  ] as const)("maps %s + %s to %s", (view, key, expected) => {
    expect(nextForecastView(view, key)).toBe(expected);
  });
});
