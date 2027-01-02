/** SPDX-License-Identifier: GPL-3.0-only */

import {
  LIVE_TILE_MARGIN,
  TILE_SIZE,
  iemTileRetryUrl,
  iemTileUrl,
  mapBackgroundCss,
  tileFallbacks,
  webMapTilePath,
} from "../lib/domain";
import { MAX_ZOOM, MIN_ZOOM, TILE, readView, type View } from "./radarCamera";
import { denoiseRadar } from "./radarRelief";

/** Basemap decode promises only (radar denoise loads images without this map). */
const basemapImageCache = new Map<string, Promise<HTMLImageElement | null>>();
const resolvedImages = new Map<string, HTMLImageElement>();
const BASEMAP_CAP = 512;
const DENOISE_CAP = 1024;
const denoiseCache = new Map<string, HTMLCanvasElement>();

const DENOISE_CONCURRENCY = 4;
const LIVE_FETCH_BATCH = 24;
const LIVE_FETCH_RETRY_MS = 120;

type DenoiseJob = {
  url: string;
  priority: number;
  resolve: (canvas: HTMLCanvasElement | null) => void;
};

let denoiseInflight = 0;
const denoiseQueue: DenoiseJob[] = [];
const inflightUrls = new Set<string>();
let gesturing = false;
let liveFetchRetryTimer = 0;

/** Pause new denoise jobs while gesturing so pan/zoom stay responsive. */
export function setRadarTileGesturing(active: boolean) {
  gesturing = active;
  if (!active) {
    pumpDenoiseQueue();
  }
}

export type TileKind = "base" | "radar";

/**
 * Light stage fill that radar pixels blend onto.
 *
 * A translucent echo over a dark basemap reads darker than the same echo in
 * light mode, so echoes resolve against this fixed fill instead.
 */
const OVERLAY_BASE = (() => {
  const hex = mapBackgroundCss(false);
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ] as const;
})();

/** Flattened copies, keyed by the decoded radar canvas they came from. */
const flatOverlayCache = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();

/**
 * Resolve radar pixels against the light stage fill.
 *
 * Wet pixels come out opaque, so the basemap under them cannot tint them.
 * Clear pixels stay transparent, so the basemap still shows through.
 */
export function flattenOverlayPixels(image: ImageData): void {
  const data = image.data;
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3] ?? 0;
    if (alpha === 0 || alpha === 255) continue;
    const under = 255 - alpha;
    data[offset] = Math.round(((data[offset] ?? 0) * alpha + OVERLAY_BASE[0] * under) / 255);
    data[offset + 1] = Math.round(
      ((data[offset + 1] ?? 0) * alpha + OVERLAY_BASE[1] * under) / 255,
    );
    data[offset + 2] = Math.round(
      ((data[offset + 2] ?? 0) * alpha + OVERLAY_BASE[2] * under) / 255,
    );
    data[offset + 3] = 255;
  }
}

/**
 * Build the opaque copy of a decoded radar tile off the paint path.
 *
 * `pixels` is scratch data from decoding; the raw canvas already holds its own
 * copy, so flattening `pixels` in place keeps raw bytes for Relief sampling.
 */
function cacheFlattenedOverlay(source: HTMLCanvasElement, pixels: ImageData): void {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  flattenOverlayPixels(pixels);
  context.putImageData(pixels, 0, 0);
  flatOverlayCache.set(source, canvas);
}

/** Opaque copy of a decoded radar tile; the source stays raw for Relief sampling. */
function flattenOverlaySource(source: CanvasImageSource): CanvasImageSource {
  if (!(source instanceof HTMLCanvasElement)) return source;
  return flatOverlayCache.get(source) ?? source;
}

export interface PlacedTile {
  source: CanvasImageSource | null;
  /** Destination in view CSS tile space (pre-scale). */
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  /** Source rect inside the tile image (0..256). */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  kind: TileKind;
  url: string;
}

function touchBasemap(url: string, image: HTMLImageElement): void {
  resolvedImages.delete(url);
  resolvedImages.set(url, image);
  while (resolvedImages.size > BASEMAP_CAP) {
    const oldest = resolvedImages.keys().next().value;
    if (oldest === undefined) break;
    resolvedImages.delete(oldest);
  }
}

function loadImageBytes(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    if (!url.startsWith("/")) image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

/** Basemap tiles: promise cache + LRU for sync paint peeks. */
export function loadImage(url: string): Promise<HTMLImageElement | null> {
  const hit = resolvedImages.get(url);
  if (hit) {
    touchBasemap(url, hit);
    return Promise.resolve(hit);
  }
  const cached = basemapImageCache.get(url);
  if (cached) {
    return cached.then((image) => {
      if (image) touchBasemap(url, image);
      return image;
    });
  }
  const pending = loadImageBytes(url).then((image) => {
    if (!image) {
      basemapImageCache.delete(url);
      resolvedImages.delete(url);
      return null;
    }
    touchBasemap(url, image);
    return image;
  });
  basemapImageCache.set(url, pending);
  return pending;
}

const RADAR_TILE_ATTEMPTS = 2;

/**
 * Radar source decode only — does not enter the basemap LRU.
 *
 * IEM's edge can cache a 422 response for a fresh archive tile. Retry once
 * with a unique query token to bypass the cached failure.
 */
async function loadRadarSourceImage(url: string): Promise<HTMLImageElement | null> {
  for (let attempt = 0; attempt < RADAR_TILE_ATTEMPTS; attempt += 1) {
    const attemptUrl = attempt === 0 ? url : iemTileRetryUrl(url, Date.now());
    const image = await loadImageBytes(attemptUrl);
    if (image) return image;
  }
  return null;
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

async function decodeAndDenoise(url: string): Promise<HTMLCanvasElement | null> {
  const image = await loadRadarSourceImage(url);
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
  cacheFlattenedOverlay(canvas, pixels);
  touchDenoise(url, canvas);
  return canvas;
}

function enqueueDenoise(url: string, priority: number): Promise<HTMLCanvasElement | null> {
  const hit = peekDenoisedRadar(url);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    denoiseQueue.push({ url, priority, resolve });
  });
}

function pumpDenoiseQueue() {
  if (gesturing) return;
  denoiseQueue.sort((left, right) => right.priority - left.priority);
  while (denoiseInflight < DENOISE_CONCURRENCY && denoiseQueue.length > 0) {
    const job = denoiseQueue.shift();
    if (!job) break;
    if (peekDenoisedRadar(job.url)) {
      job.resolve(peekDenoisedRadar(job.url));
      continue;
    }
    if (gesturing) {
      denoiseQueue.unshift(job);
      return;
    }
    denoiseInflight += 1;
    void decodeAndDenoise(job.url)
      .then((canvas) => job.resolve(canvas))
      .finally(() => {
        denoiseInflight -= 1;
        pumpDenoiseQueue();
      });
  }
}

/** Decode and denoise a 256px radar tile once; later paints blit the cached canvas. */
export function loadDenoisedRadar(url: string, priority = 0): Promise<HTMLCanvasElement | null> {
  const pending = enqueueDenoise(url, priority);
  pumpDenoiseQueue();
  return pending;
}

/** Sync peek — null when not decoded yet (paint holes, then refetch). */
export function peekDenoisedRadar(url: string): HTMLCanvasElement | null {
  const hit = denoiseCache.get(url);
  if (!hit) return null;
  touchDenoise(url, hit);
  return hit;
}

export function peekResolvedImage(url: string): HTMLImageElement | null {
  const hit = resolvedImages.get(url);
  if (hit) {
    touchBasemap(url, hit);
    return hit;
  }
  // Rehydrate from an in-flight or completed promise without a second network hit.
  const pending = basemapImageCache.get(url);
  if (!pending) return null;
  void pending.then((image) => {
    if (image) touchBasemap(url, image);
  });
  return null;
}

function peekSource(url: string, kind: TileKind): CanvasImageSource | null {
  return kind === "radar" ? peekDenoisedRadar(url) : peekResolvedImage(url);
}

const TILE_URL_CACHE_CAP = 8192;
const tileUrlCache = new Map<string, Map<number, string>>();
let tileUrlCacheSize = 0;

function tileUrlKey(
  kind: TileKind,
  zoom: number,
  x: number,
  y: number,
  dark: boolean,
): number {
  // MAX_ZOOM is 11, so x and y stay below 4096.
  return ((((y * 4096 + x) * 32 + zoom) * 2 + (dark ? 1 : 0)) * 2) + (kind === "radar" ? 1 : 0);
}

function tileUrl(
  kind: TileKind,
  zoom: number,
  x: number,
  y: number,
  layer: string,
  dark: boolean,
): string {
  const bucketKey = kind === "radar" ? layer : "";
  const key = tileUrlKey(kind, zoom, x, y, dark);
  const hit = tileUrlCache.get(bucketKey)?.get(key);
  if (hit !== undefined) return hit;
  const url = kind === "radar" ? iemTileUrl(layer, zoom, x, y) : webMapTilePath(zoom, x, y, dark);
  if (tileUrlCacheSize >= TILE_URL_CACHE_CAP) {
    const oldestBucketKey = tileUrlCache.keys().next().value;
    const oldestBucket =
      oldestBucketKey === undefined ? undefined : tileUrlCache.get(oldestBucketKey);
    const oldestKey = oldestBucket?.keys().next().value;
    if (oldestBucket && oldestKey !== undefined) {
      oldestBucket.delete(oldestKey);
      tileUrlCacheSize -= 1;
      if (oldestBucket.size === 0) tileUrlCache.delete(oldestBucketKey as string);
    }
  }
  // Eviction can drop this bucket when it was the oldest and became empty.
  let bucket = tileUrlCache.get(bucketKey);
  if (!bucket) {
    bucket = new Map<number, string>();
    tileUrlCache.set(bucketKey, bucket);
  }
  bucket.set(key, url);
  tileUrlCacheSize += 1;
  return url;
}

export function forEachTileUrl(
  view: View,
  withBasemap: boolean,
  layer: string,
  emit: (url: string, x: number, y: number, kind: TileKind) => void,
  margin = 0,
  dark = false,
  includeRadar = true,
): void {
  const x0 = Math.floor(view.left) - margin;
  const y0 = Math.floor(view.top) - margin;
  const x1 = Math.floor(view.left + view.viewWidth / TILE) + margin;
  const y1 = Math.floor(view.top + view.viewHeight / TILE) + margin;
  const limit = 2 ** view.tileZoom;
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      if (x < 0 || y < 0 || x >= limit || y >= limit) continue;
      if (withBasemap) emit(tileUrl("base", view.tileZoom, x, y, layer, dark), x, y, "base");
      if (includeRadar) emit(tileUrl("radar", view.tileZoom, x, y, layer, dark), x, y, "radar");
    }
  }
}

export function tileScreenPos(view: View, x: number, y: number): { dx: number; dy: number } {
  return { dx: (x - view.left) * TILE, dy: (y - view.top) * TILE };
}

/**
 * Pixel size of a decoded tile image. MapTiler's default (no `256/` path) is
 * 512×512; IEM and explicit-256 MapTiler tiles are 256×256. Placement math is
 * authored in 256-space (`TILE_SIZE`), so callers scale source rects by this.
 */
export function tileSourceSize(source: CanvasImageSource): { width: number; height: number } {
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    const width = source.naturalWidth || source.width;
    const height = source.naturalHeight || source.height;
    return { width: width || TILE_SIZE, height: height || TILE_SIZE };
  }
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
    return { width: source.width || TILE_SIZE, height: source.height || TILE_SIZE };
  }
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) {
    return { width: source.width || TILE_SIZE, height: source.height || TILE_SIZE };
  }
  if (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas) {
    return { width: source.width || TILE_SIZE, height: source.height || TILE_SIZE };
  }
  return { width: TILE_SIZE, height: TILE_SIZE };
}

/** Map a 256-space sample rect onto the real bitmap (handles 512 MapTiler tiles). */
export function scaleTileSourceRect(
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  sourceWidth: number,
  sourceHeight: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const xScale = sourceWidth / TILE_SIZE;
  const yScale = sourceHeight / TILE_SIZE;
  return {
    sx: srcX * xScale,
    sy: srcY * yScale,
    sw: srcW * xScale,
    sh: srcH * yScale,
  };
}

function placeExact(
  view: View,
  x: number,
  y: number,
  kind: TileKind,
  layer: string,
  dark: boolean,
): PlacedTile | null {
  const url = tileUrl(kind, view.tileZoom, x, y, layer, dark);
  const source = peekSource(url, kind);
  if (!source) return null;
  const { dx, dy } = tileScreenPos(view, x, y);
  const { width, height } = tileSourceSize(source);
  const src = scaleTileSourceRect(0, 0, TILE_SIZE, TILE_SIZE, width, height);
  return {
    source,
    dx,
    dy,
    dw: TILE,
    dh: TILE,
    sx: src.sx,
    sy: src.sy,
    sw: src.sw,
    sh: src.sh,
    kind,
    url,
  };
}

function placeFallbackSlot(
  view: View,
  x: number,
  y: number,
  kind: TileKind,
  layer: string,
  dark: boolean,
  fb: ReturnType<typeof tileFallbacks>[number],
): PlacedTile | null {
  const url = tileUrl(kind, fb.zoom, fb.x, fb.y, layer, dark);
  const source = peekSource(url, kind);
  if (!source) return null;
  const { dx, dy } = tileScreenPos(view, x, y);
  const scale = TILE / TILE_SIZE;
  const { width, height } = tileSourceSize(source);
  const src = scaleTileSourceRect(fb.srcX, fb.srcY, fb.srcW, fb.srcH, width, height);
  return {
    source,
    dx: dx + fb.destX * scale,
    dy: dy + fb.destY * scale,
    dw: fb.destW * scale,
    dh: fb.destH * scale,
    sx: src.sx,
    sy: src.sy,
    sw: src.sw,
    sh: src.sh,
    kind,
    url,
  };
}

/** Resolve one map tile: exact hit, else first ancestor, else available children. */
export function resolveTilePlacements(
  view: View,
  x: number,
  y: number,
  kind: TileKind,
  layer: string,
  allowFallbacks = true,
  dark = false,
): PlacedTile[] {
  const exact = placeExact(view, x, y, kind, layer, dark);
  if (exact) return [exact];
  if (!allowFallbacks) return [];
  const fallbacks = tileFallbacks(view.tileZoom, x, y);
  for (const fb of fallbacks) {
    if (fb.zoom >= view.tileZoom) continue;
    const placed = placeFallbackSlot(view, x, y, kind, layer, dark, fb);
    if (placed) return [placed];
  }
  const children: PlacedTile[] = [];
  for (const fb of fallbacks) {
    if (fb.zoom <= view.tileZoom) continue;
    const placed = placeFallbackSlot(view, x, y, kind, layer, dark, fb);
    if (placed) children.push(placed);
  }
  return children;
}

export interface PlaceCachedTilesOptions {
  /** When false, radar slots use exact tiles only (no parent/child zoom fill). */
  radarFallbacks?: boolean;
  /** Request MapTiler `dataviz-v4-dark` tiles when true. */
  dark?: boolean;
  /** When false, skip radar placements (basemap-only views). */
  includeRadar?: boolean;
}

/** Place whatever is already decoded; radar may omit zoom fallbacks when pending. */
export function placeCachedTiles(
  view: View,
  withBasemap: boolean,
  layer: string,
  options?: PlaceCachedTilesOptions,
): PlacedTile[] {
  const radarFallbacks = options?.radarFallbacks ?? true;
  const dark = options?.dark ?? false;
  const includeRadar = options?.includeRadar ?? true;
  const placed: PlacedTile[] = [];
  const x0 = Math.floor(view.left);
  const y0 = Math.floor(view.top);
  const x1 = Math.floor(view.left + view.viewWidth / TILE);
  const y1 = Math.floor(view.top + view.viewHeight / TILE);
  const limit = 2 ** view.tileZoom;
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      if (x < 0 || y < 0 || x >= limit || y >= limit) continue;
      if (withBasemap) placed.push(...resolveTilePlacements(view, x, y, "base", layer, true, dark));
      if (includeRadar) {
        placed.push(...resolveTilePlacements(view, x, y, "radar", layer, radarFallbacks, dark));
      }
    }
  }
  return placed;
}

/**
 * Draw placed tiles into a 2D context already transformed to view CSS tile space.
 *
 * `flattenOverlay` blends radar pixels onto the light stage fill first, so a dark
 * basemap cannot tint them. Relief sampling keeps the raw tiles.
 */
export function drawPlacedTiles(
  context: CanvasRenderingContext2D,
  placed: PlacedTile[],
  kind: TileKind,
  flattenOverlay = false,
): boolean {
  let drew = false;
  for (const tile of placed) {
    if (tile.kind !== kind || !tile.source) continue;
    const source =
      flattenOverlay && tile.kind === "radar" ? flattenOverlaySource(tile.source) : tile.source;
    context.drawImage(
      source,
      tile.sx,
      tile.sy,
      tile.sw,
      tile.sh,
      tile.dx,
      tile.dy,
      tile.dw,
      tile.dh,
    );
    drew = true;
  }
  return drew;
}

/** Fetch every missing tile for this view; denoise radar into the LRU. */
export async function fetchViewTiles(
  view: View,
  withBasemap: boolean,
  layer: string,
  radarPriority = 0,
  margin = 0,
  dark = false,
  includeRadar = true,
): Promise<void> {
  const radarWaits: Promise<HTMLCanvasElement | null>[] = [];
  const baseWaits: Promise<HTMLImageElement | null>[] = [];
  forEachTileUrl(
    view,
    withBasemap,
    layer,
    (url, _x, _y, kind) => {
      if (kind === "radar") {
        if (!peekDenoisedRadar(url)) radarWaits.push(enqueueDenoise(url, radarPriority));
        return;
      }
      if (!peekResolvedImage(url)) baseWaits.push(loadImage(url));
    },
    margin,
    dark,
    includeRadar,
  );
  pumpDenoiseQueue();
  await Promise.all([...radarWaits, ...baseWaits]);
}

/**
 * Kick off fetches for missing tiles around the live view. Resolves when the
 * batch is queued/started; call `onTile` as each decode lands so the stage can redraw.
 */
export function requestLiveTiles(
  view: View,
  withBasemap: boolean,
  layer: string,
  onTile: () => void,
  margin = LIVE_TILE_MARGIN,
  dark = false,
): void {
  const jobs: Array<{ url: string; kind: TileKind; priority: number }> = [];
  const x0 = Math.floor(view.left);
  const y0 = Math.floor(view.top);
  const x1 = Math.floor(view.left + view.viewWidth / TILE);
  const y1 = Math.floor(view.top + view.viewHeight / TILE);
  forEachTileUrl(
    view,
    withBasemap,
    layer,
    (url, x, y, kind) => {
      if (kind === "radar" ? peekDenoisedRadar(url) : peekResolvedImage(url)) return;
      if (inflightUrls.has(url)) return;
      const inside = x >= x0 && x <= x1 && y >= y0 && y <= y1;
      jobs.push({ url, kind, priority: inside ? 2 : 1 });
    },
    margin,
    dark,
  );
  jobs.sort((left, right) => right.priority - left.priority);
  const batch = jobs.slice(0, LIVE_FETCH_BATCH);
  const remaining = jobs.length > LIVE_FETCH_BATCH;
  for (const job of batch) {
    inflightUrls.add(job.url);
    const done = () => {
      inflightUrls.delete(job.url);
      onTile();
    };
    if (job.kind === "radar") {
      void loadDenoisedRadar(job.url, job.priority).finally(done);
    } else {
      void loadImage(job.url).finally(done);
    }
  }
  // Keep pumping after the throttle window so a quiet camera still fills margin tiles.
  if (remaining && typeof window !== "undefined") {
    window.clearTimeout(liveFetchRetryTimer);
    liveFetchRetryTimer = window.setTimeout(() => {
      liveFetchRetryTimer = 0;
      onTile();
    }, LIVE_FETCH_RETRY_MS);
  }
}

/** Mark an offset ready for playback only when the full viewport has radar tiles. */
export function offsetPlaybackReady(drewRadar: boolean, view: View, layer: string): boolean {
  return drewRadar && viewRadarReady(view, layer);
}

/** True when every radar tile URL for this view is already denoised. */
export function viewRadarReady(view: View, layer: string, margin = 0): boolean {
  let saw = false;
  let ready = true;
  forEachTileUrl(
    view,
    false,
    layer,
    (url, _x, _y, kind) => {
      if (kind !== "radar") return;
      saw = true;
      if (!peekDenoisedRadar(url)) ready = false;
    },
    margin,
  );
  return saw && ready;
}

/** Fetch radar tiles for many layers at the current view (lookback grow). */
export async function fetchRadarLayers(
  view: View,
  layers: string[],
  shownLayer?: string,
): Promise<void> {
  const unique = [...new Set(layers)].sort((left, right) => {
    const leftP = left === shownLayer ? 1 : 0;
    const rightP = right === shownLayer ? 1 : 0;
    return rightP - leftP;
  });
  const radarWaits: Promise<HTMLCanvasElement | null>[] = [];
  for (const layer of unique) {
    const priority = layer === shownLayer ? 1 : 0;
    forEachTileUrl(view, false, layer, (url, _x, _y, kind) => {
      if (kind === "radar" && !peekDenoisedRadar(url)) {
        radarWaits.push(enqueueDenoise(url, priority));
      }
    });
  }
  pumpDenoiseQueue();
  await Promise.all(radarWaits);
}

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
  dark = false,
): void {
  const floor = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.floor(zoom)));
  const warmZoom = (z: number, lyr: string, priority: number) => {
    const nv = readView(cssWidth, cssHeight, latitude, longitude, z, pan, devicePixelRatio);
    if (!nv) return;
    forEachTileUrl(
      nv,
      withBasemap,
      lyr,
      (url, _x, _y, kind) => {
        if (kind === "radar") void loadDenoisedRadar(url, priority);
        else void loadImage(url);
      },
      0,
      dark,
    );
  };
  if (floor > MIN_ZOOM) warmZoom(floor - 1, layer, 0);
  if (floor < MAX_ZOOM) warmZoom(floor + 1, layer, 0);
  if (nextLayer && nextLayer !== layer) warmZoom(zoom, nextLayer, 0);
}
