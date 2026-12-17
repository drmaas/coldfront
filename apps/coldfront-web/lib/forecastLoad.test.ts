import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadForecastForPlace } from "./forecastLoad";

const fixtures = resolve(import.meta.dirname, "../../../fixtures");
const airFixture = JSON.parse(readFileSync(resolve(fixtures, "open-meteo-air-55115.json"), "utf8"));
const forecastFixture = JSON.parse(
  readFileSync(resolve(fixtures, "open-meteo-55115.json"), "utf8"),
);

const place = {
  zip: "55115",
  city: "Saint Paul",
  state: "Minnesota",
  stateAbbreviation: "MN",
  latitude: 45.071,
  longitude: -92.9391,
};

const airNowFixture = [
  {
    dateObserved: "2026-03-06",
    hourObserved: "12:00",
    localTimeZone: "CST",
    reportingAreaName: "Twin Cities",
    parameterName: "PM2.5",
    nowcastAQI: 55,
    aqiCategoryName: "Moderate",
  },
];

describe("forecast load", () => {
  it("keeps the forecast when air quality returns 502", async () => {
    const fetchImpl = (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/api/config")) {
        return Promise.resolve(new Response(JSON.stringify({ basemap: "none" }), { status: 200 }));
      }
      if (path.includes("/api/forecast")) {
        return Promise.resolve(new Response(JSON.stringify(forecastFixture), { status: 200 }));
      }
      if (path.includes("/api/alerts")) {
        return Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 }));
      }
      if (path.includes("/api/air-quality")) {
        return Promise.resolve(new Response("upstream failed", { status: 502 }));
      }
      if (path.includes("/api/air-now")) {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    };

    const bundle = await loadForecastForPlace(
      place,
      new AbortController().signal,
      fetchImpl as typeof fetch,
      { basemap: "none" },
    );
    expect(bundle.forecast.current.temperatureC).toBe(forecastFixture.current.temperature_2m);
    expect(bundle.alerts).toEqual([]);
    expect(bundle.air).toBeNull();
    expect(bundle.airUnavailable).toBe(true);
    expect(bundle.airNow).toBeNull();
  });

  it("parses air when the upstream body is valid", async () => {
    const fetchImpl = (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/api/forecast")) {
        return Promise.resolve(new Response(JSON.stringify(forecastFixture), { status: 200 }));
      }
      if (path.includes("/api/alerts")) {
        return Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 }));
      }
      if (path.includes("/api/air-quality")) {
        return Promise.resolve(new Response(JSON.stringify(airFixture), { status: 200 }));
      }
      if (path.includes("/api/air-now")) {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    };
    const bundle = await loadForecastForPlace(
      place,
      new AbortController().signal,
      fetchImpl as typeof fetch,
      { basemap: "none" },
    );
    expect(bundle.air?.current?.usAqi).toBe(38);
    expect(bundle.airUnavailable).toBe(false);
    expect(bundle.airNow).toBeNull();
  });

  it("keeps AirNow separate from the Open-Meteo model", async () => {
    const fetchImpl = (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/api/forecast")) {
        return Promise.resolve(new Response(JSON.stringify(forecastFixture), { status: 200 }));
      }
      if (path.includes("/api/alerts")) {
        return Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 }));
      }
      if (path.includes("/api/air-quality")) {
        return Promise.resolve(new Response(JSON.stringify(airFixture), { status: 200 }));
      }
      if (path.includes("/api/air-now")) {
        return Promise.resolve(new Response(JSON.stringify(airNowFixture), { status: 200 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    };
    const bundle = await loadForecastForPlace(
      place,
      new AbortController().signal,
      fetchImpl as typeof fetch,
      { basemap: "none" },
    );
    expect(bundle.air?.current?.usAqi).toBe(38);
    expect(bundle.air?.hourly.length).toBeGreaterThan(0);
    expect(bundle.airNow?.reading.usAqi).toBe(55);
    expect(bundle.airNow?.reportingArea).toBe("Twin Cities");
    expect(bundle.airUnavailable).toBe(false);
  });

  it("keeps Open-Meteo current when AirNow fails", async () => {
    const fetchImpl = (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/api/forecast")) {
        return Promise.resolve(new Response(JSON.stringify(forecastFixture), { status: 200 }));
      }
      if (path.includes("/api/alerts")) {
        return Promise.resolve(new Response(JSON.stringify({ features: [] }), { status: 200 }));
      }
      if (path.includes("/api/air-quality")) {
        return Promise.resolve(new Response(JSON.stringify(airFixture), { status: 200 }));
      }
      if (path.includes("/api/air-now")) {
        return Promise.resolve(new Response("[]", { status: 200 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    };
    const bundle = await loadForecastForPlace(
      place,
      new AbortController().signal,
      fetchImpl as typeof fetch,
      { basemap: "none" },
    );
    expect(bundle.air?.current?.usAqi).toBe(38);
    expect(bundle.airNow).toBeNull();
  });
});
