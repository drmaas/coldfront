import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AIR_STATION_DIALOG_TITLE_ID,
  airArchiveSliderAriaValueText,
  airStationListButtonLabel,
} from "./airStationA11y";
import type { AirStation } from "../lib/airStations";

const srcDir = dirname(fileURLToPath(import.meta.url));
const mapPath = join(srcDir, "AirQualityMap.tsx");
const mapSource = readFileSync(mapPath, "utf8");

const sample: AirStation = {
  name: "St. Paul Downtown",
  state: "MN",
  country: "US",
  latitude: 44.95,
  longitude: -93.09,
  aqi: 62,
  parameter: "Ozone",
  observedAt: "2026-01-01T12",
};

describe("airStationA11y helpers", () => {
  it("names monitor list buttons with site, AQI, and pollutant", () => {
    expect(airStationListButtonLabel(sample)).toBe("St. Paul Downtown, AQI 62, Ozone");
  });

  it("describes the live archive slider position", () => {
    expect(airArchiveSliderAriaValueText(null, [1_700_000_000])).toBe("Now, live AQI grid");
  });

  it("describes a selected archived hour", () => {
    const hour = Date.UTC(2026, 0, 1, 14) / 1000;
    expect(airArchiveSliderAriaValueText(hour, [hour])).toContain("14:00 UTC");
  });
});

describe("AirQualityMap markup", () => {
  it("exposes monitor details as a dialog tied to the station name", () => {
    expect(mapSource).toContain('role="dialog"');
    expect(mapSource).toContain("aria-labelledby={AIR_STATION_DIALOG_TITLE_ID}");
    expect(mapSource).toContain("id={AIR_STATION_DIALOG_TITLE_ID}");
    expect(AIR_STATION_DIALOG_TITLE_ID).toBe("air-station-dialog-title");
    expect(mapSource).toContain("Monitors in view");
    expect(mapSource).toContain("aria-valuetext={archiveSliderValueText}");
  });
});