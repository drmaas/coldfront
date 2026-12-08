import { describe, expect, it } from "vitest";
import {
  airFrameHourLabel,
  airFrameKindLabel,
  airPollutantLabel,
  AIR_FRAME_HEADER_BYTES,
  AIR_FRAME_KINDS,
  AIR_FRAME_MAGIC,
  AIR_FRAME_V1_HEADER_BYTES,
  AIR_FRAME_V2_HEADER_BYTES,
  AIR_FRAME_VERSION,
  AIR_POLLUTANTS,
  aqiForBucket,
  buildAirFrame,
  decodeAirFrame,
  encodeAirFrame,
  isAirFrameKind,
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
    pollutant: "combined",
    kind: "current",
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
    expect(parsed.pollutant).toBe("combined");
    expect(parsed.kind).toBe("current");
    expect([...parsed.cells]).toEqual([...original.cells]);
  });

  it("keeps the pollutant and kind, and still reads v2 and v1 frames", () => {
    const ozone = frame({ pollutant: "ozone", kind: "daily-max" });
    const roundTripped = decodeAirFrame(encodeAirFrame(ozone));
    expect(roundTripped.pollutant).toBe("ozone");
    expect(roundTripped.kind).toBe("daily-max");

    // A v2 body has no kind byte; every v2 frame was an observed grid.
    const v3 = encodeAirFrame(frame({ pollutant: "pm10", kind: "forecast-today" }));
    const v2 = new Uint8Array(v3.byteLength - 1);
    v2.set(v3.subarray(0, AIR_FRAME_V2_HEADER_BYTES));
    v2.set(v3.subarray(AIR_FRAME_HEADER_BYTES), AIR_FRAME_V2_HEADER_BYTES);
    v2[4] = 2;
    const v2Frame = decodeAirFrame(v2);
    expect(v2Frame.pollutant).toBe("pm10");
    expect(v2Frame.kind).toBe("current");

    // A v1 body has neither byte and always means the combined observed grid.
    const v1 = new Uint8Array(v2.byteLength - 1);
    v1.set(v2.subarray(0, AIR_FRAME_V1_HEADER_BYTES));
    v1.set(v2.subarray(AIR_FRAME_V2_HEADER_BYTES), AIR_FRAME_V1_HEADER_BYTES);
    v1[4] = 1;
    const parsed = decodeAirFrame(v1);
    expect(parsed.pollutant).toBe("combined");
    expect(parsed.kind).toBe("current");
    expect(parsed.width).toBe(frame().width);
    expect([...parsed.cells]).toEqual([...frame().cells]);
  });

  it("labels every grid kind", () => {
    expect(AIR_FRAME_KINDS).toEqual([
      "current",
      "forecast-today",
      "forecast-tomorrow",
      "daily-max",
    ]);
    expect(airFrameKindLabel("current")).toBe("Now");
    expect(airFrameKindLabel("forecast-today")).toBe("Forecast today");
    expect(airFrameKindLabel("forecast-tomorrow")).toBe("Forecast tomorrow");
    expect(airFrameKindLabel("daily-max")).toBe("Daily max");
    expect(isAirFrameKind("daily-max")).toBe(true);
    expect(isAirFrameKind("forecast-yesterday")).toBe(false);
    for (const kind of AIR_FRAME_KINDS) {
      expect(decodeAirFrame(encodeAirFrame(frame({ kind }))).kind).toBe(kind);
    }
  });

  it("rejects a frame whose pollutant or kind code is not known", () => {
    const bytes = encodeAirFrame(frame());
    bytes[31] = 0;
    expect(() => decodeAirFrame(bytes)).toThrow();
    const badKind = encodeAirFrame(frame());
    badKind[32] = 0;
    expect(() => decodeAirFrame(badKind)).toThrow();
    expect(airPollutantLabel("combined")).toBe("Combined");
    expect(airPollutantLabel("pm25")).toBe("PM2.5");
    expect(AIR_POLLUTANTS).toEqual(["combined", "pm25", "ozone", "pm10"]);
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
