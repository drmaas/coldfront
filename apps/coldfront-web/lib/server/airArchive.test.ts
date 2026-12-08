import { afterEach, describe, expect, it, vi } from "vitest";
import { airArchiveKey, type AirArchiveBucket } from "../airArchive";
import { buildTestGrib2 } from "../grib2TestGrid";
import { archiveAirFrame, pruneAirArchive } from "./airArchive";

const HOUR = Date.UTC(2026, 11, 8, 14) / 1000;

function grib(hour: number): ArrayBuffer {
  return buildTestGrib2({
    ni: 8,
    nj: 8,
    la1: 45,
    lo1: -93,
    di: 1,
    dj: 1,
    values: Array.from({ length: 64 }, (_value, index) => index + 1),
    day: 8,
    hour,
  });
}

interface MemoryBucket extends AirArchiveBucket {
  store: Map<string, Uint8Array>;
}

function memoryBucket(keys: string[] = []): MemoryBucket {
  const store = new Map<string, Uint8Array>();
  for (const key of keys) store.set(key, new Uint8Array([0x1f, 0x8b]));
  return {
    store,
    head: async (key) => (store.has(key) ? {} : null),
    get: async (key) => {
      const value = store.get(key);
      return value ? { arrayBuffer: async () => value.buffer.slice(0) as ArrayBuffer } : null;
    },
    put: async (key, value) => {
      store.set(key, value instanceof Uint8Array ? value : new Uint8Array(value));
    },
    delete: async (key) => {
      for (const name of Array.isArray(key) ? key : [key]) store.delete(name);
    },
    list: async (options) => {
      const prefix = options?.prefix ?? "";
      return {
        objects: [...store.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key })),
      };
    },
  };
}

describe("archiveAirFrame", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("writes the frame's own hour as a gzipped object", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(grib(14), { status: 200 }))),
    );
    const bucket = memoryBucket();
    const result = await archiveAirFrame(bucket, new Date("2026-12-08T15:29:00Z"));
    const key = airArchiveKey("combined", HOUR);
    expect(result).toEqual({ key, written: true, pruned: 0 });
    expect([...bucket.store.keys()]).toEqual([key]);
    const stored = bucket.store.get(key)!;
    expect([stored[0], stored[1]]).toEqual([0x1f, 0x8b]);
  });

  it("skips the upstream read when the hour is already archived", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const bucket = memoryBucket([airArchiveKey("combined", HOUR)]);
    const result = await archiveAirFrame(bucket, new Date("2026-12-08T15:29:00Z"));
    expect(result.written).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips the upstream read when only the previous hour is stored", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // At 15:29Z the cron predicts 14:00Z, but AirNow can still be publishing
    // 13:00Z data. A stored 13:00Z means the data hour has not advanced.
    const previous = airArchiveKey("combined", HOUR - 3_600);
    const bucket = memoryBucket([previous]);
    const result = await archiveAirFrame(bucket, new Date("2026-12-08T15:29:00Z"));
    expect(result).toEqual({ key: previous, written: false, pruned: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prunes hours older than the retention window and keeps the rest", async () => {
    const old = airArchiveKey("combined", HOUR - 8 * 86_400);
    const edge = airArchiveKey("combined", HOUR - 7 * 86_400);
    const fresh = airArchiveKey("combined", HOUR);
    const bucket = memoryBucket([old, edge, fresh]);
    expect(await pruneAirArchive(bucket, HOUR)).toBe(1);
    expect([...bucket.store.keys()].sort()).toEqual([edge, fresh].sort());
  });
});
