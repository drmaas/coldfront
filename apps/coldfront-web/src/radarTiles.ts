/** SPDX-License-Identifier: GPL-3.0-only */

import { iemTileUrl } from "../lib/domain";
import { MAX_ZOOM, MIN_ZOOM, TILE, readView, type View } from "./radarCamera";
import { denoiseRadar } from "./radarRelief";

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();
const resolvedImages = new Map<string, HTMLImageElement>();
const DENOISE_CAP = 512;
const denoiseCache = new Map<string, HTMLCanvasElement>();
const DENOISE_IN_FLIGHT = 4;

type DenoiseJob = {
  url: string;
  priority: number;
  resolve: (canvas: HTMLCanvasElement | null) => void;
};

let denoiseGesturing = false;
let denoiseInflight = 0;
const denoiseQueue: DenoiseJob[] = [];

/** Shared gesture flag so denoise waits until pan/zoom settles. */
export const tileDenoisePolicy = {
  setGesturing(active: boolean) {
    denoiseGesturing = active;
    if (!active) pumpDenoiseQueue();
  },
};

function enqueueDenoise(url: string, priority: number): Promise<HTMLCanvasElement | null> {
  const hit = denoiseCache.get(url);
  if (hit) {
    touchDenoise(url, hit);
    return Promise.resolve(hit);
  }
  return new Promise((resolve) => {
    denoiseQueue.push({ url, priority, resolve });
    denoiseQueue.sort((left, right) => right.priority - left.priority);
    pumpDenoiseQueue();
  });
}

function pumpDenoiseQueue() {
  if (denoiseGesturing) return;
  while (denoiseInflight < DENOISE_IN_FLIGHT && denoiseQueue.length > 0) {
    const job = denoiseQueue.shift();
    if (!job) break;
    if (peekDenoisedRadar(job.url)) {
      job.resolve(denoiseCache.get(job.url) ?? null);
      continue;
    }
    denoiseInflight += 1;
    void loadDenoisedRadarImmediate(job.url).then((canvas) => {
      denoiseInflight -= 1;
      job.resolve(canvas);
      pumpDenoiseQueue();
    });
  }
}

export type TileKind = "base" | "radar";

export interface PlacedTile {
  source: CanvasImageSource | null;
  dx: number;
  dy: number;
  kind: TileKind;
  url: string;
}

export function loadImage(url: string): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(url);
  if (cached) return cached;
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    if (!url.startsWith("/")) image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => {
      imageCache.delete(url);
      resolvedImages.delete(url);
      resolve(null);
    };
    image.src = url;
  });
  imageCache.set(url, pending);
  return pending.then((image) => {
    if (!image) {
      imageCache.delete(url);
      resolvedImages.delete(url);
      return null;
    }
    resolvedImages.set(url, image);
    return image;
  });
}

function touchDenoise(url: string, canvas: HTMLCanvasElement): void {
  denoiseCache.delete(url);
  denoiseCache.set(url, canvas);
  while (denoiseCache.size > DENOISE_CAP) {
    const oldest = denoiseCache.keys().next().value;
    if (oldest === undefined) break;
    denoiseCache.delete(oldest);
  }
}

async function loadDenoisedRadarImmediate(url: string): Promise<HTMLCanvasElement | null> {
  const hit = denoiseCache.get(url);
  if (hit) {
    touchDenoise(url, hit);
    return hit;
  }
  const image = await loadImage(url);
  if (!image) return null;
  const canvas = document.createElement("canvas");
  canvas.width = TILE;
  canvas.height = TILE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, TILE, TILE);
  denoiseRadar(pixels);
  context.putImageData(pixels, 0, 0);
  touchDenoise(url, canvas);
  return canvas;
}

/** Decode and denoise a 256px radar tile once; later settles blit the cached canvas. */
export async function loadDenoisedRadar(url: string, priority = 0): Promise<HTMLCanvasElement | null> {
  return enqueueDenoise(url, priority);
}

/** Sync peek — null when not decoded yet (paint holes, then refetch). */
export function peekDenoisedRadar(url: string): HTMLCanvasElement | null {
  const hit = denoiseCache.get(url);
  if (!hit) return null;
  touchDenoise(url, hit);
  return hit;
}

export function peekResolvedImage(url: string): HTMLImageElement | null {
  return resolvedImages.get(url) ?? null;
}

export function forEachTileUrl(
  view: View,
  withBasemap: boolean,
  layer: string,
  emit: (url: string, x: number, y: number, kind: TileKind) => void,
): void {
  const x0 = Math.floor(view.left);
  const y0 = Math.floor(view.top);
  const x1 = Math.floor(view.left + view.viewWidth / TILE);
  const y1 = Math.floor(view.top + view.viewHeight / TILE);
  const limit = 2 ** view.tileZoom;
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      if (x < 0 || y < 0 || x >= limit || y >= limit) continue;
      if (withBasemap) emit(`/api/map/${view.tileZoom}/${x}/${y}.png`, x, y, "base");
      emit(iemTileUrl(layer, view.tileZoom, x, y), x, y, "radar");
    }
  }
}

export function tileScreenPos(view: View, x: number, y: number): { dx: number; dy: number } {
  return { dx: (x - view.left) * TILE, dy: (y - view.top) * TILE };
}

/** Place whatever is already decoded; missing tiles stay null (holes). */
export function placeCachedTiles(
  view: View,
  withBasemap: boolean,
  layer: string,
): PlacedTile[] {
  const placed: PlacedTile[] = [];
  forEachTileUrl(view, withBasemap, layer, (url, x, y, kind) => {
    const { dx, dy } = tileScreenPos(view, x, y);
    if (kind === "radar") {
      placed.push({ source: peekDenoisedRadar(url), dx, dy, kind, url });
      return;
    }
    placed.push({ source: peekResolvedImage(url), dx, dy, kind, url });
  });
  return placed;
}

/** Fetch every missing tile for this view; denoise radar into the LRU. */
export async function fetchViewTiles(
  view: View,
  withBasemap: boolean,
  layer: string,
  radarPriority = 2,
): Promise<void> {
  const jobs: Array<Promise<unknown>> = [];
  forEachTileUrl(view, withBasemap, layer, (url, _x, _y, kind) => {
    if (kind === "radar") {
      if (!peekDenoisedRadar(url)) jobs.push(loadDenoisedRadar(url, radarPriority));
      return;
    }
    if (!peekResolvedImage(url)) jobs.push(loadImage(url));
  });
  await Promise.all(jobs);
}

/** True when every radar tile URL for this view is already denoised. */
export function viewRadarReady(view: View, layer: string): boolean {
  let saw = false;
  let ready = true;
  forEachTileUrl(view, false, layer, (url, _x, _y, kind) => {
    if (kind !== "radar") return;
    saw = true;
    if (!peekDenoisedRadar(url)) ready = false;
  });
  return saw && ready;
}

/** Fetch radar tiles for many layers at the current view (lookback grow). */
export async function fetchRadarLayers(view: View, layers: string[]): Promise<void> {
  const unique = [...new Set(layers)];
  const jobs = unique.flatMap((layer, index) => {
    const priority = unique.length - index;
    return [
      (async () => {
        const pending: Promise<unknown>[] = [];
        forEachTileUrl(view, false, layer, (url, _x, _y, kind) => {
          if (kind === "radar" && !peekDenoisedRadar(url)) {
            pending.push(loadDenoisedRadar(url, priority));
          }
        });
        await Promise.all(pending);
      })(),
    ];
  });
  await Promise.all(jobs);
}

const PREFETCH_MAX = 24;
let prefetchInflight = 0;

/** Warm neighbor integer zooms and the next loop frame without blocking paint. */
export function prefetchAround(
  cssWidth: number,
  cssHeight: number,
  latitude: number,
  longitude: number,
  zoom: number,
  pan: { x: number; y: number },
  withBasemap: boolean,
  layer: string,
  nextLayer: string | null,
  devicePixelRatio: number,
): void {
  if (prefetchInflight >= PREFETCH_MAX) return;
  const floor = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.floor(zoom)));
  const warmZoom = (z: number, lyr: string, priority: number) => {
    const nv = readView(cssWidth, cssHeight, latitude, longitude, z, pan, devicePixelRatio);
    if (!nv) return;
    forEachTileUrl(nv, withBasemap, lyr, (url, _x, _y, kind) => {
      if (kind === "radar") {
        if (!peekDenoisedRadar(url) && prefetchInflight < PREFETCH_MAX) {
          prefetchInflight += 1;
          void loadDenoisedRadar(url, priority).finally(() => {
            prefetchInflight -= 1;
          });
        }
      } else if (!peekResolvedImage(url)) void loadImage(url);
    });
  };
  if (floor > MIN_ZOOM) warmZoom(floor - 1, layer, 0);
  if (floor < MAX_ZOOM) warmZoom(floor + 1, layer, 0);
  if (nextLayer && nextLayer !== layer) warmZoom(zoom, nextLayer, 1);
}