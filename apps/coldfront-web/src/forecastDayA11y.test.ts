import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FORECAST_DAY_DETAILS_ID,
  dayRowButtonA11y,
  dayWindSpanProps,
} from "./forecastDayA11y";

const stylesPath = join(dirname(fileURLToPath(import.meta.url)), "styles.css");
const stylesCss = readFileSync(stylesPath, "utf8");
const mobileStylesStart = stylesCss.indexOf("@media (max-width: 900px)");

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
    expect(narrowStyles).toContain(".day-wind-full { display: none; }");
    expect(narrowStyles).toContain(".day-wind-compact { display: inline-flex; }");
    expect(stylesCss).not.toMatch(/day-wind-(full|compact)[^}]*aria-hidden/);
  });
});