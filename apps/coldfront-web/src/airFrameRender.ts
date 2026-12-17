/** SPDX-License-Identifier: GPL-3.0-only */

import { aqiForBucket, type AirFrame } from "../lib/airFrame";
import {
  aqiCategory,
  aqiSwatchRgb,
  mapBackgroundCss,
  type AqiCategoryName,
} from "../lib/domain";
import { pinMercator, viewportBounds, worldToScreen, type View } from "./radarCamera";

/**
 * Per-band strength of the wash. The wash blends onto the fixed light stage
 * fill, not the basemap, so each band reads the same in both themes. Clean air
 * stays pale; only the bands that carry a warning paint at full strength.
 */
export const FRAME_ALPHA: Record<AqiCategoryName, number> = {
  Good: 0.28,
  Moderate: 0.45,
  "Unhealthy for Sensitive Groups": 0.52,
  Unhealthy: 0.56,
  "Very Unhealthy": 0.58,
  Hazardous: 0.6,
};

/** Light stage fill that painted cells blend onto; see `FRAME_ALPHA`. */
export const FRAME_BASE = (() => {
  const hex = mapBackgroundCss(false);
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ] as const;
})();

/** Painted AQI tiles, one byte per cell, mapped through the shared legend palette. */
export function renderFrameCanvas(frame: AirFrame): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(frame.width, frame.height);
  const swatches = new Uint8Array(256 * 3);
  for (let bucket = 1; bucket < 256; bucket += 1) {
    const [r, g, b] = aqiSwatchRgb(aqiCategory(aqiForBucket(bucket, frame.aqiMax)));
    const alpha = Math.round(FRAME_ALPHA[aqiCategory(aqiForBucket(bucket, frame.aqiMax))] * 255);
    const under = 255 - alpha;
    swatches[bucket * 3] = Math.round((r * alpha + FRAME_BASE[0] * under) / 255);
    swatches[bucket * 3 + 1] = Math.round((g * alpha + FRAME_BASE[1] * under) / 255);
    swatches[bucket * 3 + 2] = Math.round((b * alpha + FRAME_BASE[2] * under) / 255);
  }
  const data = image.data;
  for (let index = 0; index < frame.cells.length; index += 1) {
    const bucket = frame.cells[index];
    if (bucket === 0) continue;
    const offset = index * 4;
    data[offset] = swatches[bucket * 3];
    data[offset + 1] = swatches[bucket * 3 + 1];
    data[offset + 2] = swatches[bucket * 3 + 2];
    data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Bilinear upscale of the painted cell grid. A GRIB cell is roughly 11 km wide
 * and covers a whole block of pixels, so drawing the packed frame raw shows
 * hard steps at every cell edge. One hardware-smoothed upscale turns those
 * steps into the ramps a continuous field should have. Cells with no reading
 * stay transparent through the interpolation, so the wash fades out at the
 * edge of monitor coverage instead of painting colour over it.
 */
const FRAME_SMOOTH_SCALE = 4;

export function smoothFrameCanvas(source: HTMLCanvasElement | null): HTMLCanvasElement | null {
  if (!source) return null;
  const canvas = document.createElement("canvas");
  canvas.width = source.width * FRAME_SMOOTH_SCALE;
  canvas.height = source.height * FRAME_SMOOTH_SCALE;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  flattenFrameEdges(canvas);
  return canvas;
}

/**
 * Drop the semi-transparent rim the upscale leaves at the edge of coverage.
 * Such a pixel would blend the band with the basemap under it, which differs by
 * theme; resolve it against the same light fill as the cells instead.
 */
export function flattenFrameEdges(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3] ?? 0;
    if (alpha === 0 || alpha === 255) continue;
    const under = 255 - alpha;
    for (let channel = 0; channel < 3; channel += 1) {
      data[offset + channel] = Math.round(
        ((data[offset + channel] ?? 0) * alpha + FRAME_BASE[channel] * under) / 255,
      );
    }
    data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

/** Reused layer that rows are composed into before one composite onto the map. */
let frameScratch: HTMLCanvasElement | null = null;

function scratchLayer(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const canvas = frameScratch ?? (frameScratch = document.createElement("canvas"));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas;
}

/**
 * Draw the AQI grid. Rows are evenly spaced in latitude, not in Mercator y, so
 * each row is projected on its own; one stretched drawImage would smear the
 * field by many kilometres between 20°N and 60°N.
 *
 * Rows land on whole device pixels and share one boundary, then the whole
 * layer composites once. The former half-pixel overlap doubled the alpha where
 * neighbouring rows met, which striped the field with brighter seams.
 */
export function drawAirFrame(
  context: CanvasRenderingContext2D,
  view: View,
  latitude: number,
  longitude: number,
  zoom: number,
  pan: { x: number; y: number },
  frame: AirFrame | null,
  image: HTMLCanvasElement | null,
): void {
  if (!frame || !image) return;
  const northWest = pinMercator(frame.north, frame.west);
  const southEast = pinMercator(frame.south, frame.east);
  const topLeft = worldToScreen(
    latitude,
    longitude,
    zoom,
    pan,
    view.cssWidth,
    view.cssHeight,
    northWest.mx,
    northWest.my,
  );
  const bottomRight = worldToScreen(
    latitude,
    longitude,
    zoom,
    pan,
    view.cssWidth,
    view.cssHeight,
    southEast.mx,
    southEast.my,
  );
  const width = bottomRight.x - topLeft.x;
  const degrees = frame.north - frame.south;
  if (!(width > 0) || !(degrees > 0)) return;
  const screenY = (rowLatitude: number) => {
    const point = pinMercator(rowLatitude, longitude);
    return worldToScreen(
      latitude,
      longitude,
      zoom,
      pan,
      view.cssWidth,
      view.cssHeight,
      point.mx,
      point.my,
    ).y;
  };
  const ratio = view.ratio;
  const layerWidth = Math.max(1, Math.round(view.cssWidth * ratio));
  const layerHeight = Math.max(1, Math.round(view.cssHeight * ratio));
  const layer = scratchLayer(layerWidth, layerHeight);
  const layerContext = layer?.getContext("2d");
  if (!layer || !layerContext) return;
  layerContext.setTransform(1, 0, 0, 1, 0, 0);
  layerContext.clearRect(0, 0, layerWidth, layerHeight);
  layerContext.imageSmoothingEnabled = true;
  layerContext.imageSmoothingQuality = "high";
  const left = Math.round(topLeft.x * ratio);
  const right = Math.round((topLeft.x + width) * ratio);
  if (right <= left) return;
  const bandHeight = image.height / frame.height;
  for (let row = 0; row < frame.height; row += 1) {
    const rowNorth = frame.north - (degrees * row) / frame.height;
    const rowSouth = frame.north - (degrees * (row + 1)) / frame.height;
    const top = Math.round(screenY(rowNorth) * ratio);
    const bottom = Math.round(screenY(rowSouth) * ratio);
    if (bottom <= top || bottom < 0 || top > layerHeight) continue;
    layerContext.drawImage(
      image,
      0,
      row * bandHeight,
      image.width,
      bandHeight,
      left,
      top,
      right - left,
      bottom - top,
    );
  }
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(layer, 0, 0);
  context.restore();
}

export function frameInView(view: View, frame: AirFrame | null): boolean {
  if (!frame) return false;
  const bounds = viewportBounds(view);
  return (
    bounds.west < frame.east &&
    bounds.east > frame.west &&
    bounds.south < frame.north &&
    bounds.north > frame.south
  );
}
