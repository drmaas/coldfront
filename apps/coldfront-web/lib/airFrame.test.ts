import { describe, expect, it } from "vitest";
import {
  airFrameHourLabel,
  AIR_FRAME_HEADER_BYTES,
  AIR_FRAME_MAGIC,
  AIR_FRAME_VERSION,
  aqiForBucket,
  buildAirFrame,
  decodeAirFrame,
  encodeAirFrame,
  readAirFrame,
  type AirFrame,
} from "./airFrame";
import { buildTestGrib2 } from "./grib2TestGrid";

async function gzip(input: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function frame(overrides: Partial<AirFrame> = {}): AirFrame {
  return {
    width: 3,
    height: 2,
    west: -93.5,
    south: 43.5,
    east: -91.5,
    north: 45.5,
    aqiMax: 255,
    hourSec: Date.UTC(2026, 11, 7, 14) / 1000,
    cells: new Uint8Array([0, 1, 50, 120, 200, 255]),
    ...overrides,
  };
}

describe("airFrame", () => {
  it("round-trips through the header and payload", () => {
    const original = frame();
    const bytes = encodeAirFrame(original);
    expect(bytes.byteLength).toBe(AIR_FRAME_HEADER_BYTES + original.cells.length);
    const parsed = decodeAirFrame(bytes);
    expect(parsed.width).toBe(3);
    expect(parsed.height).toBe(2);
    expect(parsed.west).toBeCloseTo(-93.5, 4);
    expect(parsed.north).toBeCloseTo(45.5, 4);
    expect(parsed.aqiMax).toBe(255);
    expect(parsed.hourSec).toBe(original.hourSec);
    expect([...parsed.cells]).toEqual([...original.cells]);
  });

  it("keeps buckets exact while the field fits the legend", () => {
    const built = buildAirFrame(
      buildTestGrib2({
        ni: 2,
        nj: 1,
        la1: 45,
        lo1: -93,
        di: 1,
        dj: 1,
        values: [50, 120],
        hour: 14,
      }),
      1,
    );
    expect(built.aqiMax).toBe(255);
    expect([...built.cells]).toEqual([50, 120]);
    expect(aqiForBucket(120, built.aqiMax)).toBe(120);
  });

  it("rescales buckets when a cell is above 255", () => {
    const built = buildAirFrame(
      buildTestGrib2({
        ni: 2,
        nj: 1,
        la1: 45,
        lo1: -93,
        di: 1,
        dj: 1,
        values: [60, 400],
        bits: 16,
      }),
      1,
    );
    expect(built.aqiMax).toBe(400);
    expect(built.cells[1]).toBe(255);
    expect(aqiForBucket(built.cells[1], built.aqiMax)).toBe(400);
    expect(aqiForBucket(built.cells[0], built.aqiMax)).toBe(60);
  });

  it("stamps the frame with the GRIB2 hour", () => {
    const built = buildAirFrame(
      buildTestGrib2({
        ni: 1,
        nj: 1,
        la1: 45,
        lo1: -93,
        di: 1,
        dj: 1,
        values: [12],
        year: 2026,
        month: 12,
        day: 7,
        hour: 14,
      }),
    );
    expect(built.hourSec).toBe(Date.UTC(2026, 11, 7, 14) / 1000);
    expect(airFrameHourLabel(built.hourSec)).toBe("14:00 UTC");
  });

  it("rejects a frame with the wrong magic, version, or size", () => {
    const bytes = encodeAirFrame(frame());
    const badMagic = bytes.slice();
    badMagic[0] = 0;
    expect(() => decodeAirFrame(badMagic)).toThrow();

    const badVersion = bytes.slice();
    badVersion[4] = AIR_FRAME_VERSION + 1;
    expect(() => decodeAirFrame(badVersion)).toThrow();

    expect(() => decodeAirFrame(bytes.subarray(0, AIR_FRAME_HEADER_BYTES - 1))).toThrow();
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe(AIR_FRAME_MAGIC);
  });

  it("reads a body whether it arrives plain, gzipped, or double-gzipped", async () => {
    const bytes = encodeAirFrame(frame());
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const once = await gzip(copy);
    const twice = await gzip(once);
    expect(new Uint8Array(once)[0]).toBe(0x1f);
    expect(new Uint8Array(twice)[0]).toBe(0x1f);
    for (const body of [copy, once, twice]) {
      expect([...(await readAirFrame(body)).cells]).toEqual([...frame().cells]);
    }
  });

  it("labels midnight as 00:00 UTC", () => {
    expect(airFrameHourLabel(Date.UTC(2026, 11, 7, 0) / 1000)).toBe("00:00 UTC");
  });
});
