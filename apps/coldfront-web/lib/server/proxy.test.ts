import { afterEach, describe, expect, it, vi } from "vitest";
import { createInIsolateMapTileLimiter } from "./mapTileGuard";
import {
  airNowBrowserCacheControl,
  airNowBrowserMaxAgeSec,
  createMemoryEdgeCache,
  GEOCODE_UPSTREAM_TIMEOUT_MS,
  airNowKmlRedirectUrl,
  isAllowedAirNowKmlRedirect,
  looksLikeKml,
  planApi,
  proxyApi,
  roundAirMapBounds,
  USER_AGENT,
} from "./proxy";

function bytes(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const copy = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(copy).set(encoded);
  return copy;
}

function expectAirNowBrowserCache(control: string) {
  expect(control).toMatch(/^public, max-age=\d+$/);
  const age = Number(control.slice("public, max-age=".length));
  expect(age).toBeGreaterThanOrEqual(60);
  expect(age).toBeLessThanOrEqual(3600);
}

function mapTileRequest(url: string, init?: RequestInit): Request {
  return new Request(url, init);
}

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
      "https://api.maptiler.com/maps/basic-v2/256/7/30/46.png?key=secret-key",
    );
    expect(keyed.upstream.headers["user-agent"]).toBe(USER_AGENT);
    const dark = planApi(new URL("https://coldfront.local/api/map/7/30/46.png?dark=1"), "secret-key");
    expect(dark.type).toBe("upstream");
    if (dark.type === "upstream") {
      expect(dark.upstream.url).toBe(
        "https://api.maptiler.com/maps/basic-v2-dark/256/7/30/46.png?key=secret-key",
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

  it("plans AirNow contour and observation upstreams without exposing the key on the public path", () => {
    const missingMap = planApi(
      new URL("https://coldfront.local/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5"),
      undefined,
      undefined,
    );
    expect(missingMap).toMatchObject({ type: "response", status: 404 });

    const badBounds = planApi(
      new URL("https://coldfront.local/api/air-map?west=-90&south=40&east=-100&north=45"),
      undefined,
      "air-secret",
    );
    expect(badBounds).toMatchObject({ type: "response", status: 400 });

    const wide = planApi(
      new URL("https://coldfront.local/api/air-map?west=-110&south=30&east=-80&north=45"),
      undefined,
      "air-secret",
    );
    expect(wide).toMatchObject({ type: "response", status: 400 });

    const contour = planApi(
      new URL("https://coldfront.local/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5"),
      undefined,
      "air-secret",
    );
    expect(contour.type).toBe("upstream");
    if (contour.type === "upstream") {
      expect(contour.kind).toBe("kml");
      expectAirNowBrowserCache(contour.upstream.cacheControl);
      const target = new URL(contour.upstream.url);
      expect(target.origin).toBe("https://www.airnowapi.org");
      expect(target.pathname).toBe("/aq/kml/Combined/");
      expect(target.searchParams.get("DATE")).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
      expect(target.searchParams.get("BBOX")).toBe("-93.5,44.5,-92.5,45.5");

      const saintPaul = planApi(
        new URL(
          "https://coldfront.local/api/air-map?west=-97.995&south=42.205&east=-87.883&north=47.854",
        ),
        undefined,
        "air-secret",
      );
      expect(saintPaul.type).toBe("upstream");
      if (saintPaul.type === "upstream") {
        const box = new URL(saintPaul.upstream.url).searchParams.get("BBOX")?.split(",").map(Number);
        expect(box).toHaveLength(4);
        if (box && box.length === 4) {
          expect(box[2] - box[0]).toBeLessThanOrEqual(4);
          expect(box[3] - box[1]).toBeLessThanOrEqual(4);
        }
      }
      expect(target.searchParams.get("SRS")).toBe("EPSG:4326");
      expect(target.searchParams.get("API_KEY")).toBe("air-secret");
      expect(contour.upstream.headers["user-agent"]).toBe(USER_AGENT);
    }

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

  it("serves AirNow responses from the edge cache without a second upstream call", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const headers = { Origin: "https://coldfront.fyi" };
    const url = "https://coldfront.fyi/api/air-now?latitude=45.071&longitude=-92.9391";
    const first = await proxyApi(new Request(url, { headers }), undefined, { edgeCache }, "air-secret");
    const second = await proxyApi(new Request(url, { headers }), undefined, { edgeCache }, "air-secret");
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
    const headers = { Origin: "https://coldfront.fyi" };
    const url = "https://coldfront.fyi/api/air-now?latitude=45&longitude=-93";
    const first = await proxyApi(new Request(url, { headers }), undefined, { edgeCache }, "air-secret");
    expect(first.status).toBe(502);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const second = await proxyApi(new Request(url, { headers }), undefined, { edgeCache }, "air-secret");
    expect(second.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("allows AirNow KML hops onto /aq/ and files.airnowtech.org KML only", () => {
    const base = "https://www.airnowapi.org/aq/kml/Combined/?DATE=2026-05-01T12&API_KEY=air-secret";
    expect(
      isAllowedAirNowKmlRedirect(
        "https://www.airnowapi.org/aq/kml/Combined/?DATE=2026-05-01T12&BBOX=1",
        base,
      ),
    ).toBe(true);
    const fileHop = airNowKmlRedirectUrl(
      "https://files.airnowtech.org/airnow/today/combined.kml?API_KEY=air-secret",
      base,
    );
    expect(fileHop).toBe("https://files.airnowtech.org/airnow/today/combined.kml");
    expect(isAllowedAirNowKmlRedirect("https://files.airnowtech.org/airnow/today/data.dat", base)).toBe(
      false,
    );
    expect(isAllowedAirNowKmlRedirect("https://docs.airnowapi.org/login", base)).toBe(false);
    expect(isAllowedAirNowKmlRedirect("https://evil.example/aq/kml/Combined/", base)).toBe(false);
    expect(isAllowedAirNowKmlRedirect("http://www.airnowapi.org/aq/kml/Combined/", base)).toBe(false);
    expect(looksLikeKml(bytes("<?xml version=\"1.0\"?><kml></kml>"))).toBe(true);
    expect(looksLikeKml(bytes("<?xml version=\"1.0\"?><foo/>"))).toBe(false);
    expect(looksLikeKml(bytes("<html></html>"))).toBe(false);
    expect(
      isAllowedAirNowKmlRedirect("https://files.airnowtech.org/airnow/today/combined.kmz", base),
    ).toBe(false);
    const apex = airNowKmlRedirectUrl(
      "https://airnowapi.org/aq/kml/Combined/?API_KEY=air-secret&DATE=2026-05-01T12",
      base,
    );
    expect(apex).toContain("API_KEY=air-secret");
    expect(apex).toContain("airnowapi.org/aq/kml/Combined/");
    const sameHostFile = airNowKmlRedirectUrl(
      "https://files.airnowtech.org/airnow/today/next.kml?API_KEY=air-secret",
      "https://files.airnowtech.org/airnow/today/combined.kml",
    );
    expect(sameHostFile).toBe("https://files.airnowtech.org/airnow/today/next.kml");
  });

  it("rejects AirNow KML redirects to docs without following them", async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { Location: "https://docs.airnowapi.org/login" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request(
        "https://coldfront.fyi/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5",
        { headers: { Origin: "https://coldfront.fyi" } },
      ),
      undefined,
      undefined,
      "air-secret",
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("air quality map unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a wide contour box at 2° when AirNow returns 400", async () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"></kml>`;
    const spans: number[] = [];
    const fetchMock = vi.fn((url: string) => {
      const box = new URL(String(url)).searchParams.get("BBOX")?.split(",").map(Number) ?? [];
      const lon = (box[2] ?? 0) - (box[0] ?? 0);
      spans.push(lon);
      if (lon > 2.5) {
        return Promise.resolve(
          new Response("<WebServiceError><Message>box</Message></WebServiceError>", {
            status: 400,
            headers: { "content-type": "application/xml" },
          }),
        );
      }
      return Promise.resolve(
        new Response(kml, { status: 200, headers: { "content-type": "application/vnd.google-earth.kml+xml" } }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request(
        "https://coldfront.fyi/api/air-map?west=-97.995&south=42.205&east=-87.883&north=47.854",
        { headers: { Origin: "https://coldfront.fyi" } },
      ),
      undefined,
      undefined,
      "air-secret",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<kml");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(spans[0]).toBeGreaterThan(2.5);
    expect(spans[1]).toBeLessThanOrEqual(2);
  });

  it("does not retry a small contour box that AirNow rejects", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response("<WebServiceError><Message>bad</Message></WebServiceError>", {
          status: 400,
          headers: { "content-type": "application/xml" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5", {
        headers: { Origin: "https://coldfront.fyi" },
      }),
      undefined,
      undefined,
      "air-secret",
    );
    expect(response.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("follows a Combined KML file hop and drops the key off airnowapi.org", async () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"></kml>`;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      if (String(url).includes("files.airnowtech.org")) {
        expect(String(url)).not.toContain("air-secret");
        return Promise.resolve(
          new Response(kml, { status: 200, headers: { "content-type": "application/octet-stream" } }),
        );
      }
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: {
            Location: "https://files.airnowtech.org/airnow/today/combined.kml?API_KEY=air-secret",
          },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request(
        "https://coldfront.fyi/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5",
        { headers: { Origin: "https://coldfront.fyi" } },
      ),
      undefined,
      undefined,
      "air-secret",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<kml");
    expect(response.headers.get("content-type")).toContain("kml");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops after three Combined KML redirects", async () => {
    let n = 0;
    const fetchMock = vi.fn(() => {
      n += 1;
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { Location: `https://www.airnowapi.org/aq/kml/Combined/?hop=${n}` },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request(
        "https://coldfront.fyi/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5",
        { headers: { Origin: "https://coldfront.fyi" } },
      ),
      undefined,
      undefined,
      "air-secret",
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("air quality map unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("follows an /aq/ hop and then a file hop", async () => {
    const kml = `<?xml version="1.0"?><kml></kml>`;
    const fetchMock = vi.fn((url: string) => {
      const target = String(url);
      if (target.includes("files.airnowtech.org")) {
        expect(target).not.toContain("air-secret");
        return Promise.resolve(
          new Response(kml, { status: 200, headers: { "content-type": "application/octet-stream" } }),
        );
      }
      if (target.includes("airnowapi.org/aq/kml/Combined/") && !target.includes("www.")) {
        expect(target).toContain("API_KEY=air-secret");
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { Location: "https://files.airnowtech.org/airnow/today/combined.kml?API_KEY=air-secret" },
          }),
        );
      }
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: {
            Location: "https://airnowapi.org/aq/kml/Combined/?API_KEY=air-secret&DATE=2026-05-01T12",
          },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request(
        "https://coldfront.fyi/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5",
        { headers: { Origin: "https://coldfront.fyi" } },
      ),
      undefined,
      undefined,
      "air-secret",
    );
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("rejects octet-stream that is not KML and does not cache it", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response("<?xml version=\"1.0\"?><foo/>", {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const request = () =>
      proxyApi(
        new Request(
          "https://coldfront.fyi/api/air-map?west=-93.5&south=44.5&east=-92.5&north=45.5",
          { headers: { Origin: "https://coldfront.fyi" } },
        ),
        undefined,
        { edgeCache },
        "air-secret",
      );
    const first = await request();
    expect(first.status).toBe(502);
    expect(first.headers.get("x-coldfront-air-map-logged")).toBeNull();
    const second = await request();
    expect(second.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves Combined KML from the edge cache without a second upstream call", async () => {
    const kml = `<?xml version="1.0"?><kml></kml>`;
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(kml, {
          status: 200,
          headers: { "content-type": "application/vnd.google-earth.kml+xml" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const edgeCache = createMemoryEdgeCache();
    const headers = { Origin: "https://coldfront.fyi" };
    const url = "https://coldfront.fyi/api/air-map?west=-93.501&south=44.401&east=-92.499&north=45.599";
    const first = await proxyApi(new Request(url, { headers }), undefined, { edgeCache }, "air-secret");
    const second = await proxyApi(
      new Request(`${url}&DATE=1999-01-01T00`, { headers }),
      undefined,
      { edgeCache },
      "air-secret",
    );
    expect(first.status).toBe(200);
    expect(await second.text()).toContain("<kml");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shrinks AirNow browser max-age to the rest of the UTC hour", () => {
    const nearHour = new Date(Date.UTC(2026, 4, 1, 12, 59, 30));
    expect(airNowBrowserMaxAgeSec(nearHour)).toBe(60);
    const midHour = new Date(Date.UTC(2026, 4, 1, 12, 0, 0));
    expect(airNowBrowserMaxAgeSec(midHour)).toBe(3600);
    expect(airNowBrowserCacheControl(midHour)).toBe("public, max-age=3600");
  });

  it("expand-rounds air-map bounds for cache coalescing", () => {
    expect(roundAirMapBounds({ west: -93.501, south: 44.401, east: -92.499, north: 45.599 })).toEqual({
      west: -93.51,
      south: 44.4,
      east: -92.49,
      north: 45.6,
    });
  });

  it("rejects cross-origin AirNow requests without contacting upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request("https://coldfront.fyi/api/air-now?latitude=45&longitude=-93", {
        headers: { Origin: "https://evil.example" },
      }),
      undefined,
      undefined,
      "air-secret",
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rate limits AirNow routes per client key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(new Response("[]", { status: 200, headers: { "content-type": "application/json" } })),
      ),
    );
    const limiter = createInIsolateMapTileLimiter(2, 60_000);
    const headers = {
      Origin: "https://coldfront.fyi",
      "CF-Connecting-IP": "203.0.113.20",
    };
    const ctx = { mapTileRateLimit: limiter };
    const url = "https://coldfront.fyi/api/air-now?latitude=45&longitude=-93";
    expect((await proxyApi(new Request(url, { headers }), undefined, ctx, "air-secret")).status).toBe(200);
    expect((await proxyApi(new Request(url, { headers }), undefined, ctx, "air-secret")).status).toBe(200);
    const limited = await proxyApi(new Request(url, { headers }), undefined, ctx, "air-secret");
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

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
