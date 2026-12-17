/** SPDX-License-Identifier: GPL-3.0-only */

import type { AirStation } from "../lib/airStations";
import { pinMercator, worldToScreen } from "./radarCamera";

/** Ring markers on the heatmap; must match `AirQualityMap` canvas painting. */
export const STATION_DECLUTTER_PX = 10;

export interface StationHit {
  station: AirStation;
  x: number;
  y: number;
}

export function airStationSiteKey(station: AirStation): string {
  return `${station.name}@${station.latitude.toFixed(3)},${station.longitude.toFixed(3)}`;
}

/** Closest monitor to a stage click inside `maxDistance` CSS pixels. */
export function nearestStationHit(
  hits: readonly StationHit[],
  x: number,
  y: number,
  maxDistance: number,
): StationHit | null {
  let nearest: StationHit | null = null;
  let best = maxDistance;
  for (const hit of hits) {
    const distance = Math.hypot(hit.x - x, hit.y - y);
    if (distance < best) {
      best = distance;
      nearest = hit;
    }
  }
  return nearest;
}

/**
 * Monitors visible in the map viewport with the same declutter rules as the canvas layer.
 * `stations` should already be sorted by AQI descending (as `parseAirStations` returns).
 */
export function stationHitsForView(
  stations: readonly AirStation[],
  latitude: number,
  longitude: number,
  zoom: number,
  pan: { x: number; y: number },
  cssWidth: number,
  cssHeight: number,
  declutterPx: number = STATION_DECLUTTER_PX,
): StationHit[] {
  if (stations.length === 0 || cssWidth <= 0 || cssHeight <= 0) return [];
  const hits: StationHit[] = [];
  const drawn: Array<{ x: number; y: number }> = [];
  for (const station of stations) {
    const point = pinMercator(station.latitude, station.longitude);
    const pos = worldToScreen(
      latitude,
      longitude,
      zoom,
      pan,
      cssWidth,
      cssHeight,
      point.mx,
      point.my,
    );
    if (pos.x < -8 || pos.y < -8 || pos.x > cssWidth + 8 || pos.y > cssHeight + 8) {
      continue;
    }
    if (
      drawn.some(
        (other) =>
          Math.abs(other.x - pos.x) < declutterPx && Math.abs(other.y - pos.y) < declutterPx,
      )
    ) {
      continue;
    }
    drawn.push(pos);
    hits.push({ station, x: pos.x, y: pos.y });
  }
  return hits;
}