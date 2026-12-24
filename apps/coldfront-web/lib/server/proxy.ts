/**
 * Same-origin API plans for the Worker and for tests.
 * The MapTiler and AirNow keys stay on the server. Callers must not echo upstream URLs.
 */

import {
  AIR_STATIONS_LOOKBACK_HOURS,
  AIR_STATIONS_PARAMETERS,
  airStationsCacheKey,
  parseAirStations,
  parseStationsBbox,
  stationsBboxParam,
  type AirStation,
  type StationsBbox,
} from "../airStations";
import {
  airArchiveKey,
  listAirArchiveHours,
  parseAirArchiveHour,
  type AirArchiveBucket,
} from "../airArchive";
import {
  AIR_FRAME_STRIDE,
  buildAirFrame,
  encodeAirFrame,
  isAirFrameKind,
  isAirPollutant,
  type AirFrameKind,
  type AirPollutant,
} from "../airFrame";
import {
  AIR_FRAME_UPSTREAM,
  airFrameUpstreamUrl,
  defaultAirFrameDate,
  parseUtcDate,
  utcDate,
} from "../airFrameSource";
import { AIR_QUALITY_BASE, maptilerStyle, roundAirCoordinates } from "../domain";
import { GRIB2_MAX_MESSAGE_BYTES } from "../grib2";
import {
  mapTileClientKey,
  mapTileSameSiteAllowed,
  type MapTileRateLimit,
} from "./mapTileGuard";

export const USER_AGENT = "Coldfront/0.1 (https://github.com/drmaas/coldfront)";

/**
 * AirNow observations and the AQI grid update about once per hour.
 * Cache for one hour (Worker Cache API). Browser max-age shrinks to the next
 * UTC hour so a long-lived tab does not keep yesterday's observation.
 * @see https://docs.airnowapi.org/faq
 */
export const AIRNOW_CACHE_MAX_AGE_SEC = 3600;
export const AIRNOW_CACHE_CONTROL = `public, max-age=${AIRNOW_CACHE_MAX_AGE_SEC}`;

/** Browser Cache-Control max-age: remaining seconds in the current UTC hour. */
export function airNowBrowserMaxAgeSec(now: Date = new Date()): number {
  const msIntoHour =
    (now.getUTCMinutes() * 60 + now.getUTCSeconds()) * 1000 + now.getUTCMilliseconds();
  const remaining = Math.ceil((3_600_000 - msIntoHour) / 1000);
  return Math.max(60, Math.min(AIRNOW_CACHE_MAX_AGE_SEC, remaining));
}

export function airNowBrowserCacheControl(now: Date = new Date()): string {
  return `public, max-age=${airNowBrowserMaxAgeSec(now)}`;
}

/** Upstream grids live in `airFrameSource`; re-exported for existing callers. */
export { AIR_FRAME_UPSTREAM, AIR_FRAME_UPSTREAMS } from "../airFrameSource";

/** `current` when the parameter is absent; null when it names no known grid. */
export function airFrameKind(url: URL): AirFrameKind | null {
  const raw = url.searchParams.get("kind");
  if (raw === null || raw.trim() === "") return "current";
  const value = raw.trim();
  return isAirFrameKind(value) ? value : null;
}

/** `?date=YYYY-MM-DD` for the kind; the kind's default when the parameter is absent. */
export function airFrameValidDate(
  url: URL,
  kind: AirFrameKind,
  now: Date = new Date(),
): string | null {
  const raw = url.searchParams.get("date");
  if (raw === null || raw.trim() === "") return defaultAirFrameDate(kind, now);
  return parseUtcDate(raw);
}

/** Forecasts refresh hourly; a finished day's max grid never changes. */
export function airFrameSourceCacheControl(
  kind: AirFrameKind,
  validDate: string,
  now: Date = new Date(),
): string {
  if (kind === "daily-max" && validDate < utcDate(now)) return AIR_FRAME_ARCHIVE_CACHE_CONTROL;
  return airNowBrowserCacheControl(now);
}

/** `combined` when the parameter is absent; null when it names no known grid. */
export function airFramePollutant(url: URL): AirPollutant | null {
  const raw = url.searchParams.get("pollutant");
  if (raw === null || raw.trim() === "") return "combined";
  const value = raw.trim();
  return isAirPollutant(value) ? value : null;
}

/**
 * `?hour=YYYYMMDDHH` names an archived hour; null means the live frame and
 * `invalid` means the parameter is present but is not a real UTC hour.
 */
export function airFrameArchiveHour(url: URL): number | null | "invalid" {
  const raw = url.searchParams.get("hour");
  if (raw === null) return null;
  return parseAirArchiveHour(raw) ?? "invalid";
}
/** Cap before decode. The live file is about 3.1 MB. */
export const AIR_FRAME_MAX_BYTES = GRIB2_MAX_MESSAGE_BYTES;
/**
 * AirNow posts "current" about twenty minutes after the hour closes, so the file
 * at 15:29Z holds 14:00Z data. Slots are chosen with that lag, never with the
 * wall clock directly.
 */
export const AIR_FRAME_PUBLISH_LAG_MS = 3_600_000;
const AIR_FRAME_SLOT_MS = 3_600_000;
/** Least time between background refreshes of one frame slot. */
export const AIR_FRAME_REFRESH_MIN_MS = 5 * 60_000;
/** Internal cache header: the frame's own data hour. Never sent to clients. */
const AIR_FRAME_HOUR_HEADER = "x-coldfront-air-hour";
/** An archived hour never changes, so it can cache for a year. */
export const AIR_FRAME_ARCHIVE_CACHE_CONTROL = "public, max-age=31536000, immutable";
/** The retained hour list grows hourly; a minute of caching is enough. */
export const AIR_ARCHIVE_HOURS_CACHE_CONTROL = "public, max-age=60";

/** Atmospore point pollen forecast. A place and a UTC day map to one slot. */
export const POLLEN_UPSTREAM = "https://pollenapi.com/v1/pollen";
/** Three per-type totals plus the individual species (groups expand, totals do not). */
export const POLLEN_SPECIES = "tree_tot,grass_tot,weed_tot,tree,grass,weed";
/** `forecast_days` counts days after `dt`, so 4 gives today plus four days. */
export const POLLEN_FORECAST_DAYS = 4;
/** Terms allow cached responses for at most 24 hours. */
export const POLLEN_CACHE_MAX_AGE_SEC = 86_400;

/** Browser max-age: remaining seconds in the current UTC day, min 60. */
export function pollenBrowserMaxAgeSec(now: Date = new Date()): number {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const remaining = Math.ceil((midnight - now.getTime()) / 1000);
  return Math.max(60, Math.min(POLLEN_CACHE_MAX_AGE_SEC, remaining));
}

export function pollenBrowserCacheControl(now: Date = new Date()): string {
  return `public, max-age=${pollenBrowserMaxAgeSec(now)}`;
}

/** UTC day stamp for `dt` and for the cache key. */
export function pollenUtcDay(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
}

const MAP_TILE_PATH = /^\/api\/map\/(\d+)\/(\d+)\/(\d+)\.png$/;
const AIR_SAME_SITE_PATHS = new Set([
  "/api/air-frame",
  "/api/air-frame/hours",
  "/api/air-now",
  "/api/air-stations",
  "/api/pollen",
]);
/** Worker Cache API routes: AirNow observations plus Open-Meteo air quality. */
const EDGE_CACHE_PATHS = new Set(["/api/air-now", "/api/air-quality"]);

/** Minimal Cache API surface used for AirNow edge caching. */
export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface ProxyContext {
  /** When set, applied to /api/map after the same-site check. */
  mapTileRateLimit?: MapTileRateLimit;
  /** AirNow response cache. Defaults to `caches.default` when present. */
  edgeCache?: EdgeCache;
  /** Cloudflare `ctx.waitUntil`, used to refresh a frame behind a served copy. */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** `AIR_FRAMES` bucket holding archived hours. Absent means no history. */
  airFrames?: AirArchiveBucket;
}

/** Open-Meteo geocode upstream timeout passed to `AbortSignal.timeout`. */
export const GEOCODE_UPSTREAM_TIMEOUT_MS = 11_000;

/**
 * JSON and tile proxy upstream timeout. Stops a stalled Zippopotam or NWS read
 * from holding a Worker isolate until the platform subrequest limit.
 */
export const UPSTREAM_TIMEOUT_MS = 15_000;

/** AirNow station observations are a small JSON payload; fail before GRIB2 work. */
export const AIR_STATIONS_UPSTREAM_TIMEOUT_MS = 15_000;

/**
 * GRIB2 grids are about 3 MB. Allow time to stream the full body (capped at 6 MB)
 * but abort before the Worker subrequest ceiling on a hung AirNow response.
 */
export const AIR_FRAME_UPSTREAM_TIMEOUT_MS = 30_000;

function upstreamTimedOut(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function upstreamTimeoutResponse(): Response {
  return new Response("upstream timed out", {
    status: 504,
    headers: { "cache-control": "no-store" },
  });
}

function upstreamAbortSignal(timeoutMs: number, caller?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return caller ? AbortSignal.any([timeout, caller]) : timeout;
}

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

export type UpstreamKind = "json" | "png" | "grib2" | "stations" | "pollen";

export type ApiPlan =
  | { type: "ignore" }
  | { type: "response"; status: number; body: string; contentType: string }
  | { type: "upstream"; upstream: Upstream; kind: UpstreamKind }
  | { type: "air-frame-hours" };

export function planApi(
  url: URL,
  maptilerKey: string | undefined,
  airnowKey?: string | undefined,
  atmosporeKey?: string | undefined,
  now: Date = new Date(),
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
  if (path === "/api/air-frame/hours") {
    const pollutant = airFramePollutant(url);
    if (!pollutant) return text(400, "unknown air pollutant");
    return { type: "air-frame-hours" };
  }
  if (path === "/api/air-frame") {
    // The GRIB2 grids are public files: no API key, so the heatmap works without one.
    const kind = airFrameKind(url);
    if (!kind) return text(400, "unknown air frame kind");
    const pollutant = airFramePollutant(url);
    if (!pollutant) return text(400, "unknown air pollutant");
    if (kind !== "current" && pollutant !== "combined") {
      return text(400, "pollutant forecasts are not published");
    }
    // An archived hour is validated before any bucket or upstream call.
    if (airFrameArchiveHour(url) === "invalid") return text(400, "hour must be YYYYMMDDHH");
    const validDate = airFrameValidDate(url, kind, now);
    if (!validDate) return text(400, "date must be YYYY-MM-DD");
    return upstream(
      airFrameUpstreamUrl(kind, validDate, pollutant),
      airFrameSourceCacheControl(kind, validDate, now),
      "grib2",
    );
  }
  if (path === "/api/air-stations") {
    // Monitor observations: key required, and each request spends AirNow quota.
    const bbox = parseStationsBbox(url.searchParams.get("bbox"));
    if (!bbox) return text(400, "bbox=west,south,east,north is required");
    if (!airnowKey) return text(404, "air quality observations unavailable");
    return upstream(airStationsUpstreamUrl(bbox, airnowKey), airNowBrowserCacheControl(), "stations");
  }
  if (path === "/api/air-now") {
    const latitude = numberParam(url, "latitude", -90, 90);
    const longitude = numberParam(url, "longitude", -180, 180);
    if (latitude === null || longitude === null) return text(400, "latitude and longitude are required");
    if (!airnowKey) return text(404, "air quality observations unavailable");
    const rounded = roundAirCoordinates(latitude, longitude);
    const target = new URL("https://www.airnowapi.org/aq/observation/current/ziplatlong/");
    target.searchParams.set("format", "application/json");
    target.searchParams.set("latitude", String(rounded.latitude));
    target.searchParams.set("longitude", String(rounded.longitude));
    target.searchParams.set("API_KEY", airnowKey);
    return upstream(target.toString(), airNowBrowserCacheControl(), "json");
  }
  if (path === "/api/pollen") {
    // Point forecast: a model reading per place, key required, one call per day.
    const latitude = numberParam(url, "latitude", -90, 90);
    const longitude = numberParam(url, "longitude", -180, 180);
    if (latitude === null || longitude === null) return text(400, "latitude and longitude are required");
    if (!atmosporeKey) return text(404, "pollen forecast unavailable");
    const rounded = roundAirCoordinates(latitude, longitude);
    const target = new URL(POLLEN_UPSTREAM);
    target.searchParams.set("lon", String(rounded.longitude));
    target.searchParams.set("lat", String(rounded.latitude));
    target.searchParams.set("dt", pollenUtcDay(now));
    target.searchParams.set("forecast_days", String(POLLEN_FORECAST_DAYS));
    target.searchParams.set("species", POLLEN_SPECIES);
    return upstream(target.toString(), pollenBrowserCacheControl(), "pollen");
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
  atmosporeKey?: string | undefined,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  const requestUrl = new URL(request.url);
  if (MAP_TILE_PATH.test(requestUrl.pathname) || AIR_SAME_SITE_PATHS.has(requestUrl.pathname)) {
    if (!mapTileSameSiteAllowed(request, requestUrl)) {
      return denySameSite(403, "forbidden");
    }
    // One per-IP bucket so a spoofed Referer cannot burn AirNow or MapTiler quota freely.
    if (context?.mapTileRateLimit) {
      const { allowed } = await context.mapTileRateLimit(mapTileClientKey(request));
      if (!allowed) return denySameSite(429, "rate limit exceeded");
    }
  }
  const plan = planApi(requestUrl, maptilerKey, airnowKey, atmosporeKey);
  if (plan.type === "ignore") return new Response("not found", { status: 404 });
  if (plan.type === "air-frame-hours") {
    return serveAirFrameHours(requestUrl, context);
  }
  if (plan.type === "response") {
    return new Response(plan.body, {
      status: plan.status,
      headers: { "content-type": plan.contentType, "cache-control": "no-store" },
    });
  }
  if (plan.kind === "grib2") {
    return serveAirFrame(requestUrl, plan.upstream.url, context, new Date(), airFramePollutant(requestUrl) ?? "combined");
  }
  if (plan.kind === "stations") {
    return serveAirStations(requestUrl, plan.upstream.url, context);
  }
  if (plan.kind === "pollen") {
    return servePollen(requestUrl, plan.upstream.url, context, atmosporeKey);
  }

  const airNowPath = requestUrl.pathname === "/api/air-now";
  const edgeCachePath = EDGE_CACHE_PATHS.has(requestUrl.pathname);
  const edgeCache = edgeCachePath ? resolveEdgeCache(context) : null;
  const cacheKey = edgeCachePath ? airNowCacheKey(requestUrl) : null;
  if (edgeCache && cacheKey) {
    const hit = await edgeCache.match(cacheKey);
    if (hit) {
      // AirNow edge TTL is a full hour; refresh browser max-age to the rest of this UTC hour.
      if (airNowPath) {
        const headers = new Headers(hit.headers);
        headers.set("cache-control", airNowBrowserCacheControl());
        return new Response(hit.body, { status: hit.status, headers });
      }
      return hit;
    }
  }

  const isGeocode = plan.upstream.url.includes("geocoding-api.open-meteo.com");
  const timeoutMs = isGeocode ? GEOCODE_UPSTREAM_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS;
  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(plan.upstream.url, {
      headers: plan.upstream.headers,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
  } catch (error: unknown) {
    if (upstreamTimedOut(error)) return upstreamTimeoutResponse();
    return new Response("upstream failed", { status: 502, headers: { "cache-control": "no-store" } });
  }

  if (airNowPath && !upstreamResponse.ok) {
    const status = upstreamResponse.status === 429 ? 429 : upstreamResponse.status === 404 ? 404 : 502;
    const body =
      status === 429
        ? "air quality observations rate limited"
        : "air quality observations unavailable";
    return new Response(body, {
      status,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const headers = new Headers();
  headers.set(
    "content-type",
    upstreamResponse.headers.get("content-type") ?? defaultContentType(plan.kind),
  );
  headers.set("cache-control", plan.upstream.cacheControl);
  // Buffer edge-cached bodies so Cache API put does not consume the stream twice.
  if (edgeCache && cacheKey && upstreamResponse.ok) {
    const body = await upstreamResponse.arrayBuffer();
    const client = new Response(body, { status: upstreamResponse.status, headers });
    // AirNow: store a full-hour edge TTL; clients still get remaining-hour max-age.
    let edgeHeaders = headers;
    if (airNowPath) {
      edgeHeaders = new Headers(headers);
      edgeHeaders.set("cache-control", AIRNOW_CACHE_CONTROL);
    }
    await edgeCache.put(
      cacheKey,
      new Response(body, { status: upstreamResponse.status, headers: edgeHeaders }),
    );
    return client;
  }
  return new Response(upstreamResponse.body, { status: upstreamResponse.status, headers });
}

/**
 * Serve trimmed monitor observations for one viewport.
 * One upstream read and one Worker Cache API slot per box and UTC hour: the
 * observation quota is about 500 requests/hour/key, so it must never run per
 * frame or per animation step. A missing key never reaches AirNow.
 */
export async function serveAirStations(
  requestUrl: URL,
  upstreamUrl: string,
  context?: ProxyContext,
): Promise<Response> {
  const bbox = parseStationsBbox(requestUrl.searchParams.get("bbox"));
  if (!bbox) {
    return new Response("bbox=west,south,east,north is required", {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const edgeCache = resolveEdgeCache(context);
  const hourSec = Math.floor(Date.now() / 3_600_000);
  const cacheKey = airStationsCacheKey(requestUrl, bbox, hourSec);
  if (edgeCache) {
    const hit = await edgeCache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set("cache-control", airNowBrowserCacheControl());
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  let stations: AirStation[];
  try {
    const response = await fetch(upstreamUrl, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(AIR_STATIONS_UPSTREAM_TIMEOUT_MS),
    });
    if (!response.ok) return airStationsUnavailable(response.status === 429 ? 429 : 502);
    stations = parseAirStations(await response.json());
  } catch (error: unknown) {
    if (upstreamTimedOut(error)) return upstreamTimeoutResponse();
    return airStationsUnavailable(502);
  }

  const body = JSON.stringify({ stations });
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": AIRNOW_CACHE_CONTROL,
    vary: "Origin",
  };
  const stored = new Response(body, { headers });
  if (edgeCache) await edgeCache.put(cacheKey, stored.clone());
  return new Response(body, {
    status: 200,
    headers: { ...headers, "cache-control": airNowBrowserCacheControl() },
  });
}

/**
 * Serve one point pollen forecast.
 * One upstream call and one Worker Cache API slot per rounded coordinate and
 * UTC day. The free plan allows 100 calls a day; a place must never cost more
 * than that. A missing key never reaches Atmospore, and the key never reaches a
 * client or a log (it is only a fetch header).
 */
export async function servePollen(
  requestUrl: URL,
  upstreamUrl: string,
  context?: ProxyContext,
  atmosporeKey?: string,
  now: Date = new Date(),
): Promise<Response> {
  if (!atmosporeKey) return pollenUnavailable(404);
  const edgeCache = resolveEdgeCache(context);
  const day = pollenUtcDay(now);
  const cacheKey = pollenCacheKey(requestUrl, day);
  if (edgeCache) {
    const hit = await edgeCache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set("cache-control", pollenBrowserCacheControl(now));
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  let body: string;
  try {
    const response = await fetch(upstreamUrl, {
      headers: { "user-agent": USER_AGENT, accept: "application/json", "x-api-key": atmosporeKey },
      redirect: "follow",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!response.ok) return pollenUnavailable(response.status === 429 ? 429 : 502);
    body = await response.text();
    const parsed = JSON.parse(body) as { data?: unknown };
    if (!Array.isArray(parsed.data) || parsed.data.length === 0) return pollenUnavailable(502);
  } catch (error: unknown) {
    if (upstreamTimedOut(error)) return upstreamTimeoutResponse();
    return pollenUnavailable(502);
  }

  const headers = { "content-type": "application/json; charset=utf-8", vary: "Origin" };
  if (edgeCache) {
    await edgeCache.put(
      cacheKey,
      new Response(body, {
        status: 200,
        headers: { ...headers, "cache-control": `public, max-age=${POLLEN_CACHE_MAX_AGE_SEC}` },
      }),
    );
  }
  return new Response(body, {
    status: 200,
    headers: { ...headers, "cache-control": pollenBrowserCacheControl(now) },
  });
}

/**
 * Cache API key for one place and UTC day. Coordinates are rounded like the air
 * routes, and the day is explicit so a midnight rollover cannot serve yesterday.
 */
export function pollenCacheKey(requestUrl: URL, day: string): Request {
  const key = new URL(requestUrl.href);
  key.pathname = "/api/pollen";
  key.search = "";
  const latitude = numberParam(requestUrl, "latitude", -90, 90);
  const longitude = numberParam(requestUrl, "longitude", -180, 180);
  if (latitude !== null && longitude !== null) {
    const rounded = roundAirCoordinates(latitude, longitude);
    key.searchParams.set("latitude", String(rounded.latitude));
    key.searchParams.set("longitude", String(rounded.longitude));
  }
  key.searchParams.set("day", day);
  return new Request(key.toString(), { method: "GET" });
}

function pollenUnavailable(status: 404 | 429 | 502): Response {
  return new Response(
    status === 429 ? "pollen forecast rate limited" : "pollen forecast unavailable",
    {
      status,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    },
  );
}

function airStationsUnavailable(status: 429 | 502): Response {
  return new Response(status === 429 ? "air quality observations rate limited" : "air quality observations unavailable", {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Hour (epoch seconds) AirNow should have published by `now`.
 * The file lags the wall clock by roughly one hour (measured: 14Z data at 15:29Z).
 */
export function expectedAirFrameHour(now: Date = new Date()): number {
  const ms =
    Math.floor((now.getTime() - AIR_FRAME_PUBLISH_LAG_MS) / AIR_FRAME_SLOT_MS) * AIR_FRAME_SLOT_MS;
  return Math.floor(ms / 1000);
}

/**
 * Cache API key for one frame slot. The slot is the data hour, never the wall clock,
 * and each pollutant keeps its own slot so switching layers cannot cross frames.
 */
export function airFrameCacheKey(
  requestUrl: URL | string,
  hourSec: number,
  pollutant: AirPollutant = "combined",
  kind: AirFrameKind = "current",
  validDate?: string,
): Request {
  const key = new URL(String(requestUrl));
  key.pathname = "/api/air-frame";
  key.search = "";
  key.searchParams.set("pollutant", pollutant);
  key.searchParams.set("kind", kind);
  if (validDate) key.searchParams.set("date", validDate);
  key.searchParams.set("hour", String(hourSec));
  return new Request(key.toString(), { method: "GET" });
}

/**
 * Serve the current AQI frame.
 *
 * The slot is the hour AirNow should have published. A hit for the current slot
 * is fresh. A hit one hour back is served at once while a background task
 * refreshes the slot, so no request waits on the 3 MB upstream after the first.
 */
export async function serveAirFrame(
  requestUrl: URL,
  upstreamUrl: string = AIR_FRAME_UPSTREAM,
  context?: ProxyContext,
  now: Date = new Date(),
  pollutant: AirPollutant = "combined",
): Promise<Response> {
  const archiveHour = airFrameArchiveHour(requestUrl);
  if (archiveHour === "invalid") return airFrameHourInvalid();
  if (archiveHour !== null) return serveArchivedAirFrame(archiveHour, pollutant, context);

  // A forecast or max grid keeps its own slot per kind and valid date, so two
  // dates can never share a frame.
  const kind = airFrameKind(requestUrl) ?? "current";
  const validDate = airFrameValidDate(requestUrl, kind, now) ?? defaultAirFrameDate(kind, now);
  const cacheControl = airFrameSourceCacheControl(kind, validDate, now);
  const edgeCache = resolveEdgeCache(context);
  const slot = expectedAirFrameHour(now);
  if (edgeCache) {
    // AirNow stamps the file a little before or after the slot we predict, so
    // accept the neighbouring hours; only the older one is served as stale.
    const step = AIR_FRAME_SLOT_MS / 1000;
    for (const hour of [slot, slot + step, slot - step]) {
      const hit = await edgeCache.match(
        airFrameCacheKey(requestUrl, hour, pollutant, kind, validDate),
      );
      if (!hit) continue;
      if (hour >= slot) return publicAirFrame(hit);
      requestAirFrameRefresh(
        requestUrl,
        upstreamUrl,
        context,
        slot,
        now,
        pollutant,
        kind,
        validDate,
      );
      return publicAirFrame(hit);
    }
  }
  // Read-through: the archived newest hour is small and shared by every PoP, so
  // a cold cache never has to pull the 3 MB grid again. Two keys at most. The
  // cron archives observed frames only, so a forecast or max request must skip
  // this: reading it would serve the current grid as if it were the forecast.
  const archive = kind === "current" ? resolveAirFrames(context) : null;
  if (archive) {
    const step = AIR_FRAME_SLOT_MS / 1000;
    for (const hour of [slot, slot - step]) {
      const archived = await readArchivedAirFrame(
        archive,
        pollutant,
        hour,
        airNowBrowserCacheControl(now),
      );
      if (archived) return archived;
    }
  }
  try {
    const built = await buildAirFrameFromUpstream(upstreamUrl, pollutant, kind);
    return await storeAirFrame(
      requestUrl,
      context,
      built,
      now,
      pollutant,
      kind,
      validDate,
      cacheControl,
    );
  } catch (error) {
    // A grid AirNow has not published yet is not an outage: the client keeps
    // the layer it has and says the grid is missing.
    if (error instanceof AirFrameUpstreamTimeoutError || upstreamTimedOut(error)) {
      return upstreamTimeoutResponse();
    }
    if (error instanceof AirFrameUpstreamError && error.status === 404) return airFrameNotPublished();
    return airFrameUnavailable();
  }
}

/**
 * Serve one archived hour. Frames are immutable once written, so a hit caches
 * for a year. A missing hour is a distinct 404 so the client can say the hour
 * is not archived instead of calling the map unavailable.
 */
export async function serveArchivedAirFrame(
  hourSec: number,
  pollutant: AirPollutant = "combined",
  context?: ProxyContext,
): Promise<Response> {
  const archive = resolveAirFrames(context);
  if (!archive) return airFrameNotArchived();
  const response = await readArchivedAirFrame(
    archive,
    pollutant,
    hourSec,
    AIR_FRAME_ARCHIVE_CACHE_CONTROL,
  );
  return response ?? airFrameNotArchived();
}

async function readArchivedAirFrame(
  archive: AirArchiveBucket,
  pollutant: AirPollutant,
  hourSec: number,
  cacheControl: string,
): Promise<Response | null> {
  let object: { arrayBuffer(): Promise<ArrayBuffer> } | null;
  try {
    object = await archive.get(airArchiveKey(pollutant, hourSec));
  } catch {
    // A bucket error must not turn into a map outage; fall back to the live grid.
    return null;
  }
  if (!object) return null;
  return new Response(await object.arrayBuffer(), {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-encoding": "gzip",
      "cache-control": cacheControl,
      vary: "Origin",
    },
  });
}

/** Retained hours for one layer, oldest first, for the client timeline. */
export async function serveAirFrameHours(
  requestUrl: URL,
  context?: ProxyContext,
): Promise<Response> {
  const pollutant = airFramePollutant(requestUrl);
  if (!pollutant) return airFrameUnknownPollutant();
  const archive = resolveAirFrames(context);
  const hours = archive ? await listAirArchiveHours(archive, pollutant) : [];
  return new Response(JSON.stringify({ hours }), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": AIR_ARCHIVE_HOURS_CACHE_CONTROL,
      vary: "Origin",
    },
  });
}

export interface BuiltAirFrame {
  compressed: ArrayBuffer;
  hourSec: number;
}

/** Fetch one AirNow grid and build its gzipped frame. Shared with the cron writer. */
export async function buildAirFrameFromUpstream(
  upstreamUrl: string,
  pollutant: AirPollutant = "combined",
  kind: AirFrameKind = "current",
  callerSignal?: AbortSignal,
): Promise<BuiltAirFrame> {
  const bytes = await fetchAirFrameBytes(upstreamUrl, callerSignal);
  const frame = buildAirFrame(bytes, AIR_FRAME_STRIDE, pollutant, kind);
  return { compressed: await gzipBytes(encodeAirFrame(frame)), hourSec: frame.hourSec };
}

/** Upstream status, so a 404 can become "not published" instead of an outage. */
export class AirFrameUpstreamError extends Error {
  constructor(readonly status: number) {
    super(`air frame upstream ${status}`);
    this.name = "AirFrameUpstreamError";
  }
}

export class AirFrameUpstreamTimeoutError extends Error {
  constructor() {
    super("air frame upstream timed out");
    this.name = "AirFrameUpstreamTimeoutError";
  }
}

async function fetchAirFrameBytes(url: string, callerSignal?: AbortSignal): Promise<Uint8Array> {
  const signal = upstreamAbortSignal(AIR_FRAME_UPSTREAM_TIMEOUT_MS, callerSignal);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/octet-stream" },
      redirect: "follow",
      signal,
    });
  } catch (error: unknown) {
    if (upstreamTimedOut(error)) throw new AirFrameUpstreamTimeoutError();
    throw error;
  }
  if (!response.ok) throw new AirFrameUpstreamError(response.status);
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > AIR_FRAME_MAX_BYTES) {
    throw new Error("air frame is too large");
  }
  let body: Uint8Array;
  try {
    body = new Uint8Array(await response.arrayBuffer());
  } catch (error: unknown) {
    if (upstreamTimedOut(error)) throw new AirFrameUpstreamTimeoutError();
    throw error;
  }
  if (body.byteLength < 16 || body.byteLength > AIR_FRAME_MAX_BYTES) {
    throw new Error("air frame is too large");
  }
  return body;
}

async function gzipBytes(bytes: Uint8Array): Promise<ArrayBuffer> {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function storeAirFrame(
  requestUrl: URL,
  context: ProxyContext | undefined,
  built: BuiltAirFrame,
  now: Date,
  pollutant: AirPollutant = "combined",
  kind: AirFrameKind = "current",
  validDate?: string,
  cacheControl: string = airNowBrowserCacheControl(now),
): Promise<Response> {
  const response = airFrameResponse(built, now, cacheControl);
  const edgeCache = resolveEdgeCache(context);
  if (edgeCache) {
    // The predicted slot and the frame's own hour, so a file stamped slightly
    // ahead or behind its predicted hour is still a hit next time.
    const slots = [...new Set([expectedAirFrameHour(now), built.hourSec])];
    let freshest: Response | undefined;
    let freshestHour = 0;
    for (const slot of slots) {
      const existing = await edgeCache.match(
        airFrameCacheKey(requestUrl, slot, pollutant, kind, validDate),
      );
      const hour = Number(existing?.headers.get(AIR_FRAME_HOUR_HEADER) ?? 0);
      if (existing && hour >= freshestHour) {
        freshest = existing;
        freshestHour = hour;
      }
    }
    // Never replace a newer frame with an older one.
    if (freshest && freshestHour >= built.hourSec) return publicAirFrame(freshest);
    for (const slot of slots) {
      await edgeCache.put(
        airFrameCacheKey(requestUrl, slot, pollutant, kind, validDate),
        response.clone(),
      );
    }
  }
  return publicAirFrame(response);
}

/** Refresh throttle is per isolate, per pollutant, and per slot. */
const frameRefreshAt = new Map<string, number>();

function requestAirFrameRefresh(
  requestUrl: URL,
  upstreamUrl: string,
  context: ProxyContext | undefined,
  slot: number,
  now: Date,
  pollutant: AirPollutant = "combined",
  kind: AirFrameKind = "current",
  validDate?: string,
): void {
  const throttleKey = `${pollutant}:${slot}`;
  const last = frameRefreshAt.get(throttleKey) ?? 0;
  if (now.getTime() - last < AIR_FRAME_REFRESH_MIN_MS) return;
  frameRefreshAt.set(throttleKey, now.getTime());
  const task = (async () => {
    const built = await buildAirFrameFromUpstream(upstreamUrl, pollutant, kind);
    await storeAirFrame(requestUrl, context, built, new Date(), pollutant, kind, validDate);
  })().catch((error: unknown) => {
    if (error instanceof AirFrameUpstreamTimeoutError || upstreamTimedOut(error)) {
      console.error(JSON.stringify({ message: "air frame refresh timed out" }));
    }
    // Keep serving the stale frame; the next request retries after the throttle.
  });
  if (context?.waitUntil) context.waitUntil(task);
}

function airFrameResponse(
  built: BuiltAirFrame,
  now: Date,
  cacheControl: string = airNowBrowserCacheControl(now),
): Response {
  return new Response(built.compressed, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-encoding": "gzip",
      "cache-control": cacheControl,
      vary: "Origin",
      [AIR_FRAME_HOUR_HEADER]: String(built.hourSec),
    },
  });
}

/** Client view of a frame: the internal data-hour header never leaves the Worker. */
function publicAirFrame(response: Response): Response {
  const headers = new Headers();
  headers.set("content-type", "application/octet-stream");
  headers.set("content-encoding", "gzip");
  headers.set("cache-control", response.headers.get("cache-control") ?? airNowBrowserCacheControl());
  headers.set("vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
}

function airFrameUnavailable(): Response {
  return new Response("air quality map unavailable", {
    status: 502,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function airFrameNotPublished(): Response {
  return new Response("grid not published", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function airFrameNotArchived(): Response {
  return new Response("hour not archived", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function airFrameHourInvalid(): Response {
  return new Response("hour must be YYYYMMDDHH", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function airFrameUnknownPollutant(): Response {
  return new Response("unknown air pollutant", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/** In-memory Cache API stand-in for tests and runtimes without `caches.default`. */
export function createMemoryEdgeCache(): EdgeCache {
  const store = new Map<string, Response>();
  return {
    async match(request) {
      const hit = store.get(request.url);
      return hit ? hit.clone() : undefined;
    },
    async put(request, response) {
      store.set(request.url, response.clone());
    },
  };
}

function resolveAirFrames(context?: ProxyContext): AirArchiveBucket | null {
  return context?.airFrames ?? null;
}

function resolveEdgeCache(context?: ProxyContext): EdgeCache | null {
  if (context?.edgeCache) return context.edgeCache;
  try {
    if (typeof caches !== "undefined" && "default" in caches) {
      return caches.default as unknown as EdgeCache;
    }
  } catch {
    // vitest / Node without Cache API
  }
  return null;
}

/**
 * Cache key for air edge routes. No API key. Observation and Open-Meteo air keys
 * use rounded coordinates so nearby requests share one entry.
 */
export function airNowCacheKey(requestUrl: URL): Request {
  const keyUrl = new URL(requestUrl.href);
  const latitude = numberParam(keyUrl, "latitude", -90, 90);
  const longitude = numberParam(keyUrl, "longitude", -180, 180);
  if (latitude !== null && longitude !== null) {
    const rounded = roundAirCoordinates(latitude, longitude);
    keyUrl.search = "";
    keyUrl.searchParams.set("latitude", String(rounded.latitude));
    keyUrl.searchParams.set("longitude", String(rounded.longitude));
  }
  return new Request(keyUrl.toString(), { method: "GET" });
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

/** AirNow's `/aq/data/` stamp: `YYYY-MM-DDTHH` in UTC. */
function airNowStamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}`
  );
}

/** One observations request for a viewport. The key must never reach a log or a client. */
export function airStationsUpstreamUrl(
  bbox: StationsBbox,
  airnowKey: string,
  now: Date = new Date(),
): string {
  const hourMs = 3_600_000;
  const endHour = Math.floor(now.getTime() / hourMs) * hourMs + hourMs;
  // The configured lookback plus one hour: late posts for the current hour still count.
  const startHour = endHour - (AIR_STATIONS_LOOKBACK_HOURS + 1) * hourMs;
  const target = new URL("https://www.airnowapi.org/aq/data/");
  target.searchParams.set("startDate", airNowStamp(new Date(startHour)));
  target.searchParams.set("endDate", airNowStamp(new Date(endHour)));
  target.searchParams.set("parameters", AIR_STATIONS_PARAMETERS);
  target.searchParams.set("BBOX", stationsBboxParam(bbox));
  target.searchParams.set("dataType", "A");
  target.searchParams.set("format", "application/json");
  target.searchParams.set("verbose", "1");
  target.searchParams.set("monitorType", "0");
  target.searchParams.set("includerawconcentrations", "0");
  target.searchParams.set("API_KEY", airnowKey);
  return target.toString();
}

function acceptFor(kind: UpstreamKind): string {
  if (kind === "png") return "image/png";
  if (kind === "grib2") return "application/octet-stream";
  return "application/json";
}

function defaultContentType(kind: UpstreamKind): string {
  if (kind === "png") return "image/png";
  if (kind === "grib2") return "application/octet-stream";
  return "application/json";
}

function denySameSite(status: 403 | 429, body: string): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
