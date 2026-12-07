import { describe, expect, it } from "vitest";
import {
  decodeGrib2,
  Grib2Error,
  Grib2UnsupportedError,
  GRIB2_MAX_MESSAGE_BYTES,
} from "./grib2";
import { buildTestGrib2 } from "./grib2TestGrid";

const base = {
  ni: 2,
  nj: 2,
  la1: 45,
  lo1: -93,
  di: 1,
  dj: 1,
};

describe("grib2", () => {
  it("decodes an 8-bit grid with no bitmap, north row first", () => {
    const grid = decodeGrib2(buildTestGrib2({ ...base, values: [1, 2, 3, 4] }));
    expect(grid.width).toBe(2);
    expect(grid.height).toBe(2);
    expect([...grid.cells]).toEqual([1, 2, 3, 4]);
    expect(grid.west).toBeCloseTo(-93.5, 5);
    expect(grid.east).toBeCloseTo(-91.5, 5);
    expect(grid.south).toBeCloseTo(43.5, 5);
    expect(grid.north).toBeCloseTo(45.5, 5);
  });

  it("puts a south-to-north scan in the same place as a north-to-south one", () => {
    const northFirst = decodeGrib2(
      buildTestGrib2({ ...base, scanMode: 0, values: [1, 2, 3, 4] }),
    );
    const southFirst = decodeGrib2(
      buildTestGrib2({ ...base, scanMode: 64, la1: 44, values: [3, 4, 1, 2] }),
    );
    expect([...southFirst.cells]).toEqual([...northFirst.cells]);
    expect(southFirst.north).toBeCloseTo(northFirst.north, 5);
    expect(southFirst.south).toBeCloseTo(northFirst.south, 5);
    expect(southFirst.scanMode).toBe(64);
  });

  it("keeps a bitmap-masked cell empty", () => {
    const grid = decodeGrib2(buildTestGrib2({ ...base, values: [1, null, 3, 4] }));
    expect([...grid.cells]).toEqual([1, 0, 3, 4]);
  });

  it("applies the reference, binary, and decimal scale factors", () => {
    const grid = decodeGrib2(
      buildTestGrib2({
        ni: 2,
        nj: 1,
        la1: 45,
        lo1: -93,
        di: 1,
        dj: 1,
        reference: 10,
        binaryScale: 1,
        decimalScale: 1,
        values: [0, 5],
      }),
    );
    expect([...grid.cells]).toEqual([1, 2]);
  });

  it("reads the section 1 reference time and the section 4 forecast hour", () => {
    const grid = decodeGrib2(
      buildTestGrib2({
        ...base,
        values: [1, 2, 3, 4],
        year: 2026,
        month: 12,
        day: 7,
        hour: 14,
        forecastHour: 1,
      }),
    );
    expect(grid.referenceTimeMs).toBe(Date.UTC(2026, 11, 7, 14, 20));
    expect(grid.forecastHour).toBe(1);
  });

  it("downsamples with a stride and keeps the hottest cell in each block", () => {
    const values = Array.from({ length: 16 }, (_value, index) => index + 1);
    const grid = decodeGrib2(
      buildTestGrib2({ ni: 4, nj: 4, la1: 45, lo1: -93, di: 1, dj: 1, values }),
      2,
    );
    expect(grid.width).toBe(2);
    expect(grid.height).toBe(2);
    expect([...grid.cells]).toEqual([6, 8, 14, 16]);
  });

  it("rejects packing templates it cannot read", () => {
    expect(() =>
      decodeGrib2(buildTestGrib2({ ...base, values: [1, 2, 3, 4], dataTemplate: 40 })),
    ).toThrow(Grib2UnsupportedError);
  });

  it("rejects an alternating-row scan", () => {
    expect(() =>
      decodeGrib2(buildTestGrib2({ ...base, values: [1, 2, 3, 4], scanMode: 16 })),
    ).toThrow(Grib2UnsupportedError);
  });

  it("rejects bytes that are not a GRIB2 message", () => {
    expect(() => decodeGrib2(new Uint8Array(32))).toThrow(Grib2Error);
  });

  it("caps the upstream body below what the route accepts", () => {
    expect(GRIB2_MAX_MESSAGE_BYTES).toBeGreaterThan(3_090_718);
    expect(GRIB2_MAX_MESSAGE_BYTES).toBeLessThanOrEqual(6_000_000);
  });
});
