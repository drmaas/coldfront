/**
 * Same-origin API plans for the Worker and for tests.
 * The MapTiler and AirNow keys stay on the server. Callers must not echo upstream URLs.
 */

import { AIR_MAP_MAX_SPAN_DEG } from "../airContours";
import { AIR_QUALITY_BASE, maptilerStyle, roundAirCoordinates } from "../domain";
import {
  mapTileClientKey,
  mapTileSameSiteAllowed,
  type MapTileRateLimit,
} from "./mapTileGuard";

export const USER_AGENT = "Coldfront/0.1 (https://github.com/drmaas/coldfront)";
export { AIR_MAP_MAX_SPAN_DEG };

const MAP_TILE_PATH = /^\/api\/map\/(\d+)\/(\d+)\/(\d+)\.png$/;
const AIR_SAME_SITE_PATHS = new Set(["/api/air-map", "/api/air-now"]);

export interface ProxyContext {
  /** When set, applied to /api/map after the same-site check. */
  mapTileRateLimit?: MapTileRateLimit;
}

/** Open-Meteo geocode upstream timeout passed to `AbortSignal.timeout`. */
export const GEOCODE_UPSTREAM_TIMEOUT_MS = 11_000;

const OPEN_METEO =
  "https://api.open-meteo.com/v1/forecast?current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,is_day&hourly=temperature_2m,weather_code,precipitation_probability,cloud_cover,wind_speed_10m,wind_direction_10m,precipitation,visibility,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,relative_humidity_2m_mean,sunrise,sunset&temperature_unit=celsius&wind_speed_unit=kmh&timezone=auto&forecast_days=10";

const AIR_CURRENT =
  "us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_ozone,us_aqi_nitrogen_dioxide,us_aqi_carbon_monoxide,us_aqi_sulphur_dioxide,pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide,sulphur_dioxide";

const AIR_HOURLY =
  "us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_ozone,us_aqi_nitrogen_dioxide,us_aqi_carbon_monoxide,us_aqi_sulphur_dioxide";

export interface Upstream {
  url: string;
  headers: Record<string, string>;
  cacheControl: string;
}

export type UpstreamKind = "json" | "png" | "kml";

export type ApiPlan =
  | { type: "ignore" }
  | { type: "response"; status: number; body: string; contentType: string }
  | { type: "upstream"; upstream: Upstream; kind: UpstreamKind };

export function planApi(
  url: URL,
  maptilerKey: string | undefined,
  airnowKey?: string | undefined,
): ApiPlan {
  const path = url.pathname;
  if (!path.startsWith("/api/")) return { type: "ignore" };
  if (path === "/api/config") {
    return json(200, { basemap: maptilerKey ? "maptiler" : "none" });
  }
  const zip = /^\/api\/zip\/(\d{5})$/.exec(path);
  if (zip) {
    return upstream(`https://api.zippopotam.us/us/${zip[1]}`, "public, max-age=86400", "json");
  }
  if (path === "/api/zip" || path.startsWith("/api/zip/")) {
    return text(400, "enter a 5-digit US ZIP code");
  }
  if (path === "/api/geocode/search") {
    const name = url.searchParams.get("name")?.trim() ?? "";
    if (!name || name.length > 64) return text(400, "enter a city name to search");
    const target = new URL("https://geocoding-api.open-meteo.com/v1/search");
    target.searchParams.set("name", name);
    target.searchParams.set("countryCode", "US");
    target.searchParams.set("count", "8");
    target.searchParams.set("language", "en");
    target.searchParams.set("format", "json");
    return upstream(target.toString(), "public, max-age=86400", "json");
  }
  if (path === "/api/forecast") {
    const latitude = numberParam(url, "latitude", -90, 90);
    const longitude = numberParam(url, "longitude", -180, 180);
    if (latitude === null || longitude === null) return text(400, "latitude and longitude are required");
    const target = new URL(OPEN_METEO);
    target.searchParams.set("latitude", String(latitude));
    target.searchParams.set("longitude", String(longitude));
    return upstream(target.toString(), "public, max-age=300", "json");
  }
  if (path === "/api/alerts") {
    const latitude = numberParam(url, "latitude", -90, 90);
    const longitude = numberParam(url, "longitude", -180, 180);
    if (latitude === null || longitude === null) return text(400, "latitude and longitude are required");
    return upstream(
      `https://api.weather.gov/alerts/active?point=${latitude},${longitude}`,
      "public, max-age=60",
      "json",
    );
  }
  if (path === "/api/air-quality") {
    const latitude = numberParam(url, "latitude", -90, 90);
    const longitude = numberParam(url, "longitude", -180, 180);
    if (latitude === null || longitude === null) return text(400, "latitude and longitude are required");
    const rounded = roundAirCoordinates(latitude, longitude);
    const target = new URL(AIR_QUALITY_BASE);
    target.searchParams.set("latitude", String(rounded.latitude));
    target.searchParams.set("longitude", String(rounded.longitude));
    target.searchParams.set("current", AIR_CURRENT);
    target.searchParams.set("hourly", AIR_HOURLY);
    target.searchParams.set("timezone", "auto");
    target.searchParams.set("forecast_days", "5");
    return upstream(target.toString(), "public, max-age=1800", "json");
  }
  if (path === "/api/air-map") {
    const bounds = airMapBounds(url);
    if (!bounds) return text(400, "west, south, east, and north are required");
    if (!airnowKey) return text(404, "air quality map unavailable");
    const target = new URL("https://www.airnowapi.org/KML/Combined/");
    target.searchParams.set(
      "BBOX",
      `${bounds.west},${bounds.south},${bounds.east},${bounds.north}`,
    );
    // AirNow requires the UTC hour (`yyyy-mm-ddTHH`). Prefer the previous
    // complete hour so a request near :00 is less likely to miss data.
    target.searchParams.set("DATE", airNowContourDate(new Date()));
    target.searchParams.set("SRS", "EPSG:4326");
    target.searchParams.set("API_KEY", airnowKey);
    return upstream(target.toString(), "public, max-age=1800", "kml");
  }
  if (path === "/api/air-now") {
    const latitude = numberParam(url, "latitude", -90, 90);
    const longitude = numberParam(url, "longitude", -180, 180);
    if (latitude === null || longitude === null) return text(400, "latitude and longitude are required");
    if (!airnowKey) return text(404, "air quality observations unavailable");
    const target = new URL("https://www.airnowapi.org/aq/observation/current/ziplatlong/");
    target.searchParams.set("format", "application/json");
    target.searchParams.set("latitude", String(latitude));
    target.searchParams.set("longitude", String(longitude));
    target.searchParams.set("API_KEY", airnowKey);
    return upstream(target.toString(), "public, max-age=1800", "json");
  }
  const tile = /^\/api\/map\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(path);
  if (tile) {
    const zoom = Number(tile[1]);
    const x = Number(tile[2]);
    const y = Number(tile[3]);
    const limit = 2 ** zoom;
    if (zoom > 18 || x >= limit || y >= limit) return text(400, "tile is out of range");
    if (!maptilerKey) return text(404, "basemap unavailable");
    const dark = url.searchParams.get("dark") === "1";
    // Explicit 256/: bare MapTiler XYZ returns 512×512 with different coverage.
    const target = new URL(
      `https://api.maptiler.com/maps/${maptilerStyle(dark)}/256/${zoom}/${x}/${y}.png`,
    );
    target.searchParams.set("key", maptilerKey);
    return upstream(target.toString(), "public, max-age=86400", "png");
  }
  return text(404, "not found");
}

export async function proxyApi(
  request: Request,
  maptilerKey: string | undefined,
  context?: ProxyContext,
  airnowKey?: string | undefined,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  const requestUrl = new URL(request.url);
  if (MAP_TILE_PATH.test(requestUrl.pathname)) {
    if (!mapTileSameSiteAllowed(request, requestUrl)) {
      return denySameSite(403, "forbidden");
    }
    if (context?.mapTileRateLimit) {
      const { allowed } = await context.mapTileRateLimit(mapTileClientKey(request));
      if (!allowed) return denySameSite(429, "rate limit exceeded");
    }
  }
  if (AIR_SAME_SITE_PATHS.has(requestUrl.pathname)) {
    if (!mapTileSameSiteAllowed(request, requestUrl)) {
      return denySameSite(403, "forbidden");
    }
    // Same per-IP bucket as map tiles so a spoofed Referer cannot burn AirNow quota freely.
    if (context?.mapTileRateLimit) {
      const { allowed } = await context.mapTileRateLimit(mapTileClientKey(request));
      if (!allowed) return denySameSite(429, "rate limit exceeded");
    }
  }
  const plan = planApi(requestUrl, maptilerKey, airnowKey);
  if (plan.type === "ignore" || plan.type === "response") {
    if (plan.type === "ignore") return new Response("not found", { status: 404 });
    return new Response(plan.body, {
      status: plan.status,
      headers: { "content-type": plan.contentType, "cache-control": "no-store" },
    });
  }
  const isGeocode = plan.upstream.url.includes("geocoding-api.open-meteo.com");
  // KML Combined often 302s to the docs login page when the key is rejected.
  // Do not follow that redirect or we cache HTML as a successful contour map.
  const redirect = plan.kind === "kml" ? ("manual" as const) : undefined;
  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(plan.upstream.url, {
      headers: plan.upstream.headers,
      redirect,
      signal: isGeocode ? AbortSignal.timeout(GEOCODE_UPSTREAM_TIMEOUT_MS) : undefined,
    });
  } catch (error: unknown) {
    if (isGeocode && error instanceof Error && error.name === "TimeoutError") {
      return new Response("upstream timed out", { status: 504, headers: { "cache-control": "no-store" } });
    }
    return new Response("upstream failed", { status: 502, headers: { "cache-control": "no-store" } });
  }
  if (plan.kind === "kml" && !upstreamResponse.ok) {
    return new Response("air quality map unavailable", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const contentType = upstreamResponse.headers.get("content-type") ?? defaultContentType(plan.kind);
  if (plan.kind === "kml" && /html/i.test(contentType)) {
    return new Response("air quality map unavailable", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const headers = new Headers();
  headers.set("content-type", contentType);
  headers.set("cache-control", plan.upstream.cacheControl);
  return new Response(upstreamResponse.body, { status: upstreamResponse.status, headers });
}

/** UTC hour stamp AirNow Combined KML expects (`yyyy-mm-ddTHH`). */
export function airNowContourDate(now: Date): string {
  const previous = new Date(now.getTime() - 60 * 60 * 1000);
  const y = previous.getUTCFullYear();
  const month = String(previous.getUTCMonth() + 1).padStart(2, "0");
  const day = String(previous.getUTCDate()).padStart(2, "0");
  const hour = String(previous.getUTCHours()).padStart(2, "0");
  return `${y}-${month}-${day}T${hour}`;
}

function upstream(url: string, cacheControl: string, kind: UpstreamKind): ApiPlan {
  return {
    type: "upstream",
    kind,
    upstream: {
      url,
      cacheControl,
      headers: { "user-agent": USER_AGENT, accept: acceptFor(kind) },
    },
  };
}

function json(status: number, body: unknown): ApiPlan {
  return { type: "response", status, body: JSON.stringify(body), contentType: "application/json" };
}

function text(status: number, body: string): ApiPlan {
  return { type: "response", status, body, contentType: "text/plain; charset=utf-8" };
}

function numberParam(url: URL, name: string, min: number, max: number): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

function airMapBounds(
  url: URL,
): { west: number; south: number; east: number; north: number } | null {
  const west = numberParam(url, "west", -180, 180);
  const south = numberParam(url, "south", -90, 90);
  const east = numberParam(url, "east", -180, 180);
  const north = numberParam(url, "north", -90, 90);
  if (west === null || south === null || east === null || north === null) return null;
  if (!(west < east) || !(south < north)) return null;
  if (east - west > AIR_MAP_MAX_SPAN_DEG || north - south > AIR_MAP_MAX_SPAN_DEG) return null;
  return { west, south, east, north };
}

function acceptFor(kind: UpstreamKind): string {
  if (kind === "png") return "image/png";
  if (kind === "kml") return "application/vnd.google-earth.kml+xml,application/xml,text/xml";
  return "application/json";
}

function defaultContentType(kind: UpstreamKind): string {
  if (kind === "png") return "image/png";
  if (kind === "kml") return "application/vnd.google-earth.kml+xml";
  return "application/json";
}

function denySameSite(status: 403 | 429, body: string): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
