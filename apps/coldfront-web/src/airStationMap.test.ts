import { describe, expect, it } from "vitest";
import type { AirStation } from "../lib/airStations";
import { airStationSiteKey, nearestStationHit, stationHitsForView } from "./airStationMap";

function station(
  name: string,
  latitude: number,
  longitude: number,
  aqi: number,
): AirStation {
  return {
    name,
    state: "MN",
    country: "US",
    latitude,
    longitude,
    aqi,
    parameter: "PM2.5",
    observedAt: "2026-01-01T12",
  };
}

describe("stationHitsForView", () => {
  it("keeps in-view monitors sorted by input order and drops off-screen points", () => {
    const hits = stationHitsForView(
      [station("Near", 44.98, -93.27, 80), station("Far", 20, -120, 50)],
      44.98,
      -93.27,
      6,
      { x: 0, y: 0 },
      400,
      280,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.station.name).toBe("Near");
  });

  it("declutters overlapping markers so the earlier higher-AQI station wins", () => {
    const high = station("High", 44.981, -93.271, 120);
    const low = station("Low", 44.9811, -93.2709, 40);
    const hits = stationHitsForView(
      [high, low],
      44.98,
      -93.27,
      8,
      { x: 0, y: 0 },
      400,
      280,
      12,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.station.name).toBe("High");
  });
});

describe("airStationSiteKey", () => {
  it("is stable for list keys", () => {
    const row = station("Downtown", 44.98, -93.27, 10);
    expect(airStationSiteKey(row)).toBe("Downtown@44.980,-93.270");
  });
});

describe("nearestStationHit", () => {
  it("picks the closest ring inside the hit radius and ignores far clicks", () => {
    const first = { station: station("First", 44.98, -93.27, 80), x: 10, y: 10 };
    const second = { station: station("Second", 44.99, -93.27, 60), x: 18, y: 10 };
    expect(nearestStationHit([first, second], 16, 10, 12)?.station.name).toBe("Second");
    expect(nearestStationHit([first, second], 60, 60, 12)).toBeNull();
  });
});