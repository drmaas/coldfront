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
      pollen={{ band: "moderate", status: "ready" }}
    />,
  );
}

describe("ViewSwitcher", () => {
  it("renders the three views as tabs with the active one selected", () => {
    const html = render("weather");
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Forecast view"');
    expect(html).toContain('id="forecast-tab-weather"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-controls="forecast-panel-weather"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('id="forecast-tab-air"');
    expect(html).toContain('aria-controls="forecast-panel-air"');
    expect(html).toContain('id="forecast-tab-allergies"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('aria-controls="forecast-panel-allergies"');
    expect(html.match(/tabindex="-1"/g)).toHaveLength(2);
  });

  it("shows weather, air and pollen summaries", () => {
    const html = render("weather");
    expect(html).toContain("28° · Sunny");
    expect(html).toContain("32");
    expect(html).toContain("Good");
    expect(html).toContain("rgb(158, 255, 145)");
    expect(html).toContain("Allergies");
    expect(html).toContain("Moderate");
    expect(html).toContain("rgb(255, 201, 5)");
  });

  it("marks the air tab selected when air quality is open", () => {
    const html = render("air");
    expect(html).toMatch(/id="forecast-tab-air"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="forecast-tab-weather"[^>]*aria-selected="false"/);
    expect(html).toMatch(/id="forecast-tab-air"[^>]*tabindex="0"/);
  });

  it("marks the allergies tab selected and shows its band", () => {
    const html = render("allergies");
    expect(html).toMatch(/id="forecast-tab-allergies"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="forecast-tab-allergies"[^>]*tabindex="0"/);
  });

  it("shows unavailable air without a category swatch", () => {
    const html = render("air", null);
    const airTab = html.slice(html.indexOf('id="forecast-tab-air"'), html.indexOf('id="forecast-tab-allergies"'));
    expect(airTab).toContain("—");
    expect(airTab).toContain("Unavailable");
    expect(airTab).not.toContain("view-tab-swatch");
  });

  it("shows a dash for pollen before the tab is opened", () => {
    const html = renderToStaticMarkup(
      <ViewSwitcher
        view="weather"
        onView={() => undefined}
        weather={weather}
        air={{ aqi: 32, category: "Good" }}
        pollen={{ band: null, status: "idle" }}
      />,
    );
    const tab = html.slice(html.indexOf('id="forecast-tab-allergies"'));
    expect(tab).toContain("—");
    expect(tab).not.toContain("Unavailable");
  });

  it("shows Unavailable only after the pollen request fails", () => {
    const failed = renderToStaticMarkup(
      <ViewSwitcher
        view="weather"
        onView={() => undefined}
        weather={weather}
        air={{ aqi: 32, category: "Good" }}
        pollen={{ band: null, status: "error" }}
      />,
    );
    expect(failed.slice(failed.indexOf('id="forecast-tab-allergies"'))).toContain("Unavailable");
  });

  it("shows the daily pollen limit on the tab", () => {
    const html = renderToStaticMarkup(
      <ViewSwitcher
        view="weather"
        onView={() => undefined}
        weather={weather}
        air={{ aqi: 32, category: "Good" }}
        pollen={{ band: null, status: "quota" }}
      />,
    );
    expect(html.slice(html.indexOf('id="forecast-tab-allergies"'))).toContain("Daily limit reached");
  });

  it.each([
    ["weather", "ArrowRight", "air"],
    ["air", "ArrowRight", "allergies"],
    ["allergies", "ArrowRight", "weather"],
    ["weather", "ArrowLeft", "allergies"],
    ["air", "ArrowLeft", "weather"],
    ["allergies", "ArrowLeft", "air"],
    ["allergies", "Home", "weather"],
    ["weather", "End", "allergies"],
    ["weather", "Enter", null],
  ] as const)("maps %s + %s to %s", (view, key, expected) => {
    expect(nextForecastView(view, key)).toBe(expected);
  });
});
