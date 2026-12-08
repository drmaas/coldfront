import { describe, expect, it } from "vitest";
import {
  airArchiveHourFromKey,
  airArchiveHourLabel,
  airArchiveKey,
  airArchivePrefix,
  airArchiveStamp,
  listAirArchiveHours,
  parseAirArchiveHour,
  type AirArchiveBucket,
} from "./airArchive";

const HOUR = Date.UTC(2026, 11, 8, 14) / 1000;

describe("air archive keys", () => {
  it("stamps an hour and builds a pollutant-keyed object key", () => {
    expect(airArchiveStamp(HOUR)).toBe("2026120814");
    expect(airArchiveKey("combined", HOUR)).toBe("frames/combined/2026120814");
    expect(airArchiveKey("pm25", HOUR)).toBe("frames/pm25/2026120814");
    expect(airArchivePrefix("ozone")).toBe("frames/ozone/");
  });

  it("floors a mid-hour epoch second to the hour", () => {
    expect(airArchiveStamp(HOUR + 1_799)).toBe("2026120814");
  });

  it("parses a stamp back to the same hour", () => {
    expect(parseAirArchiveHour("2026120814")).toBe(HOUR);
    expect(airArchiveHourFromKey("frames/combined/2026120814")).toBe(HOUR);
  });

  it("rejects stamps that are not real UTC hours", () => {
    for (const raw of [
      null,
      "",
      "202612081",
      "20261208145",
      "2026130814",
      "2026123214",
      "2026120824",
      "2026-12-08",
      "aaaaaaaaaa",
    ]) {
      expect(parseAirArchiveHour(raw)).toBeNull();
    }
    expect(airArchiveHourFromKey("frames/combined/latest")).toBeNull();
    expect(airArchiveHourFromKey("other/combined/2026120814")).toBeNull();
  });

  it("labels an hour with its date so a week of hours stays readable", () => {
    expect(airArchiveHourLabel(HOUR)).toBe("Dec 8, 14:00 UTC");
    expect(airArchiveHourLabel(Date.UTC(2026, 0, 2, 3) / 1000)).toBe("Jan 2, 03:00 UTC");
  });
});

function bucket(keys: string[]): AirArchiveBucket {
  return {
    head: async () => null,
    get: async () => null,
    put: async () => undefined,
    delete: async () => undefined,
    list: async (options) => {
      const prefix = options?.prefix ?? "";
      return { objects: keys.filter((key) => key.startsWith(prefix)).map((key) => ({ key })) };
    },
  };
}

describe("listAirArchiveHours", () => {
  it("returns one sorted list for the requested layer only", async () => {
    const store = bucket([
      airArchiveKey("combined", HOUR),
      airArchiveKey("combined", HOUR - 7_200),
      airArchiveKey("combined", HOUR - 3_600),
      airArchiveKey("pm25", HOUR - 10_800),
      `${airArchivePrefix("combined")}latest`,
    ]);
    expect(await listAirArchiveHours(store, "combined")).toEqual([
      Date.UTC(2026, 11, 8, 12) / 1000,
      Date.UTC(2026, 11, 8, 13) / 1000,
      Date.UTC(2026, 11, 8, 14) / 1000,
    ]);
    expect(await listAirArchiveHours(store, "pm25")).toEqual([Date.UTC(2026, 11, 8, 11) / 1000]);
  });

  it("follows list cursors and de-duplicates an hour listed twice", async () => {
    const pages = [
      { objects: [{ key: airArchiveKey("combined", HOUR - 3_600) }], truncated: true, cursor: "next" },
      {
        objects: [
          { key: airArchiveKey("combined", HOUR) },
          { key: airArchiveKey("combined", HOUR - 3_600) },
        ],
        truncated: false,
      },
    ];
    let page = 0;
    const store: AirArchiveBucket = {
      ...bucket([]),
      list: async () => pages[page++] ?? { objects: [] },
    };
    expect(await listAirArchiveHours(store, "combined")).toEqual([
      Date.UTC(2026, 11, 8, 13) / 1000,
      Date.UTC(2026, 11, 8, 14) / 1000,
    ]);
  });

  it("returns an empty list when the bucket fails", async () => {
    const store: AirArchiveBucket = {
      ...bucket([]),
      list: async () => {
        throw new Error("bucket unavailable");
      },
    };
    expect(await listAirArchiveHours(store, "combined")).toEqual([]);
  });
});
