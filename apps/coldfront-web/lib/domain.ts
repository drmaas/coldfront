/** Domain logic shared in spirit with `coldfront-core`. Fixtures keep them aligned. */

import { cloudCoverFromWeatherCode } from "./conditions";

export interface Place {
  zip: string;
  city: string;
  state: string;
  stateAbbreviation: string;
  latitude: number;
  longitude: number;
}

export interface Current {
  time: string;
  temperatureC: number;
  apparentC: number;
  humidity: number;
  windKmh: number;
  windDirectionDeg: number | null;
  weatherCode: number;
  /** Open-Meteo day/night flag for the place timezone. */
  isDay: boolean;
}

export interface Hour {
  time: string;
  temperatureC: number;
  weatherCode: number;
  precipProbability: number | null;
  isDay: boolean;
  cloudCoverPercent: number;
  windKmh: number;
  windDirectionDeg: number | null;
  precipitationMm: number | null;
  visibilityM: number | null;
}

export interface Day {
  date: string;
  weatherCode: number;
  tempMaxC: number;
  tempMinC: number;
  precipProbability: number;
  precipSumMm: number | null;
  windMaxKmh: number | null;
  sunrise: string | null;
  sunset: string | null;
  humidityMean: number | null;
}

export interface Forecast {
  latitude: number;
  longitude: number;
  timezone: string;
  current: Current;
  hourly: Hour[];
  daily: Day[];
}

export interface Alert {
  id: string;
  event: string;
  headline: string;
  severity: string;
  urgency: string;
  description: string;
  instruction: string;
  onset: string;
  ends: string;
  senderName: string;
}

export const AIRNOW_HOME = "https://www.airnow.gov/";

export const AIR_QUALITY_BASE = "https://air-quality-api.open-meteo.com/v1/air-quality";

const AIR_CURRENT_VARS =
  "us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_ozone,us_aqi_nitrogen_dioxide,us_aqi_carbon_monoxide,us_aqi_sulphur_dioxide,pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide,sulphur_dioxide";

const AIR_HOURLY_VARS =
  "us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_ozone,us_aqi_nitrogen_dioxide,us_aqi_carbon_monoxide,us_aqi_sulphur_dioxide";

export type AqiCategoryName =
  | "Good"
  | "Moderate"
  | "Unhealthy for Sensitive Groups"
  | "Unhealthy"
  | "Very Unhealthy"
  | "Hazardous";

export type PollutantId = "pm25" | "ozone" | "pm10" | "no2" | "co" | "so2";

export const POLLUTANT_ORDER: Array<{ id: PollutantId; label: string; key: string }> = [
  { id: "pm25", label: "PM2.5", key: "us_aqi_pm2_5" },
  { id: "ozone", label: "Ozone", key: "us_aqi_ozone" },
  { id: "pm10", label: "PM10", key: "us_aqi_pm10" },
  { id: "no2", label: "NO2", key: "us_aqi_nitrogen_dioxide" },
  { id: "co", label: "CO", key: "us_aqi_carbon_monoxide" },
  { id: "so2", label: "SO2", key: "us_aqi_sulphur_dioxide" },
];

export interface AirReading {
  time: string;
  usAqi: number | null;
  components: Array<number | null>;
}

export interface AirDay {
  date: string;
  maxAqi: number | null;
}

export interface AirQuality {
  current: AirReading | null;
  hourly: AirReading[];
  daily: AirDay[];
}

export function roundAirCoordinates(latitude: number, longitude: number): { latitude: number; longitude: number } {
  const round2 = (value: number) => roundHalfAwayFromZero(value * 100) / 100;
  return { latitude: round2(latitude), longitude: round2(longitude) };
}

export function airQualityUrl(latitude: number, longitude: number): string {
  const rounded = roundAirCoordinates(latitude, longitude);
  const params = new URLSearchParams({
    latitude: String(rounded.latitude),
    longitude: String(rounded.longitude),
    current: AIR_CURRENT_VARS,
    hourly: AIR_HOURLY_VARS,
    timezone: "auto",
    forecast_days: "5",
  });
  return `${AIR_QUALITY_BASE}?${params.toString()}`;
}

export interface AirNowCurrent {
  reading: AirReading;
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
 * Parse AirNow current observation rows into a current reading.
 * Returns null when the body is empty, not an array, or has no usable AQI rows.
 */
export function parseAirNowObservations(body: unknown): AirNowCurrent | null {
  if (!Array.isArray(body) || body.length === 0) return null;

  const components: Array<number | null> = POLLUTANT_ORDER.map(() => null);
  let bestAqi: number | null = null;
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
    if (bestAqi === null || aqi > bestAqi) {
      bestAqi = aqi;
      reportingArea =
        stringField(row, "reportingAreaName") ??
        stringField(row, "ReportingArea") ??
        reportingArea;
      observedLabel = formatObservedLabel(row) ?? observedLabel;
      time = observationTime(row) ?? time;
    }
  }

  if (bestAqi === null) return null;

  const reading: AirReading = {
    time: time || new Date().toISOString().slice(0, 16),
    usAqi: bestAqi,
    components,
  };
  return {
    reading,
    reportingArea,
    observedLabel,
  };
}

function pollutantId(raw: string | null): PollutantId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return POLLUTANT_ALIASES[key] ?? null;
}

function formatObservedLabel(row: Record<string, unknown>): string | null {
  const date = stringField(row, "dateObserved") ?? stringField(row, "DateObserved");
  const hourRaw = row.hourObserved ?? row.HourObserved;
  const zone = stringField(row, "localTimeZone") ?? stringField(row, "LocalTimeZone");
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
  const date = stringField(row, "dateObserved") ?? stringField(row, "DateObserved");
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

export function roundAqi(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (value < 0) return null;
  return roundHalfAwayFromZero(value);
}

/** Floor a forecast anchor to the top of its local hour for air hourly rows. */
export function airHourAnchorHour(anchorTime: string): string {
  if (anchorTime.length >= 13) return `${anchorTime.slice(0, 13)}:00`;
  return anchorTime;
}

export const AIR_CATEGORY_LEGEND =
  "Good · Moderate · Unhealthy for Sensitive Groups · Unhealthy · Very Unhealthy · Hazardous";

export function aqiCategory(rounded: number): AqiCategoryName {
  if (rounded <= 50) return "Good";
  if (rounded <= 100) return "Moderate";
  if (rounded <= 150) return "Unhealthy for Sensitive Groups";
  if (rounded <= 200) return "Unhealthy";
  if (rounded <= 300) return "Very Unhealthy";
  return "Hazardous";
}

export function aqiSwatchRgb(category: AqiCategoryName): [number, number, number] {
  switch (category) {
    case "Good":
      return [158, 255, 145];
    case "Moderate":
      return [255, 201, 5];
    case "Unhealthy for Sensitive Groups":
      return [255, 130, 5];
    case "Unhealthy":
      return [240, 34, 0];
    case "Very Unhealthy":
      return [137, 9, 151];
    default:
      return [100, 0, 21];
  }
}

export function formatAirFactsLine(reading: AirReading): string | null {
  const aqi = roundAqi(reading.usAqi);
  if (aqi === null) return null;
  return `Air ${aqi} · ${aqiCategory(aqi)}`;
}

export function aqiOneliner(category: AqiCategoryName, sensitive = false): string {
  void sensitive;
  switch (category) {
    case "Good":
      return "Air is fine for a normal day outside.";
    case "Moderate":
      return "Unusually sensitive people may want shorter hard exercise outside.";
    case "Unhealthy for Sensitive Groups":
      return "Sensitive groups should shorten outdoor activity.";
    case "Unhealthy":
      return "Everyone should cut back on long outdoor exertion.";
    case "Very Unhealthy":
      return "Avoid outdoor activity.";
    default:
      return "Stay indoors and keep windows closed.";
  }
}

function airPollenPhrase(category: AqiCategoryName): string {
  switch (category) {
    case "Good":
      return "Outdoor air is clean";
    case "Moderate":
      return "Air quality is moderate";
    case "Unhealthy for Sensitive Groups":
      return "Air is unhealthy for sensitive groups";
    case "Unhealthy":
      return "Air is unhealthy";
    case "Very Unhealthy":
      return "Air is very unhealthy";
    default:
      return "Air is hazardous";
  }
}

function airPollenConnector(category: AqiCategoryName, pollen: PollenBand): "and" | "but" {
  const cleanAir = category === "Good" || category === "Moderate";
  const highPollen = pollen === "high" || pollen === "very_high";
  return cleanAir && highPollen ? "but" : "and";
}

function airPollenOutlookLevel(band: PollenBand): string {
  switch (band) {
    case "low":
      return "low";
    case "moderate":
      return "moderate";
    case "high":
      return "high";
    default:
      return "very high";
  }
}

/** One-day outlook naming air quality and pollen when both are known. */
export function airPollenOutlook(
  air: AqiCategoryName | null,
  pollen: PollenBand | null,
): string | null {
  if (air !== null && pollen !== null) {
    const connector = airPollenConnector(air, pollen);
    return `${airPollenPhrase(air)} ${connector} pollen is ${airPollenOutlookLevel(pollen)}.`;
  }
  if (air !== null) return aqiOneliner(air);
  if (pollen !== null) return pollenAdvice(pollen);
  return null;
}

export type PollenBand = "low" | "moderate" | "high" | "very_high";
export type PollenType = "tree" | "grass" | "weed";

export const ATMOSPORE_HOME = "https://atmospore.com/";

export const POLLEN_TYPES: Array<{ id: PollenType; label: string }> = [
  { id: "tree", label: "Trees" },
  { id: "grass", label: "Grass" },
  { id: "weed", label: "Weeds" },
];

/** Atmospore risk levels, normalized to one spelling. Unknown values are null. */
export function pollenBand(value: unknown): PollenBand | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (
    normalized === "low" ||
    normalized === "moderate" ||
    normalized === "high" ||
    normalized === "very_high"
  ) {
    return normalized;
  }
  return null;
}

export function pollenBandLabel(band: PollenBand): string {
  switch (band) {
    case "low":
      return "Low";
    case "moderate":
      return "Moderate";
    case "high":
      return "High";
    default:
      return "Very high";
  }
}

export function pollenBandRank(band: PollenBand | null): number {
  switch (band) {
    case "low":
      return 1;
    case "moderate":
      return 2;
    case "high":
      return 3;
    case "very_high":
      return 4;
    default:
      return 0;
  }
}

/**
 * A species earns a row when it has grains or a band above Low. Real payloads
 * list many species at zero, and a column of identical rows hides the signal.
 */
export function pollenSpeciesHasSignal(species: {
  band: PollenBand;
  value: number | null;
}): boolean {
  return (species.value !== null && species.value > 0) || pollenBandRank(species.band) > 1;
}

export function pollenWorstBand(bands: ReadonlyArray<PollenBand | null>): PollenBand | null {
  let worst: PollenBand | null = null;
  for (const band of bands) {
    if (pollenBandRank(band) > pollenBandRank(worst)) worst = band;
  }
  return worst;
}

export function pollenSwatchRgb(band: PollenBand): [number, number, number] {
  switch (band) {
    case "low":
      return [158, 255, 145];
    case "moderate":
      return [255, 201, 5];
    case "high":
      return [255, 130, 5];
    default:
      return [240, 34, 0];
  }
}

export function pollenAdvice(band: PollenBand): string {
  switch (band) {
    case "low":
      return "Pollen is low. Most people can be outside as usual.";
    case "moderate":
      return "Pollen is moderate. Sensitive people may get symptoms.";
    case "high":
      return "Pollen is high. Allergy sufferers should limit time outside.";
    default:
      return "Pollen is very high. Stay indoors if pollen triggers your symptoms.";
  }
}

export function pollenTypeLabel(type: PollenType): string {
  return POLLEN_TYPES.find((entry) => entry.id === type)?.label ?? type;
}

export function dominantPollutant(reading: AirReading): (typeof POLLUTANT_ORDER)[number] | null {
  const target = roundAqi(reading.usAqi);
  if (target === null) return null;
  for (let index = 0; index < POLLUTANT_ORDER.length; index++) {
    if (roundAqi(reading.components[index]) === target) return POLLUTANT_ORDER[index];
  }
  return null;
}

export function airHourlyNext24(quality: AirQuality, anchorTime: string): AirReading[] {
  const hourStart = airHourAnchorHour(anchorTime);
  return quality.hourly.filter((row) => row.time >= hourStart).slice(0, 24);
}

export function airDailyPeaks(hourly: AirReading[], limit = 5): AirDay[] {
  const byDate = new Map<string, number | null>();
  for (const row of hourly) {
    const rounded = roundAqi(row.usAqi);
    if (rounded === null) continue;
    const date = row.time.slice(0, 10);
    const current = byDate.get(date);
    if (current === undefined || current === null || rounded > current) {
      byDate.set(date, rounded);
    }
  }
  return [...byDate.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .slice(0, limit)
    .map(([date, maxAqi]) => ({ date, maxAqi }));
}

export function parseAirQuality(body: unknown): AirQuality {
  const value = record(body, "body");
  const hourly = record(value.hourly, "hourly");
  const times = stringArray(hourly, "time");
  if (times.length === 0) throw new Error("empty hourly");
  if (!Array.isArray(hourly.us_aqi)) throw new Error("missing hourly us_aqi");

  const hourlyRows = parseAirReadingRows(hourly, times);
  const currentValue = value.current;
  const current =
    currentValue !== undefined && isRecord(currentValue) ? parseAirReading(currentValue) : null;

  const hasCurrent = current !== null && roundAqi(current.usAqi) !== null;
  const hasHourly = hourlyRows.some((row) => roundAqi(row.usAqi) !== null);
  if (!hasCurrent && !hasHourly) throw new Error("no usable aqi");

  return {
    current,
    hourly: hourlyRows,
    daily: airDailyPeaks(hourlyRows, 5),
  };
}

function parseAirReadingRows(hourly: Record<string, unknown>, times: string[]): AirReading[] {
  const usAqi = optionalAirNumberArray(hourly, "us_aqi", times.length);
  const components = POLLUTANT_ORDER.map((pollutant) =>
    optionalAirNumberArray(hourly, pollutant.key, times.length),
  );
  return times.map((time, index) => ({
    time,
    usAqi: usAqi[index] ?? null,
    components: components.map((column) => column[index] ?? null),
  }));
}

function parseAirReading(current: Record<string, unknown>): AirReading {
  const time = requiredString(current, "time");
  const usAqi = optionalFiniteNumber(current.us_aqi);
  const components = POLLUTANT_ORDER.map((pollutant) => optionalFiniteNumber(current[pollutant.key]));
  return { time, usAqi, components };
}

function optionalAirNumberArray(
  value: Record<string, unknown>,
  key: string,
  length: number,
): Array<number | null> {
  const item = value[key];
  if (!Array.isArray(item) || item.length !== length) return Array.from({ length }, () => null);
  return item.map((entry) => optionalFiniteNumber(entry));
}

function optionalFiniteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

export interface WeatherInfo {
  label: string;
  icon: string;
}

export interface RadarFrame {
  offsetMinutes: number;
  /** Even-minute UTC instant in milliseconds (same floor as the archive layer stamp). */
  instantMs: number;
  layer: string;
  label: string;
}

export interface TilePoint {
  zoom: number;
  x: number;
  y: number;
  pixelX: number;
  pixelY: number;
}

export interface TileWindow {
  zoom: number;
  originX: number;
  originY: number;
  spanX: number;
  spanY: number;
  pinX: number;
  pinY: number;
}

/** Alternate tile to draw when `(zoom, x, y)` is not cached yet. */
export interface TileFallback {
  zoom: number;
  x: number;
  y: number;
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  destX: number;
  destY: number;
  destW: number;
  destH: number;
}

export const IEM_TILE_ORIGIN = "https://iem.weather.im/cache/tile.py/1.0.0";
export const APPLET_ZOOM_MIN = 5;
export const APPLET_ZOOM_MAX = 11;
export const TILE_SIZE = 256;
/** Extra tiles around the live viewport while gesturing. */
export const LIVE_TILE_MARGIN = 2;

export function isUsZip(value: string): boolean {
  return /^\d{5}$/.test(value);
}

export interface GeocodeHit {
  name: string;
  admin1: string;
  stateAbbreviation: string;
  latitude: number;
  longitude: number;
  postcodes: string[];
}

const US_STATE_ABBREVIATIONS: Record<string, string> = {
  Alabama: "AL",
  Alaska: "AK",
  Arizona: "AZ",
  Arkansas: "AR",
  California: "CA",
  Colorado: "CO",
  Connecticut: "CT",
  Delaware: "DE",
  "District of Columbia": "DC",
  Florida: "FL",
  Georgia: "GA",
  Hawaii: "HI",
  Idaho: "ID",
  Illinois: "IL",
  Indiana: "IN",
  Iowa: "IA",
  Kansas: "KS",
  Kentucky: "KY",
  Louisiana: "LA",
  Maine: "ME",
  Maryland: "MD",
  Massachusetts: "MA",
  Michigan: "MI",
  Minnesota: "MN",
  Mississippi: "MS",
  Missouri: "MO",
  Montana: "MT",
  Nebraska: "NE",
  Nevada: "NV",
  "New Hampshire": "NH",
  "New Jersey": "NJ",
  "New Mexico": "NM",
  "New York": "NY",
  "North Carolina": "NC",
  "North Dakota": "ND",
  Ohio: "OH",
  Oklahoma: "OK",
  Oregon: "OR",
  Pennsylvania: "PA",
  "Rhode Island": "RI",
  "South Carolina": "SC",
  "South Dakota": "SD",
  Tennessee: "TN",
  Texas: "TX",
  Utah: "UT",
  Vermont: "VT",
  Virginia: "VA",
  Washington: "WA",
  "West Virginia": "WV",
  Wisconsin: "WI",
  Wyoming: "WY",
};

export function stateAbbreviation(admin1: string): string {
  return US_STATE_ABBREVIATIONS[admin1] ?? admin1;
}

export function parseGeocodeSearch(body: unknown): GeocodeHit[] {
  const value = record(body, "geocode response");
  if (!Array.isArray(value.results)) return [];
  const hits: GeocodeHit[] = [];
  for (const entry of value.results) {
    if (!isRecord(entry)) continue;
    if (text(entry, "country_code") !== "US") continue;
    const name = text(entry, "name");
    if (!name) continue;
    const admin1 = text(entry, "admin1");
    const latitude = typeof entry.latitude === "number" ? entry.latitude : NaN;
    const longitude = typeof entry.longitude === "number" ? entry.longitude : NaN;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    const postcodes = Array.isArray(entry.postcodes)
    ? entry.postcodes.filter((item): item is string => typeof item === "string")
    : [];
    hits.push({
      name,
      admin1,
      stateAbbreviation: stateAbbreviation(admin1),
      latitude,
      longitude,
      postcodes,
    });
  }
  return hits;
}

export function placeFromGeocodeHit(hit: GeocodeHit): Place {
  const zip = hit.postcodes.find((postcode) => isUsZip(postcode)) ?? "";
  return {
    zip,
    city: hit.name,
    state: hit.admin1,
    stateAbbreviation: hit.stateAbbreviation,
    latitude: hit.latitude,
    longitude: hit.longitude,
  };
}

export function formatGeocodeLabel(hit: GeocodeHit): string {
  const zip = hit.postcodes.find((postcode) => isUsZip(postcode));
  const location = `${hit.name}, ${hit.stateAbbreviation || hit.admin1}`;
  if (zip) return `${location} (${zip})`;
  return `${location} (${hit.latitude.toFixed(2)}, ${hit.longitude.toFixed(2)})`;
}

export function roundHalfAwayFromZero(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value >= 0) return Math.floor(value + 0.5);
  return Math.ceil(value - 0.5);
}

export function celsiusToFahrenheit(celsius: number): number {
  return (celsius * 9) / 5 + 32;
}

export function kmhToMph(kmh: number): number {
  return kmh / 1.609344;
}

export function displayTemperature(celsius: number, fahrenheit: boolean): number {
  return roundHalfAwayFromZero(fahrenheit ? celsiusToFahrenheit(celsius) : celsius);
}

export function displayWindMph(kmh: number): number {
  return roundHalfAwayFromZero(kmhToMph(kmh));
}

export function describe(code: number): WeatherInfo {
  if (code === 0) return { label: "Clear", icon: "clear" };
  if (code === 1) return { label: "Mainly clear", icon: "mainly-clear" };
  if (code === 2) return { label: "Partly cloudy", icon: "partly-cloudy" };
  if (code === 3) return { label: "Overcast", icon: "overcast" };
  if (code === 45 || code === 48) return { label: "Fog", icon: "fog" };
  if (code === 51 || code === 53 || code === 55) return { label: "Drizzle", icon: "drizzle" };
  if (code === 56 || code === 57) return { label: "Freezing drizzle", icon: "freezing-drizzle" };
  if (code === 61 || code === 63 || code === 65) return { label: "Rain", icon: "rain" };
  if (code === 66 || code === 67) return { label: "Freezing rain", icon: "freezing-rain" };
  if (code === 71 || code === 73 || code === 75 || code === 77) return { label: "Snow", icon: "snow" };
  if (code === 80 || code === 81 || code === 82) return { label: "Rain showers", icon: "rain-showers" };
  if (code === 85 || code === 86) return { label: "Snow showers", icon: "snow-showers" };
  if (code === 95 || code === 96 || code === 99) return { label: "Thunderstorm", icon: "thunder" };
  return { label: "Unknown", icon: "unknown" };
}

/** Day or night display icon id from a `describe` icon and Open-Meteo `is_day`. */
export function displayIcon(icon: string, isDay: boolean): string {
  if (!isDay) {
    if (icon === "clear") return "clear-night";
    if (icon === "mainly-clear") return "mainly-clear-night";
    if (icon === "partly-cloudy") return "partly-cloudy-night";
  }
  switch (icon) {
    case "clear":
    case "mainly-clear":
    case "partly-cloudy":
    case "overcast":
    case "fog":
    case "drizzle":
    case "freezing-drizzle":
    case "rain":
    case "freezing-rain":
    case "snow":
    case "rain-showers":
    case "snow-showers":
    case "thunder":
    case "clear-night":
    case "mainly-clear-night":
    case "partly-cloudy-night":
      return icon;
    default:
      return "unknown";
  }
}

export function parseZippopotam(body: unknown): Place {
  const value = record(body, "zip response");
  const places = value.places;
  if (!Array.isArray(places) || places.length === 0) {
    throw new Error("no place found for that ZIP code");
  }
  const place = record(places[0], "place");
  return {
    zip: requiredString(value, "post code"),
    city: requiredString(place, "place name"),
    state: requiredString(place, "state"),
    stateAbbreviation: requiredString(place, "state abbreviation"),
    latitude: Number(requiredString(place, "latitude")),
    longitude: Number(requiredString(place, "longitude")),
  };
}

export function parseOpenMeteo(body: unknown): Forecast {
  const value = record(body, "forecast");
  const current = record(value.current, "current");
  const hourly = record(value.hourly, "hourly");
  const daily = record(value.daily, "daily");
  const hourTimes = stringArray(hourly, "time");
  const hourTemps = numberArray(hourly, "temperature_2m");
  const hourCodes = numberArray(hourly, "weather_code");
  const hourPops = optionalPrecipArray(hourly, "precipitation_probability", hourTimes.length);
  const hourIsDay = numberArray(hourly, "is_day");
  const hourClouds = optionalNumberArray(hourly, "cloud_cover", hourTimes.length);
  const hourWinds = optionalNumberArray(hourly, "wind_speed_10m", hourTimes.length);
  const hourDirections = optionalNumberArray(hourly, "wind_direction_10m", hourTimes.length);
  const hourPrecips = optionalNumberArray(hourly, "precipitation", hourTimes.length);
  const hourVisibility = optionalNumberArray(hourly, "visibility", hourTimes.length);
  if (
    hourTimes.length !== hourTemps.length ||
    hourTimes.length !== hourCodes.length ||
    hourTimes.length !== hourPops.length ||
    hourTimes.length !== hourIsDay.length
  ) {
    throw new Error("hourly length mismatch");
  }
  const dayTimes = stringArray(daily, "time");
  const dayCodes = numberArray(daily, "weather_code");
  const dayMax = numberArray(daily, "temperature_2m_max");
  const dayMin = numberArray(daily, "temperature_2m_min");
  const dayPops = numberArray(daily, "precipitation_probability_max");
  const daySums = optionalNumberArray(daily, "precipitation_sum", dayTimes.length);
  const dayWinds = optionalNumberArray(daily, "wind_speed_10m_max", dayTimes.length);
  const daySunrise = optionalStringArray(daily, "sunrise", dayTimes.length);
  const daySunset = optionalStringArray(daily, "sunset", dayTimes.length);
  const dayHumidity = optionalNumberArray(daily, "relative_humidity_2m_mean", dayTimes.length);
  if (
    dayTimes.length !== dayCodes.length ||
    dayTimes.length !== dayMax.length ||
    dayTimes.length !== dayMin.length ||
    dayTimes.length !== dayPops.length
  ) {
    throw new Error("daily length mismatch");
  }
  return {
    latitude: requiredNumber(value, "latitude"),
    longitude: requiredNumber(value, "longitude"),
    timezone: requiredString(value, "timezone"),
    current: {
      time: requiredString(current, "time"),
      temperatureC: requiredNumber(current, "temperature_2m"),
      apparentC: requiredNumber(current, "apparent_temperature"),
      humidity: roundHalfAwayFromZero(requiredNumber(current, "relative_humidity_2m")),
      windKmh: requiredNumber(current, "wind_speed_10m"),
      windDirectionDeg: optionalNumber(current, "wind_direction_10m"),
      weatherCode: roundHalfAwayFromZero(requiredNumber(current, "weather_code")),
      isDay: requiredNumber(current, "is_day") !== 0,
    },
    hourly: hourTimes.map((time, index) => {
      const weatherCode = roundHalfAwayFromZero(hourCodes[index]);
      return {
        time,
        temperatureC: hourTemps[index],
        weatherCode,
        precipProbability: hourPops[index],
        isDay: hourIsDay[index] !== 0,
        cloudCoverPercent:
          hourClouds[index] ?? cloudCoverFromWeatherCode(weatherCode),
        windKmh: hourWinds[index] ?? 0,
        windDirectionDeg: hourDirections[index],
        precipitationMm: hourPrecips[index],
        visibilityM: hourVisibility[index],
      };
    }),
    daily: dayTimes.map((date, index) => ({
      date,
      weatherCode: roundHalfAwayFromZero(dayCodes[index]),
      tempMaxC: dayMax[index],
      tempMinC: dayMin[index],
      precipProbability: roundHalfAwayFromZero(dayPops[index]),
      precipSumMm: daySums[index],
      windMaxKmh: dayWinds[index],
      sunrise: daySunrise[index],
      sunset: daySunset[index],
      humidityMean:
        dayHumidity[index] === null ? null : roundHalfAwayFromZero(dayHumidity[index] as number),
    })),
  };
}

export function parseAlerts(body: unknown): Alert[] {
  const value = record(body, "alerts");
  if (!Array.isArray(value.features)) throw new Error("missing features");
  const alerts: Alert[] = [];
  for (const feature of value.features) {
    if (!isRecord(feature)) continue;
    const properties = feature.properties;
    if (!isRecord(properties)) continue;
    const event = text(properties, "event");
    if (!event) continue;
    alerts.push({
      id: typeof feature.id === "string" ? feature.id : "",
      event,
      headline: text(properties, "headline"),
      severity: text(properties, "severity"),
      urgency: text(properties, "urgency"),
      description: text(properties, "description"),
      instruction: text(properties, "instruction"),
      onset: text(properties, "onset"),
      ends: text(properties, "ends"),
      senderName: text(properties, "senderName"),
    });
  }
  return alerts;
}

const ALERT_MONTHS = [
  ["Jan", "january"],
  ["Feb", "february"],
  ["Mar", "march"],
  ["Apr", "april"],
  ["May", "may"],
  ["Jun", "june"],
  ["Jul", "july"],
  ["Aug", "august"],
  ["Sep", "september"],
  ["Oct", "october"],
  ["Nov", "november"],
  ["Dec", "december"],
] as const;

interface AlertTimeParts {
  month: number;
  day: number;
  hour12: number;
  minute: number;
  suffix: "AM" | "PM";
}

function parseAlertTime(value: string): AlertTimeParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return {
    month,
    day,
    hour12: hour % 12 === 0 ? 12 : hour % 12,
    minute,
    suffix: hour >= 12 ? "PM" : "AM",
  };
}

function formatAlertTimeParts(parts: AlertTimeParts): string {
  return `${ALERT_MONTHS[parts.month - 1][0]} ${parts.day}, ${parts.hour12}:${String(parts.minute).padStart(2, "0")} ${parts.suffix}`;
}

/** Format an NWS ISO 8601 time in its own offset, for example `Nov 17, 9:00 PM`. */
export function formatAlertTime(value: string): string {
  const trimmed = value.trim();
  const parts = parseAlertTime(trimmed);
  return parts ? formatAlertTimeParts(parts) : trimmed;
}

/** Formatted alert start time, or null when the headline already gives the same date and clock time. */
export function alertStartTime(onset: string, headline: string): string | null {
  const parts = parseAlertTime(onset);
  if (!parts) return null;
  let hay = headline.toLowerCase();
  for (const [short, name] of ALERT_MONTHS) {
    hay = hay.replaceAll(name, short.toLowerCase());
  }
  hay = hay.replace(/[^a-z0-9:]/g, "");
  const suffix = parts.suffix.toLowerCase();
  const date = `${ALERT_MONTHS[parts.month - 1][0].toLowerCase()}${parts.day}`;
  const matchesTime = (clock: string) => hay.includes(`${date}at${clock}`) || hay.includes(`${date}${clock}`);
  const clock = `${parts.hour12}:${String(parts.minute).padStart(2, "0")}${suffix}`;
  const hourOnly = `${parts.hour12}${suffix}`;
  const inHeadline = matchesTime(clock) || (parts.minute === 0 && matchesTime(hourOnly));
  return inHeadline ? null : formatAlertTimeParts(parts);
}

export function nextHours(forecast: Forecast, count: number): Hour[] {
  let start = 0;
  for (let index = 0; index < forecast.hourly.length; index += 1) {
    if (forecast.hourly[index].time <= forecast.current.time) start = index;
  }
  return forecast.hourly.slice(start, start + count);
}

export function formatAsOf(time: string): string {
  return formatClockTime(time) ?? time;
}

export function formatClockTime(time: string): string | null {
  const hour = clockHour(time);
  if (hour === null) return null;
  const minute = time.slice(14, 16) || "00";
  const suffix = hour >= 12 ? "PM" : "AM";
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${minute} ${suffix}`;
}

export function formatPrecipAmountMm(mm: number, fahrenheit: boolean): string {
  if (fahrenheit) return `${roundHalfAwayFromZero(mm / 25.4 * 100) / 100} in`;
  return `${roundHalfAwayFromZero(mm * 10) / 10} mm`;
}

export function hourLabel(time: string, isNow: boolean): string {
  if (isNow) return "Now";
  const hour = clockHour(time);
  if (hour === null) return time;
  if (hour === 0) return "12a";
  if (hour === 12) return "12p";
  if (hour < 12) return `${hour}a`;
  return `${hour - 12}p`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return WEEKDAYS[utc.getUTCDay()];
}

export const WEB_RADAR_INTERVAL_MS = 750;
export const APPLET_RADAR_INTERVAL_MS = 800;
/** Hold one archived air-quality hour for this long at 1×. */
export const WEB_AIR_HOUR_MS = 1200;
/** Wall-clock time Play may wait on one pending offset before skipping it. */
export const PLAYBACK_PENDING_STALL_MS = 12_000;
export const WEB_RADAR_STEP_MINUTES = 5;
export const APPLET_RADAR_STEP_MINUTES = 10;

export type RadarLookback = 1 | 2 | 3;
export type RadarSpeed = 1 | 2 | 4;

export function nextRadarLookback(lookback: RadarLookback): RadarLookback {
  if (lookback === 1) return 2;
  if (lookback === 2) return 3;
  return 1;
}

export function nextRadarSpeed(speed: RadarSpeed): RadarSpeed {
  if (speed === 1) return 2;
  if (speed === 2) return 4;
  return 1;
}

/** Next loop step: advance only onto a ready offset; wait while the next is still fetching. */
export type PlaybackStep =
  | { kind: "advance"; offsetMinutes: number }
  | { kind: "wait" }
  | { kind: "stay" };

export function nextPlaybackStep(
  full: readonly number[],
  ready: ReadonlySet<number>,
  pending: ReadonlySet<number>,
  shownOffset: number,
): PlaybackStep {
  if (full.length < 2) return { kind: "stay" };
  const start = full.indexOf(shownOffset);
  const from = start >= 0 ? start : 0;
  for (let step = 1; step < full.length; step += 1) {
    const offset = full[(from + step) % full.length];
    if (ready.has(offset)) return { kind: "advance", offsetMinutes: offset };
    if (pending.has(offset)) return { kind: "wait" };
  }
  return { kind: "stay" };
}

export function webRadarFrames(now: Date = new Date()): RadarFrame[] {
  return webRadarFramesFor(1, now);
}

/** Web radar frames for a lookback. Step stays five minutes. */
export function webRadarFramesFor(lookback: RadarLookback, now: Date = new Date()): RadarFrame[] {
  if (lookback === 1) {
    const frames: RadarFrame[] = [];
    for (let step = 11; step >= 0; step -= 1) frames.push(radarFrame(step * WEB_RADAR_STEP_MINUTES, now));
    return frames;
  }
  const oldest = lookback * 60;
  const steps = oldest / WEB_RADAR_STEP_MINUTES;
  const frames: RadarFrame[] = [];
  for (let step = steps; step >= 0; step -= 1) {
    frames.push(radarFrame(step * WEB_RADAR_STEP_MINUTES, now));
  }
  return frames;
}

export function appletRadarFrames(now: Date = new Date()): RadarFrame[] {
  return appletRadarFramesFor(1, now);
}

/** Applet radar frames for a lookback. One hour keeps 50…0; longer uses ten-minute steps. */
export function appletRadarFramesFor(lookback: RadarLookback, now: Date = new Date()): RadarFrame[] {
  if (lookback === 1) {
    return [50, 40, 30, 20, 10, 0].map((offset) => radarFrame(offset, now));
  }
  const oldest = lookback * 60;
  const steps = oldest / APPLET_RADAR_STEP_MINUTES;
  const frames: RadarFrame[] = [];
  for (let step = steps; step >= 0; step -= 1) {
    frames.push(radarFrame(step * APPLET_RADAR_STEP_MINUTES, now));
  }
  return frames;
}

/** Web playback interval for a speed multiplier (1× / 2× / 4×). */
export function webRadarIntervalMs(speed: RadarSpeed): number {
  return radarIntervalMs(WEB_RADAR_INTERVAL_MS, speed);
}

/** Applet playback interval for a speed multiplier (1× / 2× / 4×). */
export function appletRadarIntervalMs(speed: RadarSpeed): number {
  return radarIntervalMs(APPLET_RADAR_INTERVAL_MS, speed);
}

/** Web playback interval for one archived air-quality hour (1× / 2× / 4×). */
export function webAirIntervalMs(speed: RadarSpeed): number {
  return radarIntervalMs(WEB_AIR_HOUR_MS, speed);
}

function radarIntervalMs(baseMs: number, speed: RadarSpeed): number {
  return Math.max(1, roundHalfAwayFromZero(baseMs / speed));
}

/** Even-minute UTC instant (ms) for a radar offset. See Rust `radar_frame_instant`. */
export function radarFrameInstantMs(offsetMinutes: number, now: Date = new Date()): number {
  const ms = now.getTime() - offsetMinutes * 60_000;
  return ms - (((ms % 120_000) + 120_000) % 120_000);
}

/** IEM tile layer for one animation offset. See Rust `radar_layer`. */
export function radarLayer(offsetMinutes: number, now: Date = new Date()): string {
  if (offsetMinutes === 0) return "q2-hsr-900913";
  const stamp = new Date(radarFrameInstantMs(offsetMinutes, now));
  const y = stamp.getUTCFullYear();
  const month = String(stamp.getUTCMonth() + 1).padStart(2, "0");
  const day = String(stamp.getUTCDate()).padStart(2, "0");
  const hour = String(stamp.getUTCHours()).padStart(2, "0");
  const minute = String(stamp.getUTCMinutes()).padStart(2, "0");
  return `mrms::lcref-${y}${month}${day}${hour}${minute}`;
}

/** `h:mm AM/PM` for a radar frame instant. Empty/unknown zone uses the runtime default. */
export function formatRadarClock(instantMs: number, timeZone?: string | null): string {
  const options: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  };
  const zone = timeZone?.trim();
  if (zone) options.timeZone = zone;
  try {
    const parts = new Intl.DateTimeFormat("en-US", options).formatToParts(new Date(instantMs));
    const hour = parts.find((part) => part.type === "hour")?.value;
    const minute = parts.find((part) => part.type === "minute")?.value;
    const dayPeriod = parts.find((part) => part.type === "dayPeriod")?.value;
    if (hour && minute && dayPeriod) return `${hour}:${minute} ${dayPeriod}`;
  } catch {
    // Invalid IANA zone — fall through to the runtime default.
  }
  if (zone) return formatRadarClock(instantMs, null);
  return new Intl.DateTimeFormat("en-US", options).format(new Date(instantMs));
}

export function iemTileUrl(layer: string, zoom: number, x: number, y: number): string {
  return `${IEM_TILE_ORIGIN}/${layer}/${zoom}/${x}/${y}.png`;
}

/**
 * Cache-busting retry URL for a radar tile that hit a cached upstream error.
 *
 * IEM's tile edge can cache a 422 response for a fresh archive tile, so a
 * unique query token is needed to reach the origin again.
 */
export function iemTileRetryUrl(url: string, nonce: number): string {
  return `${url}?retry=${nonce}`;
}

export function iemTileTemplate(layer: string): string {
  return `${IEM_TILE_ORIGIN}/${layer}/{z}/{x}/{y}.png`;
}

/**
 * MapTiler raster style id for the web map. `dataviz-v4` replaces the deprecated
 * `basic-v2`, which MapTiler no longer supports. Not contract-locked: the applet
 * keeps its own `maptiler_style` in coldfront-core.
 */
export function maptilerStyle(dark: boolean): "dataviz-v4-light" | "dataviz-v4-dark" {
  return dark ? "dataviz-v4-dark" : "dataviz-v4-light";
}

/** Clear color behind missing basemap tiles. */
export function mapBackgroundCss(dark: boolean): string {
  return dark ? "#18191c" : "#f2f2f0";
}

/**
 * Version token on basemap tile URLs. Bumping it rotates the 86400 s tile cache
 * so a style change cannot mix old and new cartography.
 */
export const WEB_MAP_TILE_VERSION = "2";

/** Same-origin basemap tile path. Dark mode asks the Worker for the dark style. */
export function webMapTilePath(zoom: number, x: number, y: number, dark: boolean): string {
  const path = `/api/map/${zoom}/${x}/${y}.png?v=${WEB_MAP_TILE_VERSION}`;
  return dark ? `${path}&dark=1` : path;
}

export function latLonToTile(latitude: number, longitude: number, zoom: number): TilePoint {
  const [x, y] = world(latitude, longitude, zoom);
  const tileX = Math.max(0, Math.floor(x));
  const tileY = Math.max(0, Math.floor(y));
  return {
    zoom,
    x: tileX,
    y: tileY,
    pixelX: clampPixel((x - tileX) * 256),
    pixelY: clampPixel((y - tileY) * 256),
  };
}

export function tileWindow(
  latitude: number,
  longitude: number,
  zoom: number,
  spanX: number,
  spanY: number,
): TileWindow {
  const [x, y] = world(latitude, longitude, zoom);
  const limitX = Math.max(0, 2 ** zoom - spanX);
  const limitY = Math.max(0, 2 ** zoom - spanY);
  const originX = clamp(roundHalfAwayFromZero(x - spanX / 2), 0, limitX);
  const originY = clamp(roundHalfAwayFromZero(y - spanY / 2), 0, limitY);
  return {
    zoom,
    originX,
    originY,
    spanX,
    spanY,
    pinX: Math.max(0, roundHalfAwayFromZero((x - originX) * 256)),
    pinY: Math.max(0, roundHalfAwayFromZero((y - originY) * 256)),
  };
}

/** Ordered parent/child substitutes for a missing tile at `(zoom, x, y)`. */
export function tileFallbacks(zoom: number, x: number, y: number): TileFallback[] {
  const clampedZoom = Math.min(APPLET_ZOOM_MAX, Math.max(APPLET_ZOOM_MIN, zoom));
  const limit = 2 ** clampedZoom;
  const tileX = Math.min(Math.max(0, x), Math.max(0, limit - 1));
  const tileY = Math.min(Math.max(0, y), Math.max(0, limit - 1));
  const out: TileFallback[] = [];

  for (let steps = 1; steps <= 2; steps += 1) {
    const parentZoom = clampedZoom - steps;
    if (parentZoom < APPLET_ZOOM_MIN || parentZoom >= clampedZoom) continue;
    const cell = TILE_SIZE >> steps;
    const mask = (1 << steps) - 1;
    out.push({
      zoom: parentZoom,
      x: tileX >> steps,
      y: tileY >> steps,
      srcX: (tileX & mask) * cell,
      srcY: (tileY & mask) * cell,
      srcW: cell,
      srcH: cell,
      destX: 0,
      destY: 0,
      destW: TILE_SIZE,
      destH: TILE_SIZE,
    });
  }

  const childZoom = clampedZoom + 1;
  if (childZoom <= APPLET_ZOOM_MAX) {
    const half = TILE_SIZE / 2;
    for (const [dx, dy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      out.push({
        zoom: childZoom,
        x: tileX * 2 + dx,
        y: tileY * 2 + dy,
        srcX: 0,
        srcY: 0,
        srcW: TILE_SIZE,
        srcH: TILE_SIZE,
        destX: dx * half,
        destY: dy * half,
        destW: half,
        destH: half,
      });
    }
  }

  return out;
}

export function chartPoints(
  values: number[],
  columnWidth: number,
  height: number,
  pad = 8,
): Array<{ x: number; y: number }> {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values.map((value, index) => ({
    x: columnWidth * index + columnWidth / 2,
    y: pad + (1 - (value - min) / span) * (height - pad * 2),
  }));
}

export function rangePlacement(
  low: number,
  high: number,
  scaleMin: number,
  scaleMax: number,
): { left: number; width: number } {
  const span = scaleMax - scaleMin || 1;
  const left = clamp(((low - scaleMin) / span) * 100, 0, 100);
  const right = clamp(((high - scaleMin) / span) * 100, 0, 100);
  return { left, width: Math.max(right - left, high === low ? 2 : 0) };
}

function radarFrame(offsetMinutes: number, now: Date): RadarFrame {
  return {
    offsetMinutes,
    instantMs: radarFrameInstantMs(offsetMinutes, now),
    layer: radarLayer(offsetMinutes, now),
    label: offsetMinutes === 0 ? "Latest scan" : `${offsetMinutes} min ago`,
  };
}

function world(latitude: number, longitude: number, zoom: number): [number, number] {
  const tiles = 2 ** zoom;
  const x = ((longitude + 180) / 360) * tiles;
  const latRad = (latitude * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * tiles;
  return [x, y];
}

function clampPixel(value: number): number {
  return clamp(roundHalfAwayFromZero(value), 0, 255);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clockHour(time: string): number | null {
  const hour = Number(time.slice(11, 13));
  return Number.isInteger(hour) ? hour : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`missing ${name}`);
  return value;
}

function requiredString(value: Record<string, unknown>, key: string): string {
  const item = value[key];
  if (typeof item !== "string" || item.length === 0) throw new Error(`missing ${key}`);
  return item;
}

function requiredNumber(value: Record<string, unknown>, key: string): number {
  const item = value[key];
  if (typeof item !== "number" || !Number.isFinite(item)) throw new Error(`missing ${key}`);
  return item;
}

function stringArray(value: Record<string, unknown>, key: string): string[] {
  const item = value[key];
  if (!Array.isArray(item)) throw new Error(`missing ${key}`);
  return item.map((entry) => {
    if (typeof entry !== "string") throw new Error(`bad ${key}`);
    return entry;
  });
}

function numberArray(value: Record<string, unknown>, key: string): number[] {
  const item = value[key];
  if (!Array.isArray(item)) throw new Error(`missing ${key}`);
  return item.map((entry) => {
    if (entry === null) return 0;
    if (typeof entry !== "number" || !Number.isFinite(entry)) throw new Error(`bad ${key}`);
    return entry;
  });
}

function optionalPrecipArray(
  value: Record<string, unknown>,
  key: string,
  length: number,
): Array<number | null> {
  const item = value[key];
  if (!Array.isArray(item)) return Array.from({ length }, () => null);
  if (item.length !== length) throw new Error(`bad ${key}`);
  return item.map((entry) => {
    if (entry === null) return null;
    if (typeof entry !== "number" || !Number.isFinite(entry)) throw new Error(`bad ${key}`);
    return roundHalfAwayFromZero(entry);
  });
}

function optionalNumberArray(
  value: Record<string, unknown>,
  key: string,
  length: number,
): Array<number | null> {
  const item = value[key];
  if (!Array.isArray(item) || item.length !== length) return Array.from({ length }, () => null);
  return item.map((entry) => {
    if (entry === null) return null;
    if (typeof entry !== "number" || !Number.isFinite(entry)) return null;
    return entry;
  });
}

function optionalStringArray(
  value: Record<string, unknown>,
  key: string,
  length: number,
): Array<string | null> {
  const item = value[key];
  if (!Array.isArray(item) || item.length !== length) return Array.from({ length }, () => null);
  return item.map((entry) => (typeof entry === "string" && entry.length > 0 ? entry : null));
}

function text(value: Record<string, unknown>, key: string): string {
  const item = value[key];
  return typeof item === "string" ? item : "";
}

function optionalNumber(value: Record<string, unknown>, key: string): number | null {
  const item = value[key];
  if (typeof item !== "number" || !Number.isFinite(item)) return null;
  return item;
}

export * from "./conditions";
