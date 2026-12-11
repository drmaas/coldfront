import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PollenBand } from "../lib/domain";
import type { PollenStatus } from "../lib/pollen";
import { nextForecastView, ViewSwitcher, type ForecastView } from "./ViewSwitcher";

const weather = { icon: "sunny", temperature: 28, condition: "Sunny" };
const pollen = { band: "moderate", status: "ready" } as const;

function render(
  view: ForecastView,
  aqi: number | null = 32,
  pollenTab: { band: PollenBand | null; status: PollenStatus } = pollen,
) {
  return renderToStaticMarkup(
    <ViewSwitcher
      view={view}
      onView={() => undefined}
      weather={weather}
      air={{ aqi, category: aqi === null ? null : "Good" }}
      pollen={pollenTab}
    />,
  );
}

function allergiesTab(html: string) {
  return html.slice(html.indexOf('id="forecast-tab-allergies"'));
}

describe("ViewSwitcher", () => {
  it("renders the three views as tabs with the active one selected", () => {
    const html = render("weather");
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Forecast view"');
    expect(html).toContain('id="forecast-tab-weather"');
    expect(html).toContain('aria-controls="forecast-panel-weather"');
    expect(html).toContain('id="forecast-tab-air"');
    expect(html).toContain('aria-controls="forecast-panel-air"');
    expect(html).toContain('id="forecast-tab-allergies"');
    expect(html).toContain('aria-controls="forecast-panel-allergies"');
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

  it.each(["air", "allergies"] as const)("selects only the %s tab", (view) => {
    const html = render(view);
    for (const tab of ["weather", "air", "allergies"]) {
      const expected = tab === view;
      expect(html).toMatch(
        new RegExp(`id="forecast-tab-${tab}"[^>]*aria-selected="${expected}"`),
      );
      expect(html).toMatch(new RegExp(`id="forecast-tab-${tab}"[^>]*tabindex="${expected ? 0 : -1}"`));
    }
  });

  it("shows unavailable air without a category swatch", () => {
    const html = render("air", null);
    const airTab = html.slice(html.indexOf('id="forecast-tab-air"'), html.indexOf('id="forecast-tab-allergies"'));
    expect(airTab).toContain("—");
    expect(airTab).toContain("Unavailable");
    expect(airTab).not.toContain("view-tab-swatch");
  });

  it("shows Loading, not Unavailable, while the pollen request runs", () => {
    const tab = allergiesTab(render("weather", 32, { band: null, status: "loading" }));
    expect(tab).toContain("Loading…");
    expect(tab).not.toContain("Unavailable");
  });

  it("shows Unavailable only after the pollen request fails", () => {
    expect(allergiesTab(render("weather", 32, { band: null, status: "error" }))).toContain("Unavailable");
  });

  it("shows the daily pollen limit on the tab", () => {
    expect(allergiesTab(render("weather", 32, { band: null, status: "quota" }))).toContain(
      "Daily limit reached",
    );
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
