import { describe, expect, it } from "vitest";
import {
  AIR_MAP_MAX_SPAN_DEG,
  airMapQueryBounds,
  boundsContains,
  boundsEqual,
  parseAirContoursKml,
  requestBoundsForView,
} from "./airContours";

const sampleKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>Good</name>
      <styleUrl>#Good</styleUrl>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              -93.1,45.0,0 -93.0,45.0,0 -93.0,45.1,0 -93.1,45.1,0 -93.1,45.0,0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
    <Placemark>
      <styleUrl>#Moderate</styleUrl>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>-92.9,44.9,0 -92.8,44.9,0 -92.8,45.0,0 -92.9,45.0,0 -92.9,44.9,0</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;

describe("airContours", () => {
  it("parses Combined KML rings and categories", () => {
    const contours = parseAirContoursKml(sampleKml);
    expect(contours).toHaveLength(2);
    expect(contours[0].category).toBe("Good");
    expect(contours[0].ring[0]).toEqual({ longitude: -93.1, latitude: 45 });
    expect(contours[1].category).toBe("Moderate");
    expect(contours[1].ring).toHaveLength(5);
  });

  it("returns an empty list for blank KML", () => {
    expect(parseAirContoursKml("")).toEqual([]);
    expect(parseAirContoursKml("   ")).toEqual([]);
  });

  it("clamps a wide view to the max span around the pin", () => {
    const bounds = requestBoundsForView(
      { west: -120, south: 20, east: -70, north: 50 },
      -93,
      45,
      AIR_MAP_MAX_SPAN_DEG,
      0,
    );
    expect(bounds.east - bounds.west).toBeLessThanOrEqual(AIR_MAP_MAX_SPAN_DEG + 0.0001);
    expect(bounds.north - bounds.south).toBeLessThanOrEqual(AIR_MAP_MAX_SPAN_DEG + 0.0001);
    expect(bounds.west).toBeCloseTo(-93 - AIR_MAP_MAX_SPAN_DEG / 2, 5);
    expect(bounds.east).toBeCloseTo(-93 + AIR_MAP_MAX_SPAN_DEG / 2, 5);
  });

  it("shrinks a Saint Paul wide view to a span AirNow accepts", () => {
    const query = airMapQueryBounds({
      west: -97.995,
      south: 42.205,
      east: -87.883,
      north: 47.854,
    });
    expect(query.east - query.west).toBeLessThanOrEqual(AIR_MAP_MAX_SPAN_DEG + 1e-9);
    expect(query.north - query.south).toBeLessThanOrEqual(AIR_MAP_MAX_SPAN_DEG + 1e-9);
    expect(query.west).toBeLessThan(-92.94);
    expect(query.east).toBeGreaterThan(-92.94);
    expect(query.south).toBeLessThan(45.03);
    expect(query.north).toBeGreaterThan(45.03);
  });

  it("checks nested bounds", () => {
    const outer = { west: -94, south: 44, east: -92, north: 46 };
    expect(boundsContains(outer, { west: -93.5, south: 44.5, east: -92.5, north: 45.5 })).toBe(true);
    expect(boundsContains(outer, { west: -95, south: 44.5, east: -92.5, north: 45.5 })).toBe(false);
  });

  it("maps AirNow UnhealthySG style ids to USG, not Unhealthy", () => {
    const kml = `<Placemark><styleUrl>#UnhealthySG</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>-93,45,0 -92.9,45,0 -92.9,45.1,0 -93,45.1,0 -93,45,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
    const contours = parseAirContoursKml(kml);
    expect(contours).toHaveLength(1);
    expect(contours[0].category).toBe("Unhealthy for Sensitive Groups");
  });

  it("maps numeric Combined style ids and lat,lon coordinates", () => {
    const kml = `<?xml version="1.0"?>
<kml><Document>
  <Placemark>
    <styleUrl>#1</styleUrl>
    <Polygon><outerBoundaryIs><LinearRing>
      <coordinates>41.2625,-96.19 41.2625,-96.145 41.285,-96.145 41.2625,-96.19</coordinates>
    </LinearRing></outerBoundaryIs></Polygon>
  </Placemark>
</Document></kml>`;
    const contours = parseAirContoursKml(kml);
    expect(contours).toHaveLength(1);
    expect(contours[0].category).toBe("Moderate");
    expect(contours[0].ring[0]).toEqual({ latitude: 41.2625, longitude: -96.19 });
  });

  it("detects lat,lon for US rings east of 90°W where |lon| never exceeds 90", () => {
    const kml = `<Placemark><styleUrl>#0</styleUrl><Polygon><outerBoundaryIs><LinearRing>
      <coordinates>40.71,-74.01 40.72,-74.01 40.72,-73.99 40.71,-74.01</coordinates>
    </LinearRing></outerBoundaryIs></Polygon></Placemark>`;
    const contours = parseAirContoursKml(kml);
    expect(contours).toHaveLength(1);
    expect(contours[0].ring[0]).toEqual({ latitude: 40.71, longitude: -74.01 });
  });

  it("skips innerBoundaryIs hole rings", () => {
    const kml = `<Placemark><styleUrl>#Good</styleUrl><Polygon>
      <outerBoundaryIs><LinearRing><coordinates>-93,45,0 -92,45,0 -92,46,0 -93,46,0 -93,45,0</coordinates></LinearRing></outerBoundaryIs>
      <innerBoundaryIs><LinearRing><coordinates>-92.8,45.2,0 -92.7,45.2,0 -92.7,45.3,0 -92.8,45.3,0 -92.8,45.2,0</coordinates></LinearRing></innerBoundaryIs>
    </Polygon></Placemark>`;
    const contours = parseAirContoursKml(kml);
    expect(contours).toHaveLength(1);
    expect(contours[0].ring[0]).toEqual({ longitude: -93, latitude: 45 });
  });

  it("treats equal request boxes as equal", () => {
    const box = { west: -94, south: 44, east: -92, north: 46 };
    expect(boundsEqual(box, { ...box })).toBe(true);
    expect(boundsEqual(box, { ...box, west: -94.1 })).toBe(false);
  });
});
