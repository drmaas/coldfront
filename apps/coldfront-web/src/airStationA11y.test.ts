import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AIR_STATION_DIALOG_DESC_ID,
  AIR_STATION_DIALOG_TITLE_ID,
  airArchiveSliderAriaValueText,
  airStationDialogDescription,
  airStationListButtonLabel,
  restoreStationDetailFocus,
  shouldRestoreStationDetailFocus,
} from "./airStationA11y";
import type { AirStation } from "../lib/airStations";

const srcDir = dirname(fileURLToPath(import.meta.url));
const mapSource = readFileSync(join(srcDir, "AirQualityMap.tsx"), "utf8");
const monitorSource = readFileSync(join(srcDir, "AirMonitorLayer.tsx"), "utf8");
const mapAndMonitorSource = `${mapSource}\n${monitorSource}`;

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

  it("includes the observation time in the dialog description", () => {
    expect(airStationDialogDescription(sample)).toContain("2026-01-01T12 UTC");
    expect(airStationDialogDescription({ ...sample, observedAt: "" })).not.toContain("UTC");
  });

  it("prefers the list summary over the map stage when the list was collapsed", () => {
    let focused: string | null = null;
    const stage = {
      isConnected: true,
      focus: () => {
        focused = "stage";
      },
    } as unknown as HTMLElement;
    const summary = {
      isConnected: true,
      focus: () => {
        focused = "summary";
      },
    } as unknown as HTMLElement;
    restoreStationDetailFocus(
      stage,
      { listSummary: summary, mapStage: stage },
      { preferSummary: true },
    );
    expect(focused).toBe("summary");
  });

  it("describes the live archive slider position", () => {
    expect(airArchiveSliderAriaValueText(null, [1_700_000_000])).toBe("Now, live AQI grid");
  });

  it("describes a selected archived hour", () => {
    const hour = Date.UTC(2026, 0, 1, 14) / 1000;
    expect(airArchiveSliderAriaValueText(hour, [hour])).toContain("14:00 UTC");
  });

  it("requires focus restore when the dialog still owns focus", () => {
    const close = {} as Element;
    const dialog = {
      contains: (node: Node | null) => node === close,
    } as unknown as HTMLElement;
    expect(shouldRestoreStationDetailFocus(false, dialog, close)).toBe(true);
    expect(shouldRestoreStationDetailFocus(false, dialog, null)).toBe(false);
  });

  it("restores focus to fallbacks when the trigger node unmounted", () => {
    let focused: string | null = null;
    const summary = {
      isConnected: true,
      focus: () => {
        focused = "summary";
      },
    } as unknown as HTMLElement;
    restoreStationDetailFocus(null, {
      listSummary: summary,
      mapStage: null,
    });
    expect(focused).toBe("summary");
  });
});

describe("AirQualityMap markup", () => {
  it("exposes monitor details as a non-modal dialog with name and description", () => {
    expect(mapAndMonitorSource).toContain('role="dialog"');
    expect(mapAndMonitorSource).not.toContain('aria-modal="true"');
    expect(mapAndMonitorSource).toContain("aria-labelledby={AIR_STATION_DIALOG_TITLE_ID}");
    expect(mapAndMonitorSource).toContain("aria-describedby={AIR_STATION_DIALOG_DESC_ID}");
    expect(mapAndMonitorSource).toContain("id={AIR_STATION_DIALOG_TITLE_ID}");
    expect(mapAndMonitorSource).toContain("id={AIR_STATION_DIALOG_DESC_ID}");
    expect(mapAndMonitorSource).toContain(
      "air-station-popover air-station-dialog air-station-dialog-inline",
    );
    expect(mapAndMonitorSource).toContain("restoreFocus: true");
    expect(mapAndMonitorSource).toContain("dialog.addEventListener(\"keydown\"");
    expect(mapAndMonitorSource).not.toContain("air-monitors-summary\" tabIndex={-1}");
    expect(mapAndMonitorSource).toContain("preferSummary: true");
    expect(mapAndMonitorSource).toContain("airStationDialogDescription(station)");
    expect(AIR_STATION_DIALOG_TITLE_ID).toBe("air-station-dialog-title");
    expect(AIR_STATION_DIALOG_DESC_ID).toBe("air-station-dialog-desc");
    expect(mapAndMonitorSource).toContain("Monitors in view");
    expect(mapSource).toContain("aria-valuetext={archiveSliderValueText}");
  });
});