import { describe, expect, it } from "vitest";
import {
  AIR_STATIONS_MAX,
  airStationsCacheKey,
  parseAirStations,
  parseStationsBbox,
  stationsBboxParam,
} from "./airStations";

describe("airStations", () => {
  it("accepts a viewport box and rejects missing, inverted, or too wide boxes", () => {
    expect(parseStationsBbox("-93.5,44.5,-92.5,45.5")).toEqual({
      west: -93.5,
      south: 44.5,
      east: -92.5,
      north: 45.5,
    });
    expect(parseStationsBbox("-125,24,-66,50")).not.toBeNull();
    expect(parseStationsBbox(null)).toBeNull();
    expect(parseStationsBbox("")).toBeNull();
    expect(parseStationsBbox("-93.5,44.5")).toBeNull();
    expect(parseStationsBbox("-92.5,44.5,-93.5,45.5")).toBeNull();
    expect(parseStationsBbox("-93.5,45.5,-92.5,44.5")).toBeNull();
    expect(parseStationsBbox("-93.5,44.5,-92.5,95")).toBeNull();
    expect(parseStationsBbox("nope")).toBeNull();
    // Wider than the route allows: one request must stay inside the quota.
    expect(parseStationsBbox("-180,10,180,70")).toBeNull();
  });

  it("formats the request box to three decimals in AirNow order", () => {
    expect(stationsBboxParam({ west: -93.5, south: 44.5, east: -92.1234, north: 45 })).toBe(
      "-93.500,44.500,-92.123,45.000",
    );
  });

  it("reads AirNow's PascalCase rows and keeps one marker per site at its worst AQI", () => {
    const stations = parseAirStations([
      {
        SiteName: "Minneapolis - Phillips",
        StateCode: "MN",
        CountryCode: "US",
        Latitude: 44.95,
        Longitude: -93.27,
        Parameter: "PM2.5",
        NowcastAQI: 42,
        AQI: 45,
        UTC: "2026-12-08T03",
      },
      {
        SiteName: "Minneapolis - Phillips",
        StateCode: "MN",
        CountryCode: "US",
        Latitude: 44.95,
        Longitude: -93.27,
        Parameter: "OZONE",
        NowcastAQI: 67,
        UTC: "2026-12-08T03",
      },
      {
        SiteName: "St. Paul",
        StateCode: "MN",
        CountryCode: "US",
        Latitude: 44.96,
        Longitude: -93.1,
        Parameter: "PM10",
        AQI: 12,
        UTC: "2026-12-08T02",
      },
    ]);
    expect(stations).toHaveLength(2);
    // Worst reading first, and the one marker for a multi-pollutant monitor.
    expect(stations[0]).toMatchObject({
      name: "Minneapolis - Phillips",
      state: "MN",
      country: "US",
      latitude: 44.95,
      longitude: -93.27,
      aqi: 67,
      parameter: "Ozone",
      observedAt: "2026-12-08T03",
    });
    expect(stations[1]).toMatchObject({ name: "St. Paul", aqi: 12, parameter: "PM10" });
  });

  it("reads camelCase rows inside a stations wrapper and normalizes parameters", () => {
    const stations = parseAirStations({
      stations: [
        { siteName: "A", latitude: 44, longitude: -93, nowcastAqi: 30, parameter: "PM25" },
        { siteName: "B", latitude: 44.1, longitude: -93.1, aqi: 55, parameter: "O3" },
        { siteName: "C", latitude: 44.2, longitude: -93.2, aqi: 9, parameter: "CO" },
      ],
    });
    expect(stations.map((station) => station.parameter)).toEqual(["Ozone", "PM2.5", "CO"]);
    expect(stations.map((station) => station.observedAt)).toEqual(["", "", ""]);
  });

  it("drops rows without a usable position or AQI", () => {
    expect(
      parseAirStations([
        { SiteName: "no aqi", Latitude: 44, Longitude: -93 },
        { SiteName: "bad lat", Latitude: 144, Longitude: -93, AQI: 20 },
        { SiteName: "too high", Latitude: 44, Longitude: -93, AQI: 900 },
        "nonsense",
        null,
      ]),
    ).toEqual([]);
    expect(parseAirStations("<html>")).toEqual([]);
  });

  it("caps the marker layer at the highest readings", () => {
    const rows = Array.from({ length: AIR_STATIONS_MAX + 25 }, (_value, index) => ({
      SiteName: `Site ${index}`,
      Latitude: 40 + index * 0.001,
      Longitude: -100,
      AQI: index,
    }));
    const stations = parseAirStations(rows);
    expect(stations).toHaveLength(AIR_STATIONS_MAX);
    expect(stations[0].aqi).toBe(AIR_STATIONS_MAX + 24);
  });

  it("keys the cache by a tenth-degree box and the UTC hour", () => {
    const key = airStationsCacheKey(
      "https://coldfront.fyi/api/air-stations?bbox=-93.456,44.5,-92.5,45.5",
      { west: -93.456, south: 44.5, east: -92.5, north: 45.5 },
      2123,
    );
    expect(key.url).toBe(
      "https://coldfront.fyi/api/air-stations?bbox=-93.5%2C44.5%2C-92.5%2C45.5&hour=2123",
    );
  });
});
