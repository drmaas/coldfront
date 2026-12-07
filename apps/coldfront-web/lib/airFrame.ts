/**
 * AirNow AQI heatmap frame: a tiny versioned header plus one byte per cell.
 *
 * The Worker decodes the national GRIB2 grid, downsamples it, and ships this
 * frame gzipped (about 33 KB). The browser only ever sees buckets, never the
 * 3 MB source file. The version byte leaves room for playback and pollutant
 * frames without breaking an older client.
 *
 * Web-only; not part of the Rust/TypeScript contract lock.
 */

import { decodeGrib2 } from "./grib2";

export const AIR_FRAME_MAGIC = "CFAF";
export const AIR_FRAME_VERSION = 1;
/** magic(4) + version(1) + width(2) + height(2) + bounds(16) + aqiMax(2) + hour(4). */
export const AIR_FRAME_HEADER_BYTES = 31;
/** Grid cells per output pixel. AirNow is about 2.5 km; this reads as about 10 km. */
export const AIR_FRAME_STRIDE = 4;
/** Buckets span one scale step each, and the scale never sits below the legend top. */
const AIR_FRAME_MIN_SCALE = 255;

export interface AirFrame {
  width: number;
  height: number;
  west: number;
  south: number;
  east: number;
  north: number;
  /** AQI at bucket 255. 255 when every value fits the legend as-is. */
  aqiMax: number;
  /** Data hour from the GRIB2 reference time, epoch seconds (start of the hour). */
  hourSec: number;
  /** One byte per cell, row 0 = north. 0 means no data at that cell. */
  cells: Uint8Array;
}

/** Decode AirNow's GRIB2 grid into a display frame. */
export function buildAirFrame(input: ArrayBuffer | Uint8Array, stride = AIR_FRAME_STRIDE): AirFrame {
  const grid = decodeGrib2(input, stride);
  let observed = 0;
  for (let index = 0; index < grid.cells.length; index += 1) {
    const value = grid.cells[index];
    if (value > observed) observed = value;
  }
  const aqiMax = Math.max(AIR_FRAME_MIN_SCALE, observed);
  const cells = new Uint8Array(grid.cells.length);
  for (let index = 0; index < cells.length; index += 1) {
    const value = grid.cells[index];
    if (value === 0) continue;
    const bucket = Math.round((value * 255) / aqiMax);
    cells[index] = Math.min(255, Math.max(1, bucket));
  }
  return {
    width: grid.width,
    height: grid.height,
    west: grid.west,
    south: grid.south,
    east: grid.east,
    north: grid.north,
    aqiMax,
    hourSec: Math.floor(grid.referenceTimeMs / 3_600_000) * 3_600,
    cells,
  };
}

/** AQI for one bucket. Exact while `aqiMax` is 255; about 2 AQI per step at 500. */
export function aqiForBucket(bucket: number, aqiMax: number): number {
  if (bucket <= 0) return 0;
  return Math.round((bucket * aqiMax) / 255);
}

/** `14:00 UTC` for the frame's data hour. */
export function airFrameHourLabel(hourSec: number): string {
  const hour = new Date(hourSec * 1000).getUTCHours();
  return `${String(hour).padStart(2, "0")}:00 UTC`;
}

/**
 * Read a frame body however many gzip layers it arrives with.
 * `/api/air-frame` sets `Content-Encoding: gzip`, but an intermediary may hand
 * the body over already decoded, or (as the local dev proxy does) compress the
 * already-gzipped body a second time. The gzip magic decides, not the header.
 */
export async function readAirFrame(input: ArrayBuffer): Promise<AirFrame> {
  let buffer = input;
  for (let layer = 0; layer < 2 && isGzip(buffer); layer += 1) {
    buffer = await gunzip(buffer);
  }
  return decodeAirFrame(buffer);
}

function isGzip(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 2) return false;
  const head = new Uint8Array(buffer, 0, 2);
  return head[0] === 0x1f && head[1] === 0x8b;
}

async function gunzip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export function encodeAirFrame(frame: AirFrame): Uint8Array {
  const bytes = new Uint8Array(AIR_FRAME_HEADER_BYTES + frame.cells.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = AIR_FRAME_MAGIC.charCodeAt(0);
  bytes[1] = AIR_FRAME_MAGIC.charCodeAt(1);
  bytes[2] = AIR_FRAME_MAGIC.charCodeAt(2);
  bytes[3] = AIR_FRAME_MAGIC.charCodeAt(3);
  bytes[4] = AIR_FRAME_VERSION;
  view.setUint16(5, frame.width);
  view.setUint16(7, frame.height);
  view.setFloat32(9, frame.west);
  view.setFloat32(13, frame.south);
  view.setFloat32(17, frame.east);
  view.setFloat32(21, frame.north);
  view.setUint16(25, frame.aqiMax);
  view.setUint32(27, frame.hourSec);
  bytes.set(frame.cells, AIR_FRAME_HEADER_BYTES);
  return bytes;
}

export function decodeAirFrame(input: ArrayBuffer | Uint8Array): AirFrame {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < AIR_FRAME_HEADER_BYTES) throw new Error("air frame is truncated");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== AIR_FRAME_MAGIC) throw new Error("air frame magic is wrong");
  if (bytes[4] !== AIR_FRAME_VERSION) throw new Error(`air frame version ${bytes[4]}`);
  const width = view.getUint16(5);
  const height = view.getUint16(7);
  const cells = bytes.subarray(AIR_FRAME_HEADER_BYTES);
  if (width < 1 || height < 1 || cells.length !== width * height) {
    throw new Error("air frame size does not match its header");
  }
  return {
    width,
    height,
    west: view.getFloat32(9),
    south: view.getFloat32(13),
    east: view.getFloat32(17),
    north: view.getFloat32(21),
    aqiMax: view.getUint16(25),
    hourSec: view.getUint32(27),
    cells,
  };
}
