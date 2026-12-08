/**
 * Upstream grids for the AQI heatmap, and the UTC date arithmetic behind them.
 *
 * AirNow names forecast and daily-max files after the day they were produced,
 * not the day they describe: a file stamped `US-261207-...` was issued on
 * 2026-12-07. `date` here is always the valid date, and the stamp is derived.
 *
 * Web-only; not part of the Rust/TypeScript contract lock.
 */

import type { AirFrameKind, AirPollutant } from "./airFrame";

const AIRNOW_FILES = "https://files.airnowtech.org/airnow";

/** AirNow's national combined-AQI grid: about 2.5 km, one file per hour, no key. */
export const AIR_FRAME_UPSTREAM = `${AIRNOW_FILES}/today/current_combined.grib2`;
/**
 * AirNow publishes the same national grid per pollutant, unkeyed and in the same
 * simple packing. Sizes measured 2026-12-08: 2.7 MB PM2.5, 2.9 MB ozone, 1.6 MB PM10.
 */
export const AIR_FRAME_UPSTREAMS: Record<AirPollutant, string> = {
  combined: AIR_FRAME_UPSTREAM,
  pm25: `${AIRNOW_FILES}/today/current_pm25.grib2`,
  ozone: `${AIRNOW_FILES}/today/current_ozone.grib2`,
  pm10: `${AIRNOW_FILES}/today/current_pm10.grib2`,
};

/** `YYYY-MM-DD` in UTC for a moment. */
export function utcDate(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
}

/** A real `YYYY-MM-DD` date, or null for anything else (month 13, Feb 30, …). */
export function parseUtcDate(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const value = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return value;
}

/** Move a `YYYY-MM-DD` date by whole UTC days. */
export function shiftUtcDate(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  return utcDate(new Date(Date.UTC(year, month - 1, day + days)));
}

/** `YYMMDD` as AirNow stamps its grid files. */
export function airFrameStamp(iso: string): string {
  return iso.slice(2).replaceAll("-", "");
}

/**
 * Default valid date: today for the observed and forecast grids, yesterday for
 * the daily max, because a day's max grid is published the following morning.
 */
export function defaultAirFrameDate(kind: AirFrameKind, now: Date = new Date()): string {
  const today = utcDate(now);
  if (kind === "daily-max") return shiftUtcDate(today, -1);
  if (kind === "forecast-tomorrow") return shiftUtcDate(today, 1);
  return today;
}

/**
 * One national grid for a kind and valid date.
 *
 * Forecast and max files are combined only, so `pollutant` is ignored for them
 * (the route rejects a pollutant request for those kinds before it gets here).
 */
export function airFrameUpstreamUrl(
  kind: AirFrameKind,
  validDate: string,
  pollutant: AirPollutant = "combined",
): string {
  if (kind === "current") return AIR_FRAME_UPSTREAMS[pollutant];
  // Both forecast files are stamped with the day before the day they describe.
  const stamp = airFrameStamp(shiftUtcDate(validDate, -1));
  if (kind === "forecast-today") return `${AIRNOW_FILES}/today/US-${stamp}-ForecastToday.grib2`;
  if (kind === "forecast-tomorrow") {
    return `${AIRNOW_FILES}/today/US-${stamp}-ForecastTomorrow.grib2`;
  }
  const day = validDate.replaceAll("-", "");
  return `${AIRNOW_FILES}/${validDate.slice(0, 4)}/${day}/US-${airFrameStamp(validDate)}-max_combined.grib2`;
}
