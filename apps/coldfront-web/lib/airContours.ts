/**
 * Parse AirNow Combined KML contour maps into AQI-colored rings.
 * Web-only; not part of the Rust/TypeScript contract lock.
 */

import { aqiCategory, type AqiCategoryName } from "./domain";

/**
 * Max west–east or south–north span sent to AirNow Combined KML (degrees).
 * A ~10°×6° box returns HTTP 400. 2°×2° and 4°×2° return KML.
 */
export const AIR_MAP_MAX_SPAN_DEG = 4;

/** One retry span when the 4° query returns HTTP 400. 2°×2° is known to return KML. */
export const AIR_MAP_FALLBACK_SPAN_DEG = 2;

/** Largest span `/api/air-map` accepts. Wider views are clamped before the AirNow query. */
export const AIR_MAP_ACCEPT_SPAN_DEG = 20;

export interface LonLat {
  longitude: number;
  latitude: number;
}

export interface AirContourRing {
  category: AqiCategoryName;
  /** Outer ring; first point is usually repeated as the last. */
  ring: LonLat[];
}

export interface AirMapBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

const CATEGORY_NAMES: AqiCategoryName[] = [
  "Good",
  "Moderate",
  "Unhealthy for Sensitive Groups",
  "Unhealthy",
  "Very Unhealthy",
  "Hazardous",
];

/** AirNow Combined KML uses `#0`…`#5` style ids in AQI order (Good→Hazardous). */
const STYLE_INDEX_CATEGORIES: AqiCategoryName[] = CATEGORY_NAMES;

const CATEGORY_ALIASES: Record<string, AqiCategoryName> = {
  good: "Good",
  moderate: "Moderate",
  usg: "Unhealthy for Sensitive Groups",
  unhealthysg: "Unhealthy for Sensitive Groups",
  "unhealthy for sensitive groups": "Unhealthy for Sensitive Groups",
  unhealthyforsensitivegroups: "Unhealthy for Sensitive Groups",
  unhealthy: "Unhealthy",
  "very unhealthy": "Very Unhealthy",
  veryunhealthy: "Very Unhealthy",
  hazardous: "Hazardous",
};

/** Longer aliases first so `unhealthysg` wins over `unhealthy`. */
const CATEGORY_ALIAS_KEYS = Object.keys(CATEGORY_ALIASES).sort((a, b) => b.length - a.length);

/** Parse Combined KML into contour rings. Empty string → []. */
export function parseAirContoursKml(kml: string): AirContourRing[] {
  if (!kml.trim()) return [];
  const placemarks = kml.match(/<Placemark\b[\s\S]*?<\/Placemark>/gi) ?? [];
  const contours: AirContourRing[] = [];
  for (const placemark of placemarks) {
    const category = categoryFromPlacemark(placemark);
    if (!category) continue;
    // Outer rings only; skip hole rings so they are not filled as solid polygons.
    const withoutHoles = placemark.replace(
      /<innerBoundaryIs\b[\s\S]*?<\/innerBoundaryIs>/gi,
      "",
    );
    for (const coordinates of withoutHoles.matchAll(
      /<coordinates\b[^>]*>([\s\S]*?)<\/coordinates>/gi,
    )) {
      const ring = parseCoordinateText(coordinates[1] ?? "");
      if (ring.length >= 3) contours.push({ category, ring });
    }
  }
  return contours;
}

/** True when two request boxes are the same within a tiny float epsilon. */
export function boundsEqual(a: AirMapBounds, b: AirMapBounds, epsilon = 1e-9): boolean {
  return (
    Math.abs(a.west - b.west) <= epsilon &&
    Math.abs(a.south - b.south) <= epsilon &&
    Math.abs(a.east - b.east) <= epsilon &&
    Math.abs(a.north - b.north) <= epsilon
  );
}

/** True when `inner` sits fully inside `outer`. */
export function boundsContains(outer: AirMapBounds, inner: AirMapBounds): boolean {
  return (
    inner.west >= outer.west &&
    inner.east <= outer.east &&
    inner.south >= outer.south &&
    inner.north <= outer.north
  );
}

/**
 * Clamp a viewport box to at most `maxSpan` degrees on each axis, centered on the pin
 * when the view is wider. Adds a small pad fraction of the span.
 */
/** Shrink a box that is wider than `maxSpan`, keeping its center. */
export function clampAirMapBounds(bounds: AirMapBounds, maxSpan: number): AirMapBounds {
  const lonSpan = bounds.east - bounds.west;
  const latSpan = bounds.north - bounds.south;
  if (lonSpan <= maxSpan && latSpan <= maxSpan) return bounds;
  const longitude = (bounds.west + bounds.east) / 2;
  const latitude = (bounds.south + bounds.north) / 2;
  const halfLon = Math.min(lonSpan, maxSpan) / 2;
  const halfLat = Math.min(latSpan, maxSpan) / 2;
  return {
    west: longitude - halfLon,
    south: latitude - halfLat,
    east: longitude + halfLon,
    north: latitude + halfLat,
  };
}

function floorHundredth(value: number): number {
  return Math.floor(value * 100 + 1e-9) / 100;
}

function ceilHundredth(value: number): number {
  return Math.ceil(value * 100 - 1e-9) / 100;
}

/**
 * Bounds for the AirNow `BBOX` param. Clamps to `maxSpan`, then expand-rounds
 * to 0.01° without letting that rounding exceed `maxSpan`.
 */
export function airMapQueryBounds(
  bounds: AirMapBounds,
  maxSpan = AIR_MAP_MAX_SPAN_DEG,
): AirMapBounds {
  const clamped = clampAirMapBounds(bounds, maxSpan);
  const west = floorHundredth(clamped.west);
  const south = floorHundredth(clamped.south);
  let east = ceilHundredth(clamped.east);
  let north = ceilHundredth(clamped.north);
  if (east - west > maxSpan) east = floorHundredth(west + maxSpan);
  if (north - south > maxSpan) north = floorHundredth(south + maxSpan);
  if (!(west < east)) east = floorHundredth(west + 0.01);
  if (!(south < north)) north = floorHundredth(south + 0.01);
  return { west, south, east, north };
}

export function requestBoundsForView(
  view: AirMapBounds,
  pinLongitude: number,
  pinLatitude: number,
  maxSpan: number,
  padFraction = 0.15,
): AirMapBounds {
  let west = view.west;
  let south = view.south;
  let east = view.east;
  let north = view.north;
  const lonSpan = east - west;
  const latSpan = north - south;
  if (lonSpan > maxSpan) {
    west = pinLongitude - maxSpan / 2;
    east = pinLongitude + maxSpan / 2;
  }
  if (latSpan > maxSpan) {
    south = pinLatitude - maxSpan / 2;
    north = pinLatitude + maxSpan / 2;
  }
  const padLon = Math.max(0.01, (east - west) * padFraction);
  const padLat = Math.max(0.01, (north - south) * padFraction);
  west = clamp(west - padLon, -180, 180);
  east = clamp(east + padLon, -180, 180);
  south = clamp(south - padLat, -90, 90);
  north = clamp(north + padLat, -90, 90);
  if (!(west < east)) {
    west = clamp(pinLongitude - maxSpan / 2, -180, 180);
    east = clamp(pinLongitude + maxSpan / 2, -180, 180);
  }
  if (!(south < north)) {
    south = clamp(pinLatitude - maxSpan / 2, -90, 90);
    north = clamp(pinLatitude + maxSpan / 2, -90, 90);
  }
  if (east - west > maxSpan) {
    west = pinLongitude - maxSpan / 2;
    east = pinLongitude + maxSpan / 2;
  }
  if (north - south > maxSpan) {
    south = pinLatitude - maxSpan / 2;
    north = pinLatitude + maxSpan / 2;
  }
  return { west, south, east, north };
}

export function mercatorToLonLat(mx: number, my: number): LonLat {
  const longitude = mx * 360 - 180;
  const n = Math.PI - 2 * Math.PI * my;
  const latitude = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { longitude, latitude };
}

function categoryFromPlacemark(placemark: string): AqiCategoryName | null {
  const styleUrl = tagText(placemark, "styleUrl");
  const fromStyleIndex = categoryFromStyleIndex(styleUrl);
  if (fromStyleIndex) return fromStyleIndex;
  const fromStyle = categoryFromToken(styleUrl);
  if (fromStyle) return fromStyle;
  const name = tagText(placemark, "name");
  const fromName = categoryFromToken(name);
  if (fromName) return fromName;
  const description = tagText(placemark, "description");
  const fromDescription = categoryFromToken(description);
  if (fromDescription) return fromDescription;
  const aqiMatch = description?.match(/\bAQI\s*[:=]?\s*(\d{1,3})\b/i);
  if (aqiMatch) {
    const aqi = Number(aqiMatch[1]);
    if (Number.isFinite(aqi)) return aqiCategory(aqi);
  }
  return null;
}

/** Map `#0`…`#5` (and bare digits) to the six AQI categories. */
function categoryFromStyleIndex(raw: string | null): AqiCategoryName | null {
  if (!raw) return null;
  const match = /^#?(\d+)$/.exec(raw.trim());
  if (!match) return null;
  const index = Number(match[1]);
  if (!Number.isInteger(index) || index < 0 || index >= STYLE_INDEX_CATEGORIES.length) {
    return null;
  }
  return STYLE_INDEX_CATEGORIES[index] ?? null;
}

function categoryFromToken(raw: string | null): AqiCategoryName | null {
  if (!raw) return null;
  const spaced = raw
    .replace(/^#/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!spaced) return null;
  const compact = spaced.replace(/\s+/g, "");
  for (const name of CATEGORY_NAMES) {
    if (spaced === name.toLowerCase() || compact === name.toLowerCase().replace(/\s+/g, "")) {
      return name;
    }
  }
  if (CATEGORY_ALIASES[spaced]) return CATEGORY_ALIASES[spaced];
  if (CATEGORY_ALIASES[compact]) return CATEGORY_ALIASES[compact];
  // Longer names/aliases first so "Very Unhealthy" and UnhealthySG beat Unhealthy.
  const namesByLength = [...CATEGORY_NAMES].sort((a, b) => b.length - a.length);
  for (const name of namesByLength) {
    if (spaced.includes(name.toLowerCase()) || compact.includes(name.toLowerCase().replace(/\s+/g, ""))) {
      return name;
    }
  }
  for (const alias of CATEGORY_ALIAS_KEYS) {
    if (spaced.includes(alias) || compact.includes(alias.replace(/\s+/g, ""))) {
      return CATEGORY_ALIASES[alias];
    }
  }
  return null;
}

function tagText(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(xml);
  if (!match) return null;
  return match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** UTC hour stamp AirNow Combined KML expects (`yyyy-mm-ddTHH`). */
export function airNowContourDate(now: Date = new Date()): string {
  const previous = new Date(now.getTime() - 60 * 60 * 1000);
  const y = previous.getUTCFullYear();
  const month = String(previous.getUTCMonth() + 1).padStart(2, "0");
  const day = String(previous.getUTCDate()).padStart(2, "0");
  const hour = String(previous.getUTCHours()).padStart(2, "0");
  return `${y}-${month}-${day}T${hour}`;
}

function parseCoordinateText(text: string): LonLat[] {
  const pairs: Array<[number, number]> = [];
  for (const token of text.trim().split(/[\s\n\r]+/)) {
    if (!token) continue;
    const parts = token.split(",");
    if (parts.length < 2) continue;
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    pairs.push([a, b]);
  }
  if (pairs.length === 0) return [];
  const useLatLon = preferLatLonOrder(pairs);
  return pairs.map(([a, b]) =>
    useLatLon ? { latitude: a, longitude: b } : { longitude: a, latitude: b },
  );
}

/**
 * KML is usually lon,lat. AirNow Combined KML often emits lat,lon.
 * |value| > 90 decides when possible. Otherwise prefer the US sign pattern
 * (positive lat, negative lon) so rings east of 90°W still parse.
 */
export function preferLatLonOrder(pairs: Array<[number, number]>): boolean {
  const secondIsLon = pairs.some(([, b]) => Math.abs(b) > 90);
  const firstIsLon = pairs.some(([a]) => Math.abs(a) > 90);
  if (secondIsLon && !firstIsLon) return true;
  if (firstIsLon && !secondIsLon) return false;
  let latLonVotes = 0;
  let lonLatVotes = 0;
  for (const [a, b] of pairs) {
    if (a > 0 && b < 0) latLonVotes += 1;
    if (a < 0 && b > 0) lonLatVotes += 1;
  }
  if (latLonVotes > lonLatVotes) return true;
  if (lonLatVotes > latLonVotes) return false;
  return false;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
