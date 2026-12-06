import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FORECAST_DAY_DETAILS_ID,
  dayRowButtonA11y,
  dayWindSpanProps,
} from "./forecastDayA11y";

const srcDir = dirname(fileURLToPath(import.meta.url));
const stylesPath = join(srcDir, "styles.css");
const appPath = join(srcDir, "App.tsx");
const stylesCss = readFileSync(stylesPath, "utf8");
const appTsx = readFileSync(appPath, "utf8");
const mobileStylesStart = stylesCss.indexOf("@media (max-width: 900px)");

const NARROW_FORECAST_CONTENT_WIDTH_PX = 342;
const NARROW_DAY_ROW_GAP_PX = 4;
const NARROW_DAY_ROW_COLUMN_GAPS = 6;
const NARROW_DAY_ROW_HORIZONTAL_PADDING_PX = 16;
const NARROW_DAY_NAME_TRACK_MIN_PX = 58;
const NARROW_DAY_WIND_TRACK_MIN_PX = 72;
const NARROW_DAY_POP_TRACK_MIN_PX = 46;
const NARROW_DAY_HIGH_TEMP_TRACK_MIN_PX = 36;

function parseNarrowDayRowTrackMinimumPx(narrowStyles: string): number {
  const block = narrowStyles.match(/\.day-row\s*\{[^}]*grid-template-columns:\s*([^;]+)/);
  if (!block) {
    throw new Error("narrow .day-row grid-template-columns not found");
  }
  const tracks = block[1].trim();
  const widths = [...tracks.matchAll(/(?:^|\s)(\d+(?:\.\d+)?)px|minmax\((\d+(?:\.\d+)?)px/g)];
  if (widths.length === 0) {
    throw new Error(`could not parse day-row tracks: ${tracks}`);
  }
  return widths.reduce((sum, match) => {
    const px = match[1] ?? match[2];
    return sum + Number(px);
  }, 0);
}

function parseNarrowDayRowTrackPx(narrowStyles: string): number[] {
  const block = narrowStyles.match(/\.day-row\s*\{[^}]*grid-template-columns:\s*([^;]+)/);
  if (!block) {
    throw new Error("narrow .day-row grid-template-columns not found");
  }
  const tracks = block[1].trim();
  const widths = [...tracks.matchAll(/(?:^|\s)(\d+(?:\.\d+)?)px|minmax\((\d+(?:\.\d+)?)px/g)];
  if (widths.length === 0) {
    throw new Error(`could not parse day-row tracks: ${tracks}`);
  }
  return widths.map((match) => Number(match[1] ?? match[2]));
}

describe("10-day forecast day rows", () => {
  it("uses toggle buttons tied to the detail panel, not listbox options", () => {
    expect(dayRowButtonA11y(false)).toEqual({
      "aria-pressed": false,
      "aria-expanded": false,
    });
    expect(dayRowButtonA11y(true)).toEqual({
      "aria-pressed": true,
      "aria-expanded": true,
      "aria-controls": FORECAST_DAY_DETAILS_ID,
    });
    const props = dayRowButtonA11y(true, "custom-panel");
    expect(props).not.toHaveProperty("role");
    expect(props["aria-controls"]).toBe("custom-panel");
  });

  it("keeps exactly one wind string per breakpoint available to assistive tech", () => {
    for (const variant of ["full", "compact"] as const) {
      const props = dayWindSpanProps(variant);
      expect(props).not.toHaveProperty("aria-hidden");
      expect(props.className).toBe(`day-wind day-wind-${variant}`);
    }
  });

  it("hides compact wind on wide viewports and full wind on narrow via CSS only", () => {
    expect(mobileStylesStart).toBeGreaterThan(-1);
    const wideStyles = stylesCss.slice(0, mobileStylesStart);
    const narrowStyles = stylesCss.slice(mobileStylesStart);

    expect(wideStyles).toContain(".day-wind-compact { display: none; }");
    expect(wideStyles).not.toMatch(/\.day-wind-full\s*\{[^}]*display:\s*none/);
    expect(narrowStyles).toContain(".day-wind-full { display: none; }");
    expect(narrowStyles).toContain(".day-wind-compact { display: inline-flex; }");
    expect(stylesCss).not.toMatch(/day-wind-(full|compact)[^}]*aria-hidden/);
  });

  it("keeps day wind spans in App.tsx free of aria-hidden", () => {
    for (const variant of ["full", "compact"] as const) {
      const needle = `dayWindSpanProps("${variant}")`;
      const start = appTsx.indexOf(needle);
      expect(start).toBeGreaterThan(-1);
      const snippet = appTsx.slice(start, start + 120);
      expect(snippet).not.toContain("aria-hidden");
    }
  });

  it("fits narrow day rows within a 390px viewport content width", () => {
    expect(mobileStylesStart).toBeGreaterThan(-1);
    const narrowStyles = stylesCss.slice(mobileStylesStart);
    const trackMinimum = parseNarrowDayRowTrackMinimumPx(narrowStyles);
    const rowMinimum =
      trackMinimum +
      NARROW_DAY_ROW_COLUMN_GAPS * NARROW_DAY_ROW_GAP_PX +
      NARROW_DAY_ROW_HORIZONTAL_PADDING_PX;
    expect(rowMinimum).toBeLessThanOrEqual(NARROW_FORECAST_CONTENT_WIDTH_PX);
    const tracks = parseNarrowDayRowTrackPx(narrowStyles);
    expect(tracks[0]).toBeGreaterThanOrEqual(NARROW_DAY_NAME_TRACK_MIN_PX);
    expect(tracks[2]).toBeGreaterThanOrEqual(NARROW_DAY_POP_TRACK_MIN_PX);
    expect(tracks[3]).toBeGreaterThanOrEqual(NARROW_DAY_WIND_TRACK_MIN_PX);
    expect(tracks[tracks.length - 1]).toBeGreaterThanOrEqual(
      NARROW_DAY_HIGH_TEMP_TRACK_MIN_PX,
    );
    expect(narrowStyles).toContain(".day-name { white-space: nowrap; }");
  });
});