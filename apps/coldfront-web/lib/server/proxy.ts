/**
 * Same-origin API plans for the Worker and for tests.
 * The MapTiler and AirNow keys stay on the server. Callers must not echo upstream URLs.
 */

import {
  AIR_MAP_ACCEPT_SPAN_DEG,
  AIR_MAP_FALLBACK_SPAN_DEG,
  AIR_MAP_MAX_SPAN_DEG,
  airMapQueryBounds,
  airNowContourDate,
} from "../airContours";
import { AIR_QUALITY_BASE, maptilerStyle, roundAirCoordinates } from "../domain";
import {
  mapTileClientKey,
  mapTileSameSiteAllowed,
  type MapTileRateLimit,
} from "./mapTileGuard";

export const USER_AGENT = "Coldfront/0.1 (https://github.com/drmaas/coldfront)";
export { AIR_MAP_MAX_SPAN_DEG, airNowContourDate };

/**
 * AirNow observations and Combined KML update about once per hour.
 * Cache for one hour (Worker Cache API). Browser max-age shrinks to the next
 * UTC hour so a long-lived tab does not keep yesterday's DATE hour.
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

const MAP_TILE_PATH = /^\/api\/map\/(\d+)\/(\d+)\/(\d+)\.png$/;
const AIR_SAME_SITE_PATHS = new Set(["/api/air-map", "/api/air-now"]);
/** Worker Cache API routes: AirNow plus Open-Meteo air quality. */
const EDGE_CACHE_PATHS = new Set(["/api/air-map", "/api/air-now", "/api/air-quality"]);

/** Minimal Cache API surface used for air edge caching. */
export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface ProxyContext {
  /** When set, applied to /api/map after the same-site check. */
  mapTileRateLimit?: MapTileRateLimit;
  /** Air response cache. Defaults to `caches.default` when present. */
  edgeCache?: EdgeCache;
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
    return contourUpstream(bounds, airnowKey, AIR_MAP_MAX_SPAN_DEG);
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

  const airNowPath = AIR_SAME_SITE_PATHS.has(requestUrl.pathname);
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
  let upstreamResponse: Response;
  try {
    if (plan.kind === "kml") {
      upstreamResponse = await fetchAirNowKml(plan.upstream.url, plan.upstream.headers);
    } else {
      upstreamResponse = await fetch(plan.upstream.url, {
        headers: plan.upstream.headers,
        signal: isGeocode ? AbortSignal.timeout(GEOCODE_UPSTREAM_TIMEOUT_MS) : undefined,
        redirect: "follow",
      });
    }
  } catch (error: unknown) {
    if (isGeocode && error instanceof Error && error.name === "TimeoutError") {
      return new Response("upstream timed out", { status: 504, headers: { "cache-control": "no-store" } });
    }
    return new Response("upstream failed", { status: 502, headers: { "cache-control": "no-store" } });
  }

  // Combined KML returns 400 for a box around 10°. Retry once at 2°, which returns KML.
  if (plan.kind === "kml" && upstreamResponse.status === 400) {
    const retry = airMapFallbackPlan(requestUrl, airnowKey);
    if (retry?.type === "upstream") {
      try {
        upstreamResponse = await fetchAirNowKml(retry.upstream.url, retry.upstream.headers);
      } catch {
        return new Response("upstream failed", { status: 502, headers: { "cache-control": "no-store" } });
      }
    }
  }

  if (airNowPath && !upstreamResponse.ok) {
    const status = upstreamResponse.status === 429 ? 429 : upstreamResponse.status === 404 ? 404 : 502;
    const body =
      plan.kind === "kml"
        ? status === 429
          ? "air quality map rate limited"
          : "air quality map unavailable"
        : status === 429
          ? "air quality observations rate limited"
          : "air quality observations unavailable";
    if (
      plan.kind === "kml" &&
      status === 502 &&
      upstreamResponse.headers.get("x-coldfront-air-map-logged") !== "1"
    ) {
      logAirMapReject(upstreamResponse.status, upstreamResponse.headers.get("content-type"), null);
    }
    return new Response(body, {
      status,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  // Reject HTML login/docs pages so we never cache them as KML.
  // Some file hops use an empty or octet-stream type; keep the body when it is KML.
  if (plan.kind === "kml") {
    const contentType = upstreamResponse.headers.get("content-type") ?? "";
    if (/html/i.test(contentType) || !isKmlishContentType(contentType)) {
      const peeked = await upstreamResponse.arrayBuffer();
      if (/html/i.test(contentType) || !looksLikeKml(peeked)) {
        logAirMapReject(upstreamResponse.status, contentType || null, null);
        return airMapUnavailable();
      }
      const headers = new Headers(upstreamResponse.headers);
      if (!isKmlishContentType(contentType)) {
        headers.set("content-type", "application/vnd.google-earth.kml+xml");
      }
      upstreamResponse = new Response(peeked, { status: upstreamResponse.status, headers });
    }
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

/** Combined KML often 302s once or twice before the file. Stop after this many hops. */
const AIRNOW_KML_MAX_REDIRECTS = 3;

/**
 * Fetch Combined KML with redirect:manual. Follow a short chain only onto
 * airnowapi.org `/aq/…` or a files.airnowtech.org `.kml` object.
 * Never follow the docs login page. File hops do not carry the API key.
 */
export async function fetchAirNowKml(
  url: string,
  headers: HeadersInit,
): Promise<Response> {
  let current = url;
  let response = await fetch(current, { headers, redirect: "manual" });
  for (let hop = 0; hop < AIRNOW_KML_MAX_REDIRECTS && isRedirectStatus(response.status); hop += 1) {
    const location = response.headers.get("Location");
    const next = location ? airNowKmlRedirectUrl(location, current) : null;
    if (!next) {
      logAirMapReject(response.status, response.headers.get("content-type"), redirectHost(location));
      return airMapUnavailable(true);
    }
    current = next;
    response = await fetch(current, { headers, redirect: "manual" });
  }
  if (isRedirectStatus(response.status)) {
    logAirMapReject(
      response.status,
      response.headers.get("content-type"),
      redirectHost(response.headers.get("Location")),
    );
    return airMapUnavailable(true);
  }
  return response;
}

export function isAllowedAirNowKmlRedirect(location: string, base: string): boolean {
  return airNowKmlRedirectUrl(location, base) !== null;
}

function isAirNowApiHost(host: string): boolean {
  return host === "www.airnowapi.org" || host === "airnowapi.org";
}

/**
 * Absolute URL for an allowed hop, or null.
 * `www` and apex stay one API origin, so the key is kept on `/aq/` hops.
 * File URLs always drop `API_KEY` / `api_key`. `.kmz` is not followed.
 */
export function airNowKmlRedirectUrl(location: string, base: string): string | null {
  try {
    const target = new URL(location, base);
    if (target.protocol !== "https:") return null;
    const host = target.hostname.toLowerCase();
    const onApi = isAirNowApiHost(host);
    const onFiles = host === "files.airnowtech.org" && /^\/airnow\/.+\.kml$/i.test(target.pathname);
    if (!onApi && !onFiles) return null;
    if (onApi && !target.pathname.startsWith("/aq/")) return null;
    if (onFiles) {
      target.searchParams.delete("API_KEY");
      target.searchParams.delete("api_key");
    }
    return target.toString();
  } catch {
    return null;
  }
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

function isKmlishContentType(contentType: string): boolean {
  return /kml|xml|text\/plain/i.test(contentType);
}

/** True when the sniff window contains a `<kml` element. Bare XML is not enough. */
export function looksLikeKml(body: ArrayBuffer): boolean {
  const head = new TextDecoder().decode(body.slice(0, 512)).replace(/^\uFEFF/, "");
  return /<kml\b/i.test(head);
}

function airMapUnavailable(alreadyLogged = false): Response {
  const headers: Record<string, string> = {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  };
  // Internal only. proxyApi builds a new client response and does not copy this.
  if (alreadyLogged) headers["x-coldfront-air-map-logged"] = "1";
  return new Response("air quality map unavailable", { status: 502, headers });
}

/** Status and redirect host only. Never log the request URL (it contains the API key). */
function logAirMapReject(
  status: number,
  contentType: string | null,
  redirectHost: string | null,
): void {
  console.error(
    JSON.stringify({
      message: "air-map upstream rejected",
      status,
      contentType,
      redirectHost,
    }),
  );
}

function redirectHost(location: string | null): string | null {
  if (!location) return null;
  try {
    return new URL(location, "https://www.airnowapi.org").host;
  } catch {
    return "unparseable";
  }
}

/**
 * Expand-round air-map bounds to 0.01° so nearby pans share one AirNow call
 * and one Cache API entry (west/south floor, east/north ceil).
 */
export function roundAirMapBounds(bounds: {
  west: number;
  south: number;
  east: number;
  north: number;
}): { west: number; south: number; east: number; north: number } {
  const floor2 = (value: number) => Math.floor(value * 100 + 1e-9) / 100;
  const ceil2 = (value: number) => Math.ceil(value * 100 - 1e-9) / 100;
  return {
    west: floor2(bounds.west),
    south: floor2(bounds.south),
    east: ceil2(bounds.east),
    north: ceil2(bounds.north),
  };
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
 * Cache key for air edge routes. No API key. Contour keys include the UTC DATE
 * hour so a new hour does not reuse stale KML under the same BBOX. Observation
 * and Open-Meteo air keys use rounded coordinates.
 */
export function airNowCacheKey(requestUrl: URL, now: Date = new Date()): Request {
  const keyUrl = new URL(requestUrl.href);
  if (keyUrl.pathname === "/api/air-map") {
    const bounds = airMapBounds(keyUrl);
    if (bounds) {
      const rounded = roundAirMapBounds(bounds);
      keyUrl.search = "";
      keyUrl.searchParams.set("west", String(rounded.west));
      keyUrl.searchParams.set("south", String(rounded.south));
      keyUrl.searchParams.set("east", String(rounded.east));
      keyUrl.searchParams.set("north", String(rounded.north));
      keyUrl.searchParams.set("DATE", airNowContourDate(now));
    }
  } else if (keyUrl.pathname === "/api/air-now" || keyUrl.pathname === "/api/air-quality") {
    const latitude = numberParam(keyUrl, "latitude", -90, 90);
    const longitude = numberParam(keyUrl, "longitude", -180, 180);
    if (latitude !== null && longitude !== null) {
      const rounded = roundAirCoordinates(latitude, longitude);
      keyUrl.search = "";
      keyUrl.searchParams.set("latitude", String(rounded.latitude));
      keyUrl.searchParams.set("longitude", String(rounded.longitude));
    }
  }
  return new Request(keyUrl.toString(), { method: "GET" });
}

function contourUpstream(
  bounds: { west: number; south: number; east: number; north: number },
  airnowKey: string,
  maxSpan: number,
): ApiPlan {
  const rounded = airMapQueryBounds(bounds, maxSpan);
  // Path is `/aq/kml/Combined/` (not `/KML/Combined/`). DATE + BBOX + SRS + API_KEY.
  const target = new URL("https://www.airnowapi.org/aq/kml/Combined/");
  target.searchParams.set("DATE", airNowContourDate(new Date()));
  target.searchParams.set(
    "BBOX",
    `${rounded.west},${rounded.south},${rounded.east},${rounded.north}`,
  );
  target.searchParams.set("SRS", "EPSG:4326");
  target.searchParams.set("API_KEY", airnowKey);
  return upstream(target.toString(), airNowBrowserCacheControl(), "kml");
}

function airMapFallbackPlan(url: URL, airnowKey: string | undefined): ApiPlan | null {
  if (!airnowKey) return null;
  const bounds = airMapBounds(url);
  if (!bounds) return null;
  const lonSpan = bounds.east - bounds.west;
  const latSpan = bounds.north - bounds.south;
  if (lonSpan <= AIR_MAP_FALLBACK_SPAN_DEG + 1e-6 && latSpan <= AIR_MAP_FALLBACK_SPAN_DEG + 1e-6) {
    return null;
  }
  return contourUpstream(bounds, airnowKey, AIR_MAP_FALLBACK_SPAN_DEG);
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
  if (east - west > AIR_MAP_ACCEPT_SPAN_DEG || north - south > AIR_MAP_ACCEPT_SPAN_DEG) return null;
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
