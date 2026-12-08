/**
 * AirNow monitor stations for the AQI heatmap marker layer.
 *
 * The heatmap is inverse-distance weighted, so it cannot say where a reading
 * came from. This module validates the route's bounding box, reads AirNow's
 * per-monitor observations, and trims them to what the popover shows.
 *
 * Web-only; not part of the Rust/TypeScript contract lock.
 */

export interface AirStation {
  name: string;
  state: string;
  country: string;
  latitude: number;
  longitude: number;
  /** NowCast AQI when AirNow reports one, else the AQI field. */
  aqi: number;
  /** `PM2.5`, `Ozone`, `PM10`, `CO`, `NO2`, `SO2`, or AirNow's own label. */
  parameter: string;
  /** AirNow's UTC stamp, `YYYY-MM-DDTHH`, verbatim. */
  observedAt: string;
}

export interface StationsBbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** `/aq/data/` is quota limited (about 500 requests/hour/key), so one box per view. */
export const AIR_STATIONS_PARAMETERS = "PM25,OZONE,PM10,CO,NO2,SO2";
/** Marker layer cap. A national view has far more monitors than pixels. */
export const AIR_STATIONS_MAX = 200;
export const AIR_STATIONS_MAX_LON_SPAN = 80;
export const AIR_STATIONS_MAX_LAT_SPAN = 45;
/** How far back the observation query reaches; AirNow posts hourly. */
export const AIR_STATIONS_LOOKBACK_HOURS = 2;

/** `bbox=west,south,east,north` in degrees. Null when absent, malformed, or too wide. */
export function parseStationsBbox(raw: string | null | undefined): StationsBbox | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  const parts = raw.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 4 || !parts.every((value) => Number.isFinite(value))) return null;
  const [west, south, east, north] = parts;
  if (west < -180 || east > 180 || south < -90 || north > 90) return null;
  if (east <= west || north <= south) return null;
  if (east - west > AIR_STATIONS_MAX_LON_SPAN || north - south > AIR_STATIONS_MAX_LAT_SPAN) {
    return null;
  }
  return { west, south, east, north };
}

/** Request parameter form, three decimals, in AirNow's west,south,east,north order. */
export function stationsBboxParam(bbox: StationsBbox): string {
  return [bbox.west, bbox.south, bbox.east, bbox.north]
    .map((value) => value.toFixed(3))
    .join(",");
}

/** Cache API key: one box rounded to a tenth of a degree, one UTC hour. */
export function airStationsCacheKey(
  requestUrl: URL | string,
  bbox: StationsBbox,
  hourSec: number,
): Request {
  const key = new URL(String(requestUrl));
  key.pathname = "/api/air-stations";
  key.search = "";
  key.searchParams.set(
    "bbox",
    [bbox.west, bbox.south, bbox.east, bbox.north].map((value) => value.toFixed(1)).join(","),
  );
  key.searchParams.set("hour", String(hourSec));
  return new Request(key.toString(), { method: "GET" });
}

/**
 * Read AirNow's observation payload.
 *
 * AirNow's JSON uses PascalCase (`SiteName`, `NowcastAQI`, `UTC`); some gateways
 * return the same fields in camelCase. Both are accepted, unknown or incomplete
 * rows are dropped, and one marker per site keeps the highest AQI so a monitor
 * that reports several pollutants does not stack rings on one point.
 */
export function parseAirStations(payload: unknown): AirStation[] {
  const rows = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { stations?: unknown }).stations)
      ? ((payload as { stations: unknown[] }).stations)
      : [];
  const bySite = new Map<string, AirStation>();
  for (const entry of rows) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const latitude = finite(field(raw, ["Latitude", "latitude"]));
    const longitude = finite(field(raw, ["Longitude", "longitude"]));
    const aqi = finite(field(raw, ["NowcastAQI", "nowcastAqi", "AQI", "aqi"]));
    if (latitude === null || longitude === null || aqi === null) continue;
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue;
    if (aqi < 0 || aqi > 500) continue;
    const name = text(field(raw, ["SiteName", "siteName"])) ?? "Monitor";
    const siteKey = `${name}@${latitude.toFixed(3)},${longitude.toFixed(3)}`;
    const existing = bySite.get(siteKey);
    if (existing && existing.aqi >= aqi) continue;
    bySite.set(siteKey, {
      name,
      state: text(field(raw, ["StateCode", "stateCode"])) ?? "",
      country: text(field(raw, ["CountryCode", "countryCode"])) ?? "",
      latitude,
      longitude,
      aqi: Math.round(aqi),
      parameter: parameterLabel(text(field(raw, ["Parameter", "parameter"])) ?? ""),
      observedAt: text(field(raw, ["UTC", "utc", "ObservedUTC", "observedUtc"])) ?? "",
    });
  }
  return [...bySite.values()].sort((a, b) => b.aqi - a.aqi).slice(0, AIR_STATIONS_MAX);
}

function field(raw: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    const value = raw[name];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}

function finite(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function parameterLabel(raw: string): string {
  const compact = raw.toUpperCase().replace(/\s+/g, "");
  if (compact === "PM25" || compact === "PM2.5") return "PM2.5";
  if (compact === "O3" || compact === "OZONE") return "Ozone";
  if (compact === "PM10") return "PM10";
  if (compact === "CO") return "CO";
  if (compact === "NO2") return "NO2";
  if (compact === "SO2") return "SO2";
  return raw === "" ? "AQI" : raw;
}
