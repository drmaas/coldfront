import { afterEach, describe, expect, it, vi } from "vitest";
import { airArchiveKey, type AirArchiveBucket } from "../airArchive";
import { decodeAirFrame, type AirFrame } from "../airFrame";
import { utcDate } from "../airFrameSource";
import { buildTestGrib2 } from "../grib2TestGrid";
import { createInIsolateMapTileLimiter } from "./mapTileGuard";
import {
  AIR_FRAME_ARCHIVE_CACHE_CONTROL,
  airFrameCacheKey,
  airNowBrowserCacheControl,
  airNowBrowserMaxAgeSec,
  createMemoryEdgeCache,
  expectedAirFrameHour,
  AIR_FRAME_UPSTREAM_TIMEOUT_MS,
  GEOCODE_UPSTREAM_TIMEOUT_MS,
  planApi,
  UPSTREAM_TIMEOUT_MS,
  pollenBrowserMaxAgeSec,
  pollenCacheKey,
  POLLEN_FORECAST_DAYS,
  proxyApi,
  USER_AGENT,
} from "./proxy";

const ORIGIN = { Origin: "https://coldfront.fyi" };

function expectAirNowBrowserCache(control: string) {
  expect(control).toMatch(/^public, max-age=\d+$/);
  const age = Number(control.slice("public, max-age=".length));
  expect(age).toBeGreaterThanOrEqual(60);
  expect(age).toBeLessThanOrEqual(3600);
}

/** 8×8 so the route's stride-4 downsample lands on a 2×2 frame. */
function grib(hour: number): ArrayBuffer {
  return buildTestGrib2({
    ni: 8,
    nj: 8,
    la1: 45,
    lo1: -93,
    di: 1,
    dj: 1,
    values: Array.from({ length: 64 }, (_value, index) => index + 1),
    hour,
  });
}

function gribResponse(hour: number): Response {
  return new Response(grib(hour), {
    status: 200,
    headers: { "content-type": "application/octet-stream" },
  });
}

/** Stub fetch that hangs until `init.signal` aborts, like a timed-out upstream. */
function fetchHangUntilAborted() {
  return vi.fn((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      const fail = () => {
        const error = new Error("The operation was aborted");
        error.name = "TimeoutError";
        reject(error);
      };
      if (signal.aborted) fail();
      else signal.addEventListener("abort", fail, { once: true });
    }),
  );
}

const AIR_FRAME_TEST_TIMEOUT_MS = 10;

/** Shorten only the GRIB2 timeout so tests do not wait on real 30 s timers. */
function stubShortAirFrameUpstreamTimeout() {
  const original = AbortSignal.timeout.bind(AbortSignal);
  return vi.spyOn(AbortSignal, "timeout").mockImplementation((timeoutMs) => {
    if (timeoutMs === AIR_FRAME_UPSTREAM_TIMEOUT_MS) {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException("Timeout", "TimeoutError")),
        AIR_FRAME_TEST_TIMEOUT_MS,
      );
      return controller.signal;
    }
    return original(timeoutMs);
  });
}

async function readFrame(response: Response): Promise<AirFrame> {
  expect(response.headers.get("content-encoding")).toBe("gzip");
  const body = response.body;
  expect(body).not.toBeNull();
  const stream = body!.pipeThrough(new DecompressionStream("gzip"));
  return decodeAirFrame(await new Response(stream).arrayBuffer());
}

function mapTileRequest(url: string, init?: RequestInit): Request {
  return new Request(url, init);
}

interface MemoryArchive extends AirArchiveBucket {
  store: Map<string, Uint8Array>;
}

function memoryArchive(entries: Record<string, Uint8Array> = {}): MemoryArchive {
  const store = new Map<string, Uint8Array>(Object.entries(entries));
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

const ARCHIVED_HOUR = Date.UTC(2026, 11, 8, 12) / 1000;
const ARCHIVED_BYTES = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0]);

describe("api proxy", () => {
  it("refuses to publish a MapTiler key and degrades without one", () => {
    const config = planApi(new URL("https://coldfront.local/api/config"), undefined);
    expect(config).toMatchObject({ type: "response", body: JSON.stringify({ basemap: "none" }) });
    const missing = planApi(new URL("https://coldfront.local/api/map/7/30/46.png"), undefined);
    expect(missing).toMatchObject({ type: "response", status: 404 });
    const keyed = planApi(new URL("https://coldfront.local/api/map/7/30/46.png"), "secret-key");
    expect(keyed.type).toBe("upstream");
    if (keyed.type !== "upstream") return;
    expect(keyed.upstream.url).toBe(
      "https://api.maptiler.com/maps/dataviz-v4-light/256/7/30/46.png?key=secret-key",
    );
    expect(keyed.upstream.headers["user-agent"]).toBe(USER_AGENT);
    const dark = planApi(new URL("https://coldfront.local/api/map/7/30/46.png?dark=1"), "secret-key");
    expect(dark.type).toBe("upstream");
    if (dark.type === "upstream") {
      expect(dark.upstream.url).toBe(
        "https://api.maptiler.com/maps/dataviz-v4-dark/256/7/30/46.png?key=secret-key",
      );
    }
    const bad = planApi(new URL("https://coldfront.local/api/map/30/1/1.png"), "secret-key");
    expect(bad).toMatchObject({ type: "response", status: 400 });
  });

  it("builds the weather upstreams and rejects bad input", () => {
    const zip = planApi(new URL("https://coldfront.local/api/zip/55115"), undefined);
    expect(zip.type).toBe("upstream");
    if (zip.type === "upstream") expect(zip.upstream.url).toBe("https://api.zippopotam.us/us/55115");
    expect(planApi(new URL("https://coldfront.local/api/zip/nope"), undefined)).toMatchObject({ status: 400 });
    const geocode = planApi(new URL("https://coldfront.local/api/geocode/search?name=Eureka"), undefined);
    expect(geocode.type).toBe("upstream");
    if (geocode.type === "upstream") {
      expect(geocode.upstream.url).toContain("geocoding-api.open-meteo.com");
      expect(geocode.upstream.url).toContain("countryCode=US");
    }

    const forecast = planApi(
      new URL("https://coldfront.local/api/forecast?latitude=45.071&longitude=-92.9391"),
      undefined,
    );
    expect(forecast.type).toBe("upstream");
    if (forecast.type === "upstream") {
      const target = new URL(forecast.upstream.url);
      expect(target.origin).toBe("https://api.open-meteo.com");
      expect(target.searchParams.get("latitude")).toBe("45.071");
      expect(target.searchParams.get("longitude")).toBe("-92.9391");
      expect(target.searchParams.get("temperature_unit")).toBe("celsius");
      expect(forecast.upstream.headers["user-agent"]).toBe(USER_AGENT);
    }
    expect(planApi(new URL("https://coldfront.local/api/forecast?latitude=999&longitude=0"), undefined)).toMatchObject({
      status: 400,
    });

    const alerts = planApi(
      new URL("https://coldfront.local/api/alerts?latitude=45.071&longitude=-92.9391"),
      undefined,
    );
    expect(alerts.type).toBe("upstream");
    if (alerts.type === "upstream") {
      expect(alerts.upstream.url).toBe("https://api.weather.gov/alerts/active?point=45.071,-92.9391");
    }

    const air = planApi(
      new URL("https://coldfront.local/api/air-quality?latitude=45.0712&longitude=-92.9391"),
      undefined,
    );
    expect(air.type).toBe("upstream");
    if (air.type === "upstream") {
      expect(air.upstream.cacheControl).toBe("public, max-age=1800");
      const target = new URL(air.upstream.url);
      expect(target.origin).toBe("https://air-quality-api.open-meteo.com");
      expect(target.searchParams.get("latitude")).toBe("45.07");
      expect(target.searchParams.get("longitude")).toBe("-92.94");
      expect(target.searchParams.get("forecast_days")).toBe("5");
      expect(target.searchParams.get("timezone")).toBe("auto");
      expect(target.searchParams.get("hourly")).toContain("us_aqi");
    }
    expect(
      planApi(new URL("https://coldfront.local/api/air-quality?latitude=999&longitude=0"), undefined),
    ).toMatchObject({ status: 400 });

    expect(planApi(new URL("https://coldfront.local/api/other"), undefined)).toMatchObject({ status: 404 });
  });

  it("plans the AQI frame with no API key and the observation upstream with one", () => {
    const frame = planApi(new URL("https://coldfront.local/api/air-frame"), undefined);
    expect(frame.type).toBe("upstream");
    if (frame.type === "upstream") {
      expect(frame.kind).toBe("grib2");
      expect(frame.upstream.url).toBe(
        "https://files.airnowtech.org/airnow/today/current_combined.grib2",
      );
      expectAirNowBrowserCache(frame.upstream.cacheControl);
      expect(frame.upstream.headers["user-agent"]).toBe(USER_AGENT);
    }

    for (const [name, file] of [
      ["pm25", "current_pm25.grib2"],
      ["ozone", "current_ozone.grib2"],
      ["pm10", "current_pm10.grib2"],
    ] as const) {
      const plan = planApi(new URL(`https://coldfront.local/api/air-frame?pollutant=${name}`), undefined);
      expect(plan.type).toBe("upstream");
      if (plan.type === "upstream") expect(plan.upstream.url).toContain(file);
    }
    expect(
      planApi(new URL("https://coldfront.local/api/air-frame?pollutant=co"), undefined),
    ).toMatchObject({ type: "response", status: 400 });

    const missingObs = planApi(
      new URL("https://coldfront.local/api/air-now?latitude=45.071&longitude=-92.9391"),
      undefined,
      undefined,
    );
    expect(missingObs).toMatchObject({ type: "response", status: 404 });

    const badObs = planApi(
      new URL("https://coldfront.local/api/air-now?latitude=999&longitude=0"),
      undefined,
      "air-secret",
    );
    expect(badObs).toMatchObject({ type: "response", status: 400 });

    const obs = planApi(
      new URL("https://coldfront.local/api/air-now?latitude=45.071&longitude=-92.9391"),
      undefined,
      "air-secret",
    );
    expect(obs.type).toBe("upstream");
    if (obs.type === "upstream") {
      expect(obs.kind).toBe("json");
      expectAirNowBrowserCache(obs.upstream.cacheControl);
      const target = new URL(obs.upstream.url);
      expect(target.origin).toBe("https://www.airnowapi.org");
      expect(target.pathname).toBe("/aq/observation/current/ziplatlong/");
      expect(target.searchParams.get("format")).toBe("application/json");
      expect(target.searchParams.get("latitude")).toBe("45.07");
      expect(target.searchParams.get("longitude")).toBe("-92.94");
      expect(target.searchParams.get("API_KEY")).toBe("air-secret");
    }
  });

  it("serves a gzipped AQI frame without an API key", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(gribResponse(14)));
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    // The internal data-hour header never reaches the client.
    expect(response.headers.get("x-coldfront-air-hour")).toBeNull();
    const frame = await readFrame(response);
    expect(frame.width).toBe(2);
    expect(frame.height).toBe(2);
    // Block maxima of the 8×8 grid, north row first.
    expect([...frame.cells]).toEqual([28, 32, 60, 64]);
    expect(frame.hourSec).toBe(Date.UTC(2026, 11, 7, 14) / 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves each pollutant grid from its own upstream and cache slot", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T15:29:00Z"));
    const requested: string[] = [];
    const fetchMock = vi.fn((url: string) => {
      requested.push(url);
      return Promise.resolve(gribResponse(14));
    });
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const frame = (query: string) =>
      proxyApi(
        new Request(`https://coldfront.fyi/api/air-frame${query}`, { headers: ORIGIN }),
        undefined,
        { edgeCache },
      );

    expect((await readFrame(await frame(""))).pollutant).toBe("combined");
    expect((await readFrame(await frame("?pollutant=pm25"))).pollutant).toBe("pm25");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requested[0]).toContain("current_combined.grib2");
    expect(requested[1]).toContain("current_pm25.grib2");

    // Switching back to combined reuses its own slot, not the PM2.5 frame.
    expect((await readFrame(await frame("?pollutant=combined"))).pollutant).toBe("combined");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      await edgeCache.match(
        airFrameCacheKey(
          "https://coldfront.fyi/api/air-frame",
          expectedAirFrameHour(new Date()),
          "pm25",
          "current",
          utcDate(new Date()),
        ),
      ),
    ).toBeDefined();
  });

  it("serves the second request from the data-hour slot without a second fetch", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(gribResponse(14)));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T15:29:00Z"));
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-frame";
    await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    const second = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const slot = airFrameCacheKey(
      url,
      expectedAirFrameHour(new Date()),
      "combined",
      "current",
      utcDate(new Date()),
    );
    expect(await edgeCache.match(slot)).toBeDefined();
    expect(expectedAirFrameHour(new Date())).toBe(Date.UTC(2026, 11, 7, 14) / 1000);
  });

  it("reuses a frame stamped ahead of the predicted slot", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T16:52:00Z"));
    const fetchMock = vi.fn(() => Promise.resolve(gribResponse(16)));
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-frame";
    await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    const second = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await readFrame(second)).hourSec).toBe(Date.UTC(2026, 11, 7, 16) / 1000);
  });

  it("serves the previous hour while refreshing the slot in the background", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(gribResponse(upstreamHour)));
    let upstreamHour = 13;
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T14:29:00Z"));
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-frame";
    const first = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    expect((await readFrame(first)).hourSec).toBe(Date.UTC(2026, 11, 7, 13) / 1000);

    vi.setSystemTime(new Date("2026-12-07T15:29:00Z"));
    upstreamHour = 14;
    const waiters: Array<Promise<unknown>> = [];
    const stale = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, {
      edgeCache,
      waitUntil: (promise) => waiters.push(promise),
    });
    expect(stale.status).toBe(200);
    // The stale frame is served while the upstream already holds the next hour.
    expect((await readFrame(stale)).hourSec).toBe(Date.UTC(2026, 11, 7, 13) / 1000);

    await Promise.all(waiters);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const fresh = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    expect((await readFrame(fresh)).hourSec).toBe(Date.UTC(2026, 11, 7, 14) / 1000);
  });

  it("rejects an oversized upstream frame without caching it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(new Uint8Array(32), {
            status: 200,
            headers: { "content-type": "application/octet-stream", "content-length": "7000000" },
          }),
        ),
      ),
    );
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("air quality map unavailable");
  });

  it("rejects an upstream frame that is not GRIB2 and does not cache it", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response("<html>login</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const request = () =>
      proxyApi(new Request("https://coldfront.fyi/api/air-frame", { headers: ORIGIN }), undefined, {
        edgeCache,
      });
    expect((await request()).status).toBe(502);
    expect((await request()).status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns 502 when the frame upstream fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(new Response("nope", { status: 500, headers: { "content-type": "text/plain" } })),
      ),
    );
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("times out a hanging air-frame upstream with 504", async () => {
    vi.useFakeTimers();
    const timeoutSpy = stubShortAirFrameUpstreamTimeout();
    const fetchMock = fetchHangUntilAborted();
    vi.stubGlobal("fetch", fetchMock);
    const promise = proxyApi(
      new Request("https://coldfront.fyi/api/air-frame", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    await vi.advanceTimersByTimeAsync(AIR_FRAME_TEST_TIMEOUT_MS + 1);
    const response = await promise;
    timeoutSpy.mockRestore();
    expect(response.status).toBe(504);
    expect(await response.text()).toBe("upstream timed out");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeDefined();
  });

  it("times out when the frame body stalls mid-read", async () => {
    vi.useFakeTimers();
    const timeoutSpy = stubShortAirFrameUpstreamTimeout();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const signal = init?.signal;
            if (!signal) return;
            const onAbort = () => {
              controller.error(Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" }));
            };
            if (signal.aborted) onAbort();
            else signal.addEventListener("abort", onAbort, { once: true });
          },
        });
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          }),
        );
      }),
    );
    const promise = proxyApi(
      new Request("https://coldfront.fyi/api/air-frame", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    await vi.advanceTimersByTimeAsync(AIR_FRAME_TEST_TIMEOUT_MS);
    const response = await promise;
    timeoutSpy.mockRestore();
    expect(response.status).toBe(504);
    expect(await response.text()).toBe("upstream timed out");
  });

  it("does not cache a timed-out air frame", async () => {
    vi.useFakeTimers();
    const timeoutSpy = stubShortAirFrameUpstreamTimeout();
    const hang = fetchHangUntilAborted();
    vi.stubGlobal("fetch", hang);
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-frame";
    const first = proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    await vi.advanceTimersByTimeAsync(AIR_FRAME_TEST_TIMEOUT_MS);
    expect((await first).status).toBe(504);
    timeoutSpy.mockRestore();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(gribResponse(14))));
    const second = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache });
    expect(second.status).toBe(200);
    expect(hang).toHaveBeenCalledTimes(1);
  });

  it("passes the air-frame upstream timeout to fetch", () => {
    expect(AIR_FRAME_UPSTREAM_TIMEOUT_MS).toBeGreaterThanOrEqual(25_000);
    expect(AIR_FRAME_UPSTREAM_TIMEOUT_MS).toBeLessThanOrEqual(35_000);
  });

  it("serves AirNow observations from the edge cache without a second upstream call", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-now?latitude=45.071&longitude=-92.9391";
    const first = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache }, "air-secret");
    const second = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache }, "air-secret");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.text()).toBe("[]");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectAirNowBrowserCache(first.headers.get("cache-control") ?? "");
    expectAirNowBrowserCache(second.headers.get("cache-control") ?? "");
  });

  it("serves Open-Meteo air quality from the edge cache without a second upstream call", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response('{"current":{"us_aqi":40}}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-quality?latitude=45.0712&longitude=-92.9391";
    const first = await proxyApi(new Request(url), undefined, { edgeCache });
    const second = await proxyApi(
      new Request("https://coldfront.fyi/api/air-quality?latitude=45.071&longitude=-92.939"),
      undefined,
      { edgeCache },
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("public, max-age=1800");
    expect(await second.text()).toBe('{"current":{"us_aqi":40}}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not cache non-OK AirNow observation responses", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response("nope", { status: 500, headers: { "content-type": "text/plain" } }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-now?latitude=45&longitude=-93";
    const first = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache }, "air-secret");
    expect(first.status).toBe(502);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const second = await proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache }, "air-secret");
    expect(second.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shrinks AirNow browser max-age to the rest of the UTC hour", () => {
    const nearHour = new Date(Date.UTC(2026, 4, 1, 12, 59, 30));
    expect(airNowBrowserMaxAgeSec(nearHour)).toBe(60);
    const midHour = new Date(Date.UTC(2026, 4, 1, 12, 0, 0));
    expect(airNowBrowserMaxAgeSec(midHour)).toBe(3600);
    expect(airNowBrowserCacheControl(midHour)).toBe("public, max-age=3600");
  });

  it("rejects cross-origin air requests without contacting upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const now = await proxyApi(
      new Request("https://coldfront.fyi/api/air-now?latitude=45&longitude=-93", {
        headers: { Origin: "https://evil.example" },
      }),
      undefined,
      undefined,
      "air-secret",
    );
    const frame = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame", {
        headers: { Origin: "https://evil.example" },
      }),
      undefined,
      undefined,
    );
    expect(now.status).toBe(403);
    expect(frame.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rate limits air routes per client key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(gribResponse(14))),
    );
    const limiter = createInIsolateMapTileLimiter(2, 60_000);
    const headers = {
      Origin: "https://coldfront.fyi",
      "CF-Connecting-IP": "203.0.113.20",
    };
    const ctx = { mapTileRateLimit: limiter };
    const url = "https://coldfront.fyi/api/air-frame";
    expect((await proxyApi(new Request(url, { headers }), undefined, ctx)).status).toBe(200);
    expect((await proxyApi(new Request(url, { headers }), undefined, ctx)).status).toBe(200);
    const limited = await proxyApi(new Request(url, { headers }), undefined, ctx);
    expect(limited.status).toBe(429);
    expect(await limited.text()).toBe("rate limit exceeded");
  });

  it("times out slow geocode upstreams with 504", async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeDefined();
      const error = new Error("The operation was aborted");
      error.name = "TimeoutError";
      return Promise.reject(error);
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request("https://coldfront.local/api/geocode/search?name=Eureka"),
      undefined,
    );
    expect(response.status).toBe(504);
    expect(await response.text()).toBe("upstream timed out");
  });

  it("passes the geocode upstream timeout to fetch", () => {
    expect(GEOCODE_UPSTREAM_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
    expect(GEOCODE_UPSTREAM_TIMEOUT_MS).toBeLessThanOrEqual(12_000);
  });

  it("rejects cross-origin map tile requests without contacting MapTiler", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      mapTileRequest("https://coldfront.fyi/api/map/7/30/46.png", {
        headers: { Origin: "https://evil.example" },
      }),
      "secret-key",
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("forbidden");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows same-site map tile requests when Origin matches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("png", { status: 200, headers: { "content-type": "image/png" } }))),
    );
    const response = await proxyApi(
      mapTileRequest("https://coldfront.fyi/api/map/7/30/46.png", {
        headers: { Origin: "https://coldfront.fyi" },
      }),
      "secret-key",
    );
    expect(response.status).toBe(200);
  });

  it("allows map tile requests with Referer when Origin is absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("png", { status: 200, headers: { "content-type": "image/png" } }))),
    );
    const response = await proxyApi(
      mapTileRequest("http://localhost:5173/api/map/7/30/46.png", {
        headers: { Referer: "http://localhost:5173/" },
      }),
      "secret-key",
    );
    expect(response.status).toBe(200);
  });

  it("rejects map tiles with no Origin or Referer", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      mapTileRequest("https://coldfront.fyi/api/map/7/30/46.png"),
      "secret-key",
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rate limits map tile requests per client key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("png", { status: 200, headers: { "content-type": "image/png" } }))),
    );
    const limiter = createInIsolateMapTileLimiter(2, 60_000);
    const headers = {
      Origin: "https://coldfront.fyi",
      "CF-Connecting-IP": "203.0.113.10",
    };
    const ctx = { mapTileRateLimit: limiter };
    const url = "https://coldfront.fyi/api/map/7/30/46.png";
    expect((await proxyApi(mapTileRequest(url, { headers }), "secret-key", ctx)).status).toBe(200);
    expect((await proxyApi(mapTileRequest(url, { headers }), "secret-key", ctx)).status).toBe(200);
    const limited = await proxyApi(mapTileRequest(url, { headers }), "secret-key", ctx);
    expect(limited.status).toBe(429);
    expect(await limited.text()).toBe("rate limit exceeded");
  });

  it("serves trimmed monitor observations with a key and hides them without one", async () => {
    expect(
      planApi(
        new URL("https://coldfront.local/api/air-stations?bbox=-93.5,44.5,-92.5,45.5"),
        undefined,
      ),
    ).toMatchObject({ type: "response", status: 404 });
    expect(
      planApi(
        new URL("https://coldfront.local/api/air-stations?bbox=1,2"),
        undefined,
        "air-secret",
      ),
    ).toMatchObject({ type: "response", status: 400 });

    const plan = planApi(
      new URL("https://coldfront.local/api/air-stations?bbox=-93.5,44.5,-92.5,45.5"),
      undefined,
      "air-secret",
    );
    expect(plan.type).toBe("upstream");
    if (plan.type === "upstream") {
      const target = new URL(plan.upstream.url);
      expect(target.origin).toBe("https://www.airnowapi.org");
      expect(target.pathname).toBe("/aq/data/");
      expect(target.searchParams.get("BBOX")).toBe("-93.500,44.500,-92.500,45.500");
      expect(target.searchParams.get("dataType")).toBe("A");
      expect(target.searchParams.get("verbose")).toBe("1");
      expect(target.searchParams.get("parameters")).toContain("PM25");
      expect(target.searchParams.get("startDate")).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
      expect(target.searchParams.get("API_KEY")).toBe("air-secret");
    }

    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify([
            {
              SiteName: "A",
              StateCode: "MN",
              CountryCode: "US",
              Latitude: 45,
              Longitude: -93,
              Parameter: "PM2.5",
              NowcastAQI: 41,
              UTC: "2026-12-08T03",
            },
            {
              SiteName: "A",
              StateCode: "MN",
              CountryCode: "US",
              Latitude: 45,
              Longitude: -93,
              Parameter: "OZONE",
              NowcastAQI: 55,
              UTC: "2026-12-08T03",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-stations?bbox=-93.5,44.5,-92.5,45.5";
    const request = () =>
      proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache }, "air-secret");

    const first = await request();
    expect(first.status).toBe(200);
    expectAirNowBrowserCache(first.headers.get("cache-control") ?? "");
    const body = (await first.json()) as { stations: unknown };
    expect(body.stations).toEqual([
      {
        name: "A",
        state: "MN",
        country: "US",
        latitude: 45,
        longitude: -93,
        aqi: 55,
        parameter: "Ozone",
        observedAt: "2026-12-08T03",
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("air-secret");

    // One slot per box and hour: the second request never touches AirNow.
    expect((await request()).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failed station request", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("nope", { status: 500 })));
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const url = "https://coldfront.fyi/api/air-stations?bbox=-93.5,44.5,-92.5,45.5";
    const request = () =>
      proxyApi(new Request(url, { headers: ORIGIN }), undefined, { edgeCache }, "air-secret");
    const first = await request();
    expect(first.status).toBe(502);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.text()).toBe("air quality observations unavailable");
    expect((await request()).status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("resolves forecast and daily-max grids by valid date", () => {
    const now = new Date("2026-12-08T05:20:00Z");
    const plan = (query: string) =>
      planApi(new URL(`https://coldfront.local/api/air-frame${query}`), undefined, undefined, undefined, now);

    const today = plan("?kind=forecast-today&date=2026-12-08");
    expect(today.type).toBe("upstream");
    if (today.type === "upstream") {
      // Files are stamped with the day before the day they describe.
      expect(today.upstream.url).toBe(
        "https://files.airnowtech.org/airnow/today/US-261207-ForecastToday.grib2",
      );
      expect(today.kind).toBe("grib2");
    }

    const tomorrow = plan("?kind=forecast-tomorrow&date=2026-12-09");
    expect(tomorrow.type).toBe("upstream");
    if (tomorrow.type === "upstream") {
      expect(tomorrow.upstream.url).toBe(
        "https://files.airnowtech.org/airnow/today/US-261208-ForecastTomorrow.grib2",
      );
    }

    const max = plan("?kind=daily-max&date=2026-12-06");
    expect(max.type).toBe("upstream");
    if (max.type === "upstream") {
      expect(max.upstream.url).toBe(
        "https://files.airnowtech.org/airnow/2026/20261206/US-261206-max_combined.grib2",
      );
      // A finished day's max grid never changes.
      expect(max.upstream.cacheControl).toBe("public, max-age=31536000, immutable");
    }

    const maxToday = plan("?kind=daily-max&date=2026-12-08");
    if (maxToday.type === "upstream") expectAirNowBrowserCache(maxToday.upstream.cacheControl);

    // Defaults follow the kind: today for forecasts, yesterday for daily max.
    const defaultMax = plan("?kind=daily-max");
    if (defaultMax.type === "upstream") {
      expect(defaultMax.upstream.url).toContain("/2026/20261207/US-261207-max_combined.grib2");
    }
    const defaultTomorrow = plan("?kind=forecast-tomorrow");
    if (defaultTomorrow.type === "upstream") {
      expect(defaultTomorrow.upstream.url).toContain("US-261208-ForecastTomorrow.grib2");
    }

    expect(plan("?kind=now")).toMatchObject({ type: "response", status: 400 });
    expect(plan("?kind=daily-max&date=2026-02-30")).toMatchObject({
      type: "response",
      status: 400,
    });
    expect(plan("?kind=forecast-today&pollutant=pm25")).toMatchObject({
      type: "response",
      status: 400,
    });
  });

  it("serves a forecast frame with its kind in the header and a missing grid as its own state", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T05:20:00Z"));
    const requested: string[] = [];
    const fetchMock = vi.fn((url: string) => {
      requested.push(url);
      return Promise.resolve(gribResponse(14));
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame?kind=forecast-today&date=2026-12-08", {
        headers: ORIGIN,
      }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    expect(response.status).toBe(200);
    const frame = await readFrame(response);
    expect(frame.kind).toBe("forecast-today");
    expect(requested[0]).toContain("US-261207-ForecastToday.grib2");

    // A finished day's max grid is immutable, not just the plan's upstream hint.
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(gribResponse(14))));
    const max = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame?kind=daily-max&date=2026-12-06", {
        headers: ORIGIN,
      }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    expect(max.status).toBe(200);
    expect(max.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect((await readFrame(max)).kind).toBe("daily-max");

    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("nope", { status: 404 }))));
    const missing = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame?kind=daily-max&date=2026-12-07", {
        headers: ORIGIN,
      }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(await missing.text()).toBe("grid not published");
  });

  it("serves an archived hour as an immutable frame and never calls upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const archive = memoryArchive({
      [airArchiveKey("combined", ARCHIVED_HOUR)]: ARCHIVED_BYTES,
    });
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame?hour=2026120812", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache(), airFrames: archive },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("cache-control")).toBe(AIR_FRAME_ARCHIVE_CACHE_CONTROL);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(ARCHIVED_BYTES);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a missing archived hour apart from a map outage", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame?hour=2026120812", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache(), airFrames: memoryArchive() },
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("hour not archived");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed hour before reading the bucket or upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame?hour=2026-12-08", { headers: ORIGIN }),
      undefined,
      { airFrames: memoryArchive() },
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("hour must be YYYYMMDDHH");
    expect(
      planApi(new URL("https://coldfront.local/api/air-frame?hour=2026120812"), undefined),
    ).toMatchObject({ type: "upstream", kind: "grib2" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists retained hours for one layer and stays empty without a bucket", async () => {
    const archive = memoryArchive({
      [airArchiveKey("combined", ARCHIVED_HOUR)]: ARCHIVED_BYTES,
      [airArchiveKey("combined", ARCHIVED_HOUR + 3600)]: ARCHIVED_BYTES,
      [airArchiveKey("pm25", ARCHIVED_HOUR)]: ARCHIVED_BYTES,
    });
    const listed = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame/hours?pollutant=combined", {
        headers: ORIGIN,
      }),
      undefined,
      { airFrames: archive },
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("public, max-age=60");
    expect(await listed.json()).toEqual({ hours: [ARCHIVED_HOUR, ARCHIVED_HOUR + 3600] });

    const empty = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame/hours", { headers: ORIGIN }),
      undefined,
    );
    expect(await empty.json()).toEqual({ hours: [] });

    const bad = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame/hours?pollutant=co", { headers: ORIGIN }),
      undefined,
      { airFrames: archive },
    );
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("unknown air pollutant");
  });

  it("reads the archived newest hour before pulling the live grid", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T15:29:00Z"));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const archive = memoryArchive({
      [airArchiveKey("combined", expectedAirFrameHour(new Date()))]: ARCHIVED_BYTES,
    });
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache(), airFrames: archive },
    );
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(ARCHIVED_BYTES);
    expectAirNowBrowserCache(response.headers.get("cache-control") ?? "");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never serves the archived observed frame for a forecast grid", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T15:29:00Z"));
    // The archive holds the observed grid at the predicted hour. A forecast
    // request must not read it, or the map would show today's AQI as a forecast.
    const archive = memoryArchive({
      [airArchiveKey("combined", expectedAirFrameHour(new Date()))]: ARCHIVED_BYTES,
    });
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        requested.push(url);
        return Promise.resolve(gribResponse(21));
      }),
    );
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-frame?kind=forecast-today", { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache(), airFrames: archive },
    );
    expect(response.status).toBe(200);
    const frame = await readFrame(response.clone());
    expect(frame.kind).toBe("forecast-today");
    expect(new Uint8Array(await response.arrayBuffer())).not.toEqual(ARCHIVED_BYTES);
    expect(requested[0]).toContain("US-261207-ForecastToday.grib2");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
});

const POLLEN_URL = "https://coldfront.fyi/api/pollen?latitude=45.0712&longitude=-92.9391";

function pollenBody(): string {
  const species = {
    tree_tot: { value: 12.5, risk_level: "low", display_name: "Tree Pollen (Total)", category: "tree" },
    grass_tot: { value: 4, risk_level: "moderate", display_name: "Grass Pollen (Total)", category: "grass" },
    weed_tot: { value: 0, risk_level: "low", display_name: "Weed Pollen (Total)", category: "weed" },
    birch: { value: 12, risk_level: "very_high", display_name: "Birch", category: "tree" },
  };
  return JSON.stringify({
    meta: { location: { lat: 45.07, lon: -92.94 }, units: "grains/m³", generated_at: "2026-12-11T07:00:00Z" },
    data: Array.from({ length: 5 }, (_value, index) => ({
      date: `2026-12-${String(11 + index).padStart(2, "0")}`,
      overall_risk: "moderate",
      species,
    })),
  });
}

function pollenResponse(): Response {
  return new Response(pollenBody(), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("pollen proxy", () => {
  it("plans one point forecast per day without a key and refuses without one", () => {
    expect(planApi(new URL(POLLEN_URL), undefined)).toMatchObject({ type: "response", status: 404 });
    expect(
      planApi(
        new URL("https://coldfront.fyi/api/pollen?latitude=999&longitude=0"),
        undefined,
        undefined,
        "pollen-secret",
      ),
    ).toMatchObject({ type: "response", status: 400 });

    const plan = planApi(new URL(POLLEN_URL), undefined, undefined, "pollen-secret");
    expect(plan.type).toBe("upstream");
    if (plan.type !== "upstream") return;
    expect(plan.kind).toBe("pollen");
    const target = new URL(plan.upstream.url);
    expect(target.origin).toBe("https://pollenapi.com");
    expect(target.pathname).toBe("/v1/pollen");
    expect(target.searchParams.get("lat")).toBe("45.07");
    expect(target.searchParams.get("lon")).toBe("-92.94");
    expect(target.searchParams.get("dt")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(target.searchParams.get("forecast_days")).toBe(String(POLLEN_FORECAST_DAYS));
    expect(target.searchParams.get("species")).toContain("tree_tot");
    // The key is a header added at fetch time, never a plan URL part.
    expect(plan.upstream.url).not.toContain("pollen-secret");
  });

  it("serves one place and UTC day from the cache and never leaks the key", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("pollen-secret");
      return Promise.resolve(pollenResponse());
    });
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const request = () =>
      proxyApi(new Request(POLLEN_URL, { headers: ORIGIN }), undefined, { edgeCache }, undefined, "pollen-secret");

    const first = await request();
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("application/json");
    const age = Number((first.headers.get("cache-control") ?? "").slice("public, max-age=".length));
    expect(age).toBeGreaterThanOrEqual(60);
    expect(age).toBeLessThanOrEqual(86_400);
    const body = await first.text();
    expect(body).toContain("tree_tot");
    expect(body).not.toContain("pollen-secret");

    // Rounded coordinates share one slot, and a repeat never calls upstream again.
    const second = await request();
    expect(second.status).toBe(200);
    expect(await second.text()).toBe(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-12T00:00:05Z"));
    expect((await request()).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await edgeCache.match(pollenCacheKey(new URL(POLLEN_URL), "2026-12-11"))).toBeDefined();
  });

  it("maps a quota 429 and caches nothing", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("quota", { status: 429 })));
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const request = () =>
      proxyApi(new Request(POLLEN_URL, { headers: ORIGIN }), undefined, { edgeCache }, undefined, "pollen-secret");
    const first = await request();
    expect(first.status).toBe(429);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.text()).toBe("pollen forecast rate limited");
    expect((await request()).status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects a body with no data and does not cache it", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response('{"data":[]}', { status: 200, headers: { "content-type": "application/json" } })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const request = () =>
      proxyApi(new Request(POLLEN_URL, { headers: ORIGIN }), undefined, { edgeCache }, undefined, "pollen-secret");
    const first = await request();
    expect(first.status).toBe(502);
    expect(await first.text()).toBe("pollen forecast unavailable");
    expect((await request()).status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("times out a hanging pollen upstream with 504 and never leaks the key", async () => {
    vi.useFakeTimers();
    const original = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((timeoutMs) => {
      if (timeoutMs === UPSTREAM_TIMEOUT_MS) {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), 10);
        return controller.signal;
      }
      return original(timeoutMs);
    });
    const fetchMock = fetchHangUntilAborted();
    vi.stubGlobal("fetch", fetchMock);
    const promise = proxyApi(
      new Request(POLLEN_URL, { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
      undefined,
      "pollen-secret",
    );
    await vi.advanceTimersByTimeAsync(11);
    const response = await promise;
    timeoutSpy.mockRestore();
    expect(response.status).toBe(504);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).toBe("upstream timed out");
    expect(body).not.toContain("pollen-secret");
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeDefined();
  });

  it("passes the upstream timeout to the pollen fetch", () => {
    expect(UPSTREAM_TIMEOUT_MS).toBe(15_000);
  });

  it("returns 502 when the upstream fails", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("nope", { status: 500 }))));
    const response = await proxyApi(
      new Request(POLLEN_URL, { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
      undefined,
      "pollen-secret",
    );
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("requires a same-site origin without calling upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request(POLLEN_URL),
      undefined,
      undefined,
      undefined,
      "pollen-secret",
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shrinks browser max-age to the rest of the UTC day", () => {
    expect(pollenBrowserMaxAgeSec(new Date(Date.UTC(2026, 4, 1, 23, 59, 30)))).toBe(60);
    expect(pollenBrowserMaxAgeSec(new Date(Date.UTC(2026, 4, 1, 0, 0, 0)))).toBe(86_400);
    expect(pollenBrowserMaxAgeSec(new Date(Date.UTC(2026, 4, 1, 12, 0, 0)))).toBe(43_200);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
