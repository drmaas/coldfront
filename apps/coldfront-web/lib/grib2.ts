/**
 * Minimal GRIB2 reader for AirNow's national AQI grid.
 *
 * Supports grid definition template 3.0 and data representation template 0
 * (simple packing) with an optional bitmap. AirNow publishes 3700×1778 at about
 * 2.5 km, 8-bit, with no reference/binary/decimal scaling, so the packed bytes
 * are the values. Anything else throws `Grib2UnsupportedError` and the route
 * degrades instead of painting garbage.
 *
 * The grid is downsampled in the same pass that reads the packed values: each
 * output pixel keeps the largest raw value of its `stride × stride` block, so a
 * hot cell is never averaged away and no full-grid float array is allocated.
 *
 * Web-only; not part of the Rust/TypeScript contract lock.
 */

/** Largest upstream body the route will accept (the live file is about 3.1 MB). */
export const GRIB2_MAX_MESSAGE_BYTES = 6_000_000;

const MICRO = 1e6;

export class Grib2Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Grib2Error";
  }
}

export class Grib2UnsupportedError extends Grib2Error {
  constructor(message: string) {
    super(message);
    this.name = "Grib2UnsupportedError";
  }
}

export interface Grib2Grid {
  ni: number;
  nj: number;
  /** Section 1 reference time (UTC), milliseconds since the epoch. */
  referenceTimeMs: number;
  /** Section 4 forecast time in hours after the reference time. */
  forecastHour: number;
  scanMode: number;
  /** Output size after the stride. */
  width: number;
  height: number;
  /** Output pixel edges in degrees (pixel centres sit half a cell inside). */
  west: number;
  south: number;
  east: number;
  north: number;
  /** Rounded AQI per output pixel, row 0 = north. 0 marks no data. */
  cells: Uint16Array;
}

interface GridDefinition {
  ni: number;
  nj: number;
  la1: number;
  lo1: number;
  di: number;
  dj: number;
  scanMode: number;
}

interface Packing {
  reference: number;
  binaryScale: number;
  decimalScale: number;
  bits: number;
}

/** Decode one GRIB2 message into a strided AQI grid. */
export function decodeGrib2(input: ArrayBuffer | Uint8Array, stride = 1): Grib2Grid {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 16) throw new Grib2Error("truncated message");
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "GRIB") {
    throw new Grib2Error("missing GRIB magic");
  }
  if (bytes[7] !== 2) throw new Grib2UnsupportedError(`GRIB edition ${bytes[7]}`);

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declared = Number(view.getBigUint64(8));
  const end = declared > 0 && declared <= bytes.byteLength ? declared : bytes.byteLength;

  let referenceTimeMs: number | null = null;
  let grid: GridDefinition | null = null;
  let forecastHour = 0;
  let packing: Packing | null = null;
  let bitmap: Uint8Array | null = null;
  let packed: Uint8Array | null = null;

  let offset = 16;
  while (offset + 5 <= end) {
    const length = view.getUint32(offset);
    if (length < 5 || offset + length > end) throw new Grib2Error("truncated section");
    const number = bytes[offset + 4];
    if (number === 1) {
      referenceTimeMs = Date.UTC(
        view.getUint16(offset + 12),
        bytes[offset + 14] - 1,
        bytes[offset + 15],
        bytes[offset + 16],
        bytes[offset + 17],
        bytes[offset + 18],
      );
    } else if (number === 3) {
      const template = view.getUint16(offset + 12);
      if (template !== 0) throw new Grib2UnsupportedError(`grid template ${template}`);
      grid = {
        ni: view.getUint32(offset + 30),
        nj: view.getUint32(offset + 34),
        la1: view.getInt32(offset + 46) / MICRO,
        lo1: view.getInt32(offset + 50) / MICRO,
        di: view.getUint32(offset + 63) / MICRO,
        dj: view.getUint32(offset + 67) / MICRO,
        scanMode: bytes[offset + 71],
      };
      if (grid.ni < 1 || grid.nj < 1) throw new Grib2Error("empty grid");
    } else if (number === 4) {
      const template = view.getUint16(offset + 7);
      if (template !== 0 && template !== 8) {
        throw new Grib2UnsupportedError(`product template ${template}`);
      }
      const unit = bytes[offset + 17];
      const time = view.getInt32(offset + 18);
      if (unit === 1) forecastHour = time;
      else if (unit === 0) forecastHour = Math.round(time / 60);
      else if (unit === 2) forecastHour = time * 24;
    } else if (number === 5) {
      const template = view.getUint16(offset + 9);
      if (template !== 0) throw new Grib2UnsupportedError(`packing template ${template}`);
      packing = {
        reference: view.getFloat32(offset + 11),
        binaryScale: view.getInt16(offset + 15),
        decimalScale: view.getInt16(offset + 17),
        bits: bytes[offset + 19],
      };
    } else if (number === 6) {
      const indicator = bytes[offset + 5];
      if (indicator === 0) bitmap = bytes.subarray(offset + 6, offset + length);
      else if (indicator !== 255) {
        throw new Grib2UnsupportedError(`bitmap indicator ${indicator}`);
      }
    } else if (number === 7) {
      packed = bytes.subarray(offset + 5, offset + length);
      offset += length;
      break;
    }
    offset += length;
  }

  if (referenceTimeMs === null) throw new Grib2Error("missing section 1");
  if (!grid) throw new Grib2Error("missing section 3");
  if (!packing) throw new Grib2Error("missing section 5");
  if (!packed) throw new Grib2Error("missing section 7");
  if ((grid.scanMode & 0x10) !== 0) {
    throw new Grib2UnsupportedError("alternating row scan");
  }
  if ((grid.scanMode & 0x20) !== 0) {
    throw new Grib2UnsupportedError("column-major scan");
  }

  const { ni, nj } = grid;
  const columnStep = (grid.scanMode & 0x80) === 0 ? 1 : -1;
  const rowStep = (grid.scanMode & 0x40) === 0 ? -1 : 1;
  const width = Math.ceil(ni / stride);
  const height = Math.ceil(nj / stride);
  const blocks = new Uint32Array(width * height);
  const present = new Uint8Array(width * height);
  const fast =
    packing.bits === 8 &&
    packing.reference === 0 &&
    packing.binaryScale === 0 &&
    packing.decimalScale === 0;

  let bitPosition = 0;
  let packedIndex = 0;
  const total = ni * nj;
  for (let point = 0; point < total; point += 1) {
    if (bitmap && ((bitmap[point >> 3] ?? 0) >> (7 - (point & 7)) & 1) === 0) continue;
    let raw: number;
    if (fast) {
      raw = packed[packedIndex] ?? 0;
      packedIndex += 1;
    } else if (packing.bits === 0) {
      raw = 0;
    } else {
      raw = readPacked(packed, bitPosition, packing.bits);
      bitPosition += packing.bits;
    }
    const column = point % ni;
    const row = (point - column) / ni;
    const x = Math.floor((columnStep > 0 ? column : ni - 1 - column) / stride);
    const y = Math.floor((rowStep > 0 ? nj - 1 - row : row) / stride);
    const index = y * width + x;
    present[index] = 1;
    if (raw > blocks[index]) blocks[index] = raw;
  }

  const binary = Math.pow(2, packing.binaryScale);
  const decimal = Math.pow(10, packing.decimalScale);
  const cells = new Uint16Array(width * height);
  for (let index = 0; index < cells.length; index += 1) {
    if (present[index] === 0) continue;
    const value = Math.round((packing.reference + blocks[index] * binary) / decimal);
    cells[index] = Math.min(65535, Math.max(1, value));
  }

  const latitudeFirst = grid.la1;
  const latitudeLast = grid.la1 + rowStep * (nj - 1) * grid.dj;
  const longitudeFirst = grid.lo1;
  const longitudeLast = grid.lo1 + columnStep * (ni - 1) * grid.di;
  const longitudeSpan = Math.abs(longitudeLast - longitudeFirst);
  if (longitudeSpan > 180) throw new Grib2UnsupportedError("grid crosses the antimeridian");
  const west = normalizeLongitude(Math.min(longitudeFirst, longitudeLast) - grid.di / 2);
  const east = normalizeLongitude(Math.max(longitudeFirst, longitudeLast) + grid.di / 2);
  if (!(east > west)) throw new Grib2UnsupportedError("grid crosses the antimeridian");

  return {
    ni,
    nj,
    referenceTimeMs,
    forecastHour,
    scanMode: grid.scanMode,
    width,
    height,
    west,
    south: Math.min(latitudeFirst, latitudeLast) - grid.dj / 2,
    east,
    north: Math.max(latitudeFirst, latitudeLast) + grid.dj / 2,
    cells,
  };
}

/** MSB-first bit reader, used only for bit widths other than eight. */
function readPacked(data: Uint8Array, bitPosition: number, width: number): number {
  let value = 0;
  for (let step = 0; step < width; step += 1) {
    const position = bitPosition + step;
    const byte = data[position >> 3] ?? 0;
    value = value * 2 + ((byte >> (7 - (position & 7))) & 1);
  }
  return value;
}

function normalizeLongitude(value: number): number {
  let longitude = value;
  while (longitude >= 180) longitude -= 360;
  while (longitude < -180) longitude += 360;
  return longitude;
}
