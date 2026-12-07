/**
 * Parse AirNow current observations into the web air current reading.
 * Web-only; Open-Meteo remains the contract source for hourly and daily peaks.
 */

import {
  POLLUTANT_ORDER,
  aqiCategory,
  roundAqi,
  type AirReading,
  type AqiCategoryName,
  type PollutantId,
} from "./domain";

export interface AirNowCurrent {
  reading: AirReading;
  category: AqiCategoryName;
  reportingArea: string | null;
  observedLabel: string | null;
}

const POLLUTANT_ALIASES: Record<string, PollutantId> = {
  "pm2.5": "pm25",
  pm25: "pm25",
  pm2_5: "pm25",
  ozone: "ozone",
  o3: "ozone",
  pm10: "pm10",
  no2: "no2",
  "nitrogen dioxide": "no2",
  co: "co",
  "carbon monoxide": "co",
  so2: "so2",
  "sulfur dioxide": "so2",
  "sulphur dioxide": "so2",
};

/**
 * Parse `/api/air-now` JSON into a current reading.
 * Returns null when the body is empty or has no usable AQI rows.
 */
export function parseAirNowObservations(body: unknown): AirNowCurrent | null {
  if (!Array.isArray(body) || body.length === 0) return null;

  const components: Array<number | null> = POLLUTANT_ORDER.map(() => null);
  let bestAqi: number | null = null;
  let bestCategory: AqiCategoryName | null = null;
  let reportingArea: string | null = null;
  let observedLabel: string | null = null;
  let time = "";

  for (const row of body) {
    if (!isRecord(row)) continue;
    const pollutant = pollutantId(stringField(row, "parameterName") ?? stringField(row, "ParameterName"));
    const aqi = roundAqi(
      numberField(row, "nowcastAQI") ?? numberField(row, "AQI") ?? numberField(row, "aqi"),
    );
    if (aqi === null) continue;
    if (pollutant) {
      const index = POLLUTANT_ORDER.findIndex((entry) => entry.id === pollutant);
      if (index >= 0) components[index] = aqi;
    }
    const categoryName =
      categoryFromName(stringField(row, "aqiCategoryName")) ??
      categoryFromName(stringField(row, "AQICategoryName")) ??
      categoryFromNested(row) ??
      aqiCategory(aqi);
    if (bestAqi === null || aqi > bestAqi) {
      bestAqi = aqi;
      bestCategory = categoryName;
      reportingArea =
        stringField(row, "reportingAreaName") ??
        stringField(row, "ReportingArea") ??
        reportingArea;
      observedLabel = formatObservedLabel(row) ?? observedLabel;
      time = observationTime(row) ?? time;
    }
  }

  if (bestAqi === null || bestCategory === null) return null;

  const reading: AirReading = {
    time: time || new Date().toISOString().slice(0, 16),
    usAqi: bestAqi,
    components,
  };
  return {
    reading,
    category: bestCategory,
    reportingArea,
    observedLabel,
  };
}

function pollutantId(raw: string | null): PollutantId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return POLLUTANT_ALIASES[key] ?? null;
}

function categoryFromName(raw: string | null): AqiCategoryName | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  for (const name of [
    "Good",
    "Moderate",
    "Unhealthy for Sensitive Groups",
    "Unhealthy",
    "Very Unhealthy",
    "Hazardous",
  ] as const) {
    if (cleaned === name.toLowerCase()) return name;
  }
  return null;
}

function categoryFromNested(row: Record<string, unknown>): AqiCategoryName | null {
  const category = row.Category ?? row.category;
  if (!isRecord(category)) return null;
  return categoryFromName(stringField(category, "Name") ?? stringField(category, "name"));
}

function formatObservedLabel(row: Record<string, unknown>): string | null {
  const date =
    stringField(row, "dateObserved") ?? stringField(row, "DateObserved");
  const hourRaw = row.hourObserved ?? row.HourObserved;
  const zone =
    stringField(row, "localTimeZone") ?? stringField(row, "LocalTimeZone");
  if (!date) return null;
  let hourText: string | null = null;
  if (typeof hourRaw === "number" && Number.isFinite(hourRaw)) {
    hourText = `${String(Math.trunc(hourRaw)).padStart(2, "0")}:00`;
  } else if (typeof hourRaw === "string" && hourRaw.trim()) {
    hourText = hourRaw.trim().length === 2 ? `${hourRaw.trim()}:00` : hourRaw.trim();
  }
  const parts = [date, hourText, zone].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : null;
}

function observationTime(row: Record<string, unknown>): string | null {
  const date =
    stringField(row, "dateObserved") ?? stringField(row, "DateObserved");
  if (!date) return null;
  const hourRaw = row.hourObserved ?? row.HourObserved;
  let hour = 0;
  if (typeof hourRaw === "number" && Number.isFinite(hourRaw)) hour = Math.trunc(hourRaw);
  else if (typeof hourRaw === "string") {
    const match = /^(\d{1,2})/.exec(hourRaw.trim());
    if (match) hour = Number(match[1]);
  }
  return `${date}T${String(hour).padStart(2, "0")}:00`;
}

function stringField(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function numberField(row: Record<string, unknown>, key: string): number | null {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
