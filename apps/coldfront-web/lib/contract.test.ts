import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { currentDisplayCondition } from "./conditions";
import {
  alertStartTime,
  appletRadarFrames,
  appletRadarFramesFor,
  appletRadarIntervalMs,
  PLAYBACK_PENDING_STALL_MS,
  chartPoints,
  dayLabel,
  describe as describeCode,
  displayIcon,
  displayTemperature,
  displayWindMph,
  formatAlertTime,
  formatAsOf,
  formatClockTime,
  formatRadarClock,
  hourLabel,
  nextPlaybackStep,
  iemTileRetryUrl,
  iemTileUrl,
  isUsZip,
  latLonToTile,
  nextHours,
  ATMOSPORE_HOME,
  POLLEN_TYPES,
  airDailyPeaks,
  airHourAnchorHour,
  airHourlyNext24,
  airQualityUrl,
  aqiCategory,
  airPollenOutlook,
  aqiOneliner,
  pollenAdvice,
  pollenBand,
  pollenBandLabel,
  pollenBandRank,
  pollenSpeciesHasSignal,
  pollenSwatchRgb,
  pollenTypeLabel,
  pollenWorstBand,
  dominantPollutant,
  parseAirNowObservations,
  parseAirQuality,
  roundAirCoordinates,
  parseAlerts,
  parseOpenMeteo,
  roundAqi,
  parseGeocodeSearch,
  parseZippopotam,
  placeFromGeocodeHit,
  rangePlacement,
  roundHalfAwayFromZero,
  LIVE_TILE_MARGIN,
  tileFallbacks,
  tileWindow,
  webRadarFrames,
  webRadarFramesFor,
  webRadarIntervalMs,
} from "./domain";
import { bandHeight, fitOrthoHalfExtents } from "../src/radarRelief";
import { parsePollen } from "./pollen";
import { planApi } from "./server/proxy";

const fixtures = resolve(import.meta.dirname, "../../../fixtures");

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(resolve(fixtures, name), "utf8"));
}

const contract = fixture("contract.json") as {
  place: {
    zip: string;
    city: string;
    state: string;
    state_abbreviation: string;
    latitude: number;
    longitude: number;
  };
  current: {
    time: string;
    temperature_c: number;
    apparent_c: number;
    humidity: number;
    wind_kmh: number;
    weather_code: number;
    label: string;
    icon: string;
    is_day: boolean;
  };
  display_icons: {
    mainly_clear_day: string;
    clear_night: string;
    partly_cloudy_night: string;
    rain_night: string;
  };
  hourly_count: number;
  daily_count: number;
  next_hour_time: string;
  next_hour_labels: string[];
  day_labels: string[];
  daily0: {
    max_c: number;
    min_c: number;
    pop: number;
    code: number;
    precip_sum_mm: number;
    wind_max_kmh: number;
    sunrise: string;
    sunset: string;
    humidity_mean: number;
  };
  next_hour0_pop: number;
  daily4_pop: number;
  display: { temp_f: number; apparent_f: number; temp_c: number; wind_mph: number };
  rounding: { input: number; away_from_zero: number };
  alert_time: Array<{ input: string; label: string }>;
  alert_start: Array<{ onset: string; headline: string; label: string | null }>;
  chart: {
    values: number[];
    column_width: number;
    height: number;
    pad: number;
    points: Array<{ x: number; y: number }>;
    range: { low: number; high: number; scale_min: number; scale_max: number; left: number; width: number };
    equal_range: { low: number; high: number; scale_min: number; scale_max: number; left: number; width: number };
  };
  tile: { zoom: number; x: number; y: number; pixel_x: number; pixel_y: number; url: string; retry_url: string };
  live_tile_margin: number;
  tile_fallbacks: {
    interior: {
      zoom: number;
      x: number;
      y: number;
      entries: Array<{
        zoom: number;
        x: number;
        y: number;
        src_x: number;
        src_y: number;
        src_w: number;
        src_h: number;
        dest_x: number;
        dest_y: number;
        dest_w: number;
        dest_h: number;
      }>;
    };
    min_zoom: { zoom: number; x: number; y: number; count: number; first_zoom: number };
    max_zoom: { zoom: number; x: number; y: number; count: number; first_zoom: number };
  };
  window: { zoom: number; span: number; origin_x: number; origin_y: number; pin_x: number; pin_y: number };
  radar_now: string;
  web_frames: number;
  web_first: {
    offset_minutes: number;
    instant: string;
    layer: string;
    label: string;
    clock_chicago: string;
  };
  web_last: {
    offset_minutes: number;
    instant: string;
    layer: string;
    label: string;
    clock_chicago: string;
  };
  applet_frames: number;
  applet_first_offset: number;
  radar_lookback: {
    web_2h_frames: number;
    web_2h_first_offset: number;
    web_3h_frames: number;
    web_3h_first_offset: number;
    applet_2h_frames: number;
    applet_2h_first_offset: number;
    applet_3h_frames: number;
    applet_3h_first_offset: number;
  };
  radar_intervals_ms: {
    web_1x: number;
    web_2x: number;
    web_4x: number;
    applet_1x: number;
    applet_2x: number;
    applet_4x: number;
  };
  playback_pending_stall_ms: number;
  codes: Array<{ code: number; label: string; icon: string }>;
  geocode: {
    eureka_ca_zip: string;
    eureka_ca_city: string;
    eureka_ca_state: string;
    eureka_ca_latitude: number;
    eureka_ca_longitude: number;
  };
  air_quality: {
    base: string;
    params: Record<string, string>;
    rounded_latitude: number;
    rounded_longitude: number;
    coordinate_rounding: Array<{
      latitude: number;
      longitude: number;
      rounded_latitude: number;
      rounded_longitude: number;
    }>;
  };
  air_now: {
    parse: {
      aqi: number;
      reporting_area: string;
      observed_label: string;
      pm25: number;
      ozone: number;
      pm10: number | null;
      time: string;
    };
  };
  air: {
    category_edges: Array<{ input?: number; rounded?: number; category?: string; absent?: boolean }>;
    dominant: { us_aqi: number; winner: string };
    daily_sample: { hourly: Array<{ time: string; us_aqi: number | null }>; peaks: Array<{ date: string; max_aqi: number }> };
    hourly_next24: {
      anchor: string;
      hourly: Array<{ time: string; us_aqi: number }>;
      first_time: string;
      count: number;
    };
    oneliners: Record<string, string>;
    pollen_outlook: {
      cases: Array<{ air: string; pollen: string; line: string }>;
      pollen_unavailable: Array<{ air: string }>;
      air_unavailable: string[];
    };
    parse: {
      current_aqi: number;
      current_category: string;
      dominant: string;
      hourly_count: number;
      daily: Array<{ date: string; max_aqi: number }>;
    };
  };
  open_meteo: { base: string; params: Record<string, string> };
  pollen: {
    home: string;
    bands: Array<{ id: string; label: string; rank: number; swatch: number[]; advice: string }>;
    normalization: Array<{ raw: string; band: string }>;
    unknown: string[];
    types: Array<{ id: string; label: string }>;
    worst: { bands: Array<string | null>; worst: string };
    grains: Array<{ input: number; rounded: number }>;
    url: {
      base: string;
      latitude: number;
      longitude: number;
      rounded_latitude: number;
      rounded_longitude: number;
      date: string;
      params: Record<string, string>;
    };
    parse: {
      days: number;
      generated_at: string;
      day0_date: string;
      day0_overall: string;
      day0_worst: string;
      day0_tree_value: number;
      day0_grass_value: number;
      day0_weed_value: number;
      species: string[];
      species_keys: string[];
      species_bands: string[];
      species_values: number[];
    };
    signal: Array<{ band: string; value: number | null; visible: boolean }>;
  };
  zips: { valid: string[]; invalid: string[] };
  relief: {
    bands: Array<{ r: number; g: number; b: number; height: number }>;
    fit_cover: {
      half_w: number;
      half_h: number;
      aspect: number;
      out_half_w: number;
      out_half_h: number;
    };
    fit_contain: {
      half_w: number;
      half_h: number;
      aspect: number;
      out_half_w: number;
      out_half_h: number;
    };
  };
};

describe("shared fixtures", () => {
  it("checks ZIP codes", () => {
    for (const zip of contract.zips.valid) expect(isUsZip(zip)).toBe(true);
    for (const zip of contract.zips.invalid) expect(isUsZip(zip)).toBe(false);
  });

  it("matches pollen bands, labels, and the Atmospore parse", () => {
    const pollen = contract.pollen;
    expect(ATMOSPORE_HOME).toBe(pollen.home);
    for (const row of pollen.bands) {
      const band = pollenBand(row.id);
      expect(band).toBe(row.id);
      if (!band) continue;
      expect(pollenBandLabel(band)).toBe(row.label);
      expect(pollenBandRank(band)).toBe(row.rank);
      expect(pollenSwatchRgb(band)).toEqual(row.swatch);
      expect(pollenAdvice(band)).toBe(row.advice);
    }
    for (const row of pollen.normalization) {
      expect(pollenBand(row.raw)).toBe(row.band);
    }
    for (const raw of pollen.unknown) {
      expect(pollenBand(raw)).toBeNull();
    }
    for (const [index, row] of pollen.types.entries()) {
      expect(POLLEN_TYPES[index].id).toBe(row.id);
      expect(pollenTypeLabel(row.id as "tree" | "grass" | "weed")).toBe(row.label);
    }
    expect(pollenWorstBand(pollen.worst.bands as Array<"low" | "moderate" | "high" | "very_high" | null>)).toBe(
      pollen.worst.worst,
    );
    for (const row of pollen.grains) {
      expect(roundHalfAwayFromZero(row.input * 10) / 10).toBe(row.rounded);
    }

    const forecast = parsePollen(fixture("atmospore-pollen-55115.json"));
    const parsed = pollen.parse;
    expect(forecast.days).toHaveLength(parsed.days);
    expect(forecast.generatedAt).toBe(parsed.generated_at);
    const today = forecast.days[0];
    expect(today.date).toBe(parsed.day0_date);
    expect(today.overall).toBe(parsed.day0_overall);
    expect(pollenWorstBand(today.readings.map((row) => row.band))).toBe(parsed.day0_worst);
    expect(today.readings.map((row) => row.value)).toEqual([
      parsed.day0_tree_value,
      parsed.day0_grass_value,
      parsed.day0_weed_value,
    ]);
    expect(today.species.map((row) => row.name)).toEqual(parsed.species);
    expect(today.species.map((row) => row.key)).toEqual(parsed.species_keys);
    expect(today.species.map((row) => row.band)).toEqual(parsed.species_bands);
    expect(today.species.map((row) => row.value)).toEqual(parsed.species_values);

    for (const row of pollen.signal) {
      const band = pollenBand(row.band);
      expect(band).not.toBeNull();
      if (!band) continue;
      expect(pollenSpeciesHasSignal({ band, value: row.value })).toBe(row.visible);
    }
  });

  it("maps Eureka geocoder results like Rust", () => {
    const hit = parseGeocodeSearch(fixture("geocode-eureka.json"))[0];
    const place = placeFromGeocodeHit(hit);
    expect(place.zip).toBe(contract.geocode.eureka_ca_zip);
    expect(place.city).toBe(contract.geocode.eureka_ca_city);
    expect(place.stateAbbreviation).toBe(contract.geocode.eureka_ca_state);
    expect(place.latitude).toBeCloseTo(contract.geocode.eureka_ca_latitude, 4);
    expect(place.longitude).toBeCloseTo(contract.geocode.eureka_ca_longitude, 4);
  });

  it("parses the Saint Paul forecast the same way as Rust", () => {
    const place = parseZippopotam(fixture("zippopotam-55115.json"));
    expect(place.zip).toBe(contract.place.zip);
    expect(place.city).toBe(contract.place.city);
    expect(place.state).toBe(contract.place.state);
    expect(place.stateAbbreviation).toBe(contract.place.state_abbreviation);
    expect(place.latitude).toBeCloseTo(contract.place.latitude, 3);
    expect(place.longitude).toBeCloseTo(contract.place.longitude, 3);

    const forecast = parseOpenMeteo(fixture("open-meteo-55115.json"));
    expect(forecast.timezone).toBe("America/Chicago");
    expect(forecast.current.time).toBe(contract.current.time);
    expect(forecast.current.temperatureC).toBeCloseTo(contract.current.temperature_c, 3);
    expect(forecast.current.apparentC).toBeCloseTo(contract.current.apparent_c, 3);
    expect(forecast.current.humidity).toBe(contract.current.humidity);
    expect(forecast.current.windKmh).toBeCloseTo(contract.current.wind_kmh, 3);
    expect(forecast.current.weatherCode).toBe(contract.current.weather_code);
    expect(forecast.hourly).toHaveLength(contract.hourly_count);
    expect(forecast.daily).toHaveLength(contract.daily_count);
    expect(currentDisplayCondition(forecast)).toEqual({
      label: contract.current.label,
      icon: contract.current.icon,
    });
    expect(forecast.current.isDay).toBe(contract.current.is_day);
    expect(displayIcon("mainly-clear", true)).toBe(contract.display_icons.mainly_clear_day);
    expect(displayIcon("clear", false)).toBe(contract.display_icons.clear_night);
    expect(displayIcon("partly-cloudy", false)).toBe(contract.display_icons.partly_cloudy_night);
    expect(displayIcon("rain", false)).toBe(contract.display_icons.rain_night);

    const hours = nextHours(forecast, 24);
    expect(hours).toHaveLength(24);
    expect(hours[0].time).toBe(contract.next_hour_time);
    expect(hours[0].precipProbability).toBe(contract.next_hour0_pop);
    expect(hours[0].isDay).toBe(true);
    expect(hours[1].isDay).toBe(false);
    expect(hours.slice(0, 9).map((hour, index) => hourLabel(hour.time, index === 0))).toEqual(
      contract.next_hour_labels,
    );
    expect(formatAsOf(forecast.current.time)).toBe("4:45 PM");
    const today = forecast.current.time.slice(0, 10);
    expect(forecast.daily.map((day) => dayLabel(day.date, today))).toEqual(contract.day_labels);
    expect(forecast.daily[0].tempMaxC).toBeCloseTo(contract.daily0.max_c, 3);
    expect(forecast.daily[0].tempMinC).toBeCloseTo(contract.daily0.min_c, 3);
    expect(forecast.daily[0].precipProbability).toBe(contract.daily0.pop);
    expect(forecast.daily[0].weatherCode).toBe(contract.daily0.code);
    expect(forecast.daily[0].precipSumMm).toBeCloseTo(contract.daily0.precip_sum_mm, 3);
    expect(forecast.daily[0].windMaxKmh).toBeCloseTo(contract.daily0.wind_max_kmh, 3);
    expect(formatClockTime(forecast.daily[0].sunrise!)).toBe(contract.daily0.sunrise);
    expect(formatClockTime(forecast.daily[0].sunset!)).toBe(contract.daily0.sunset);
    expect(forecast.daily[0].humidityMean).toBe(contract.daily0.humidity_mean);
    expect(forecast.daily[4].precipProbability).toBe(contract.daily4_pop);
    expect(displayTemperature(forecast.current.temperatureC, true)).toBe(contract.display.temp_f);
    expect(displayTemperature(forecast.current.apparentC, true)).toBe(contract.display.apparent_f);
    expect(displayTemperature(forecast.current.temperatureC, false)).toBe(contract.display.temp_c);
    expect(displayWindMph(forecast.current.windKmh)).toBe(contract.display.wind_mph);
    expect(roundHalfAwayFromZero(contract.rounding.input)).toBe(contract.rounding.away_from_zero);
    const points = chartPoints(
      contract.chart.values,
      contract.chart.column_width,
      contract.chart.height,
      contract.chart.pad,
    );
    expect(points).toHaveLength(contract.chart.points.length);
    for (const [index, point] of points.entries()) {
      expect(point.x).toBeCloseTo(contract.chart.points[index].x, 3);
      expect(point.y).toBeCloseTo(contract.chart.points[index].y, 3);
    }
    const bar = rangePlacement(
      contract.chart.range.low,
      contract.chart.range.high,
      contract.chart.range.scale_min,
      contract.chart.range.scale_max,
    );
    expect(bar.left).toBeCloseTo(contract.chart.range.left, 3);
    expect(bar.width).toBeCloseTo(contract.chart.range.width, 3);
    const equal = rangePlacement(
      contract.chart.equal_range.low,
      contract.chart.equal_range.high,
      contract.chart.equal_range.scale_min,
      contract.chart.equal_range.scale_max,
    );
    expect(equal.left).toBeCloseTo(contract.chart.equal_range.left, 3);
    expect(equal.width).toBeCloseTo(contract.chart.equal_range.width, 3);
  });

  it("matches shared air-quality rules", () => {
    const air = contract.air;
    const spec = contract.air_quality;

    const url = new URL(airQualityUrl(45.071, -92.9391));
    expect(`${url.origin}${url.pathname}`).toBe(spec.base);
    expect(url.searchParams.get("latitude")).toBe(String(spec.rounded_latitude));
    expect(url.searchParams.get("longitude")).toBe(String(spec.rounded_longitude));
    for (const [key, value] of Object.entries(spec.params)) {
      expect(url.searchParams.get(key)).toBe(value);
    }

    for (const row of spec.coordinate_rounding) {
      const rounded = roundAirCoordinates(row.latitude, row.longitude);
      expect(rounded.latitude).toBe(row.rounded_latitude);
      expect(rounded.longitude).toBe(row.rounded_longitude);
    }

    for (const row of air.category_edges) {
      if (row.absent) {
        expect(roundAqi(row.input)).toBeNull();
        expect(roundAqi(null)).toBeNull();
        continue;
      }
      const rounded = row.rounded ?? roundAqi(row.input)!;
      expect(aqiCategory(rounded)).toBe(row.category);
    }

    const dominantReading = {
      time: "2026-01-01T00:00",
      usAqi: air.dominant.us_aqi,
      components: [40, 40, 20, null, null, null],
    };
    expect(dominantPollutant(dominantReading)?.label).toBe(air.dominant.winner);

    const peaks = airDailyPeaks(
      air.daily_sample.hourly.map((row) => ({
        time: row.time,
        usAqi: row.us_aqi,
        components: [null, null, null, null, null, null],
      })),
    );
    expect(peaks).toEqual(
      air.daily_sample.peaks.map((row) => ({ date: row.date, maxAqi: row.max_aqi })),
    );

    expect(aqiOneliner("Good")).toBe(air.oneliners.Good);

    const pollenOutlook = air.pollen_outlook as {
      cases: Array<{ air: string; pollen: string; line: string }>;
      pollen_unavailable: Array<{ air: string }>;
      air_unavailable: string[];
    };
    for (const row of pollenOutlook.cases) {
      expect(
        airPollenOutlook(row.air as import("./domain").AqiCategoryName, row.pollen as import("./domain").PollenBand),
      ).toBe(row.line);
    }
    for (const row of pollenOutlook.pollen_unavailable) {
      expect(airPollenOutlook(row.air as import("./domain").AqiCategoryName, null)).toBe(
        air.oneliners[row.air],
      );
    }
    for (const band of pollenOutlook.air_unavailable) {
      expect(airPollenOutlook(null, band as import("./domain").PollenBand)).toBe(
        contract.pollen.bands.find((entry) => entry.id === band)?.advice,
      );
    }

    expect(airHourAnchorHour("2026-11-17T16:45")).toBe("2026-11-17T16:00");

    const next24 = air.hourly_next24;
    const next = airHourlyNext24(
      {
        current: null,
        hourly: next24.hourly.map((row) => ({
          time: row.time,
          usAqi: row.us_aqi,
          components: [null, null, null, null, null, null],
        })),
        daily: [],
      },
      next24.anchor,
    );
    expect(next).toHaveLength(next24.count);
    expect(next[0]?.time).toBe(next24.first_time);

    const airNow = parseAirNowObservations(fixture("airnow-55115.json"));
    expect(airNow).not.toBeNull();
    const now = contract.air_now.parse;
    expect(roundAqi(airNow?.reading.usAqi ?? null)).toBe(now.aqi);
    expect(airNow?.reportingArea).toBe(now.reporting_area);
    expect(airNow?.observedLabel).toBe(now.observed_label);
    expect(airNow?.reading.time).toBe(now.time);
    expect(airNow?.reading.components[0]).toBe(now.pm25);
    expect(airNow?.reading.components[1]).toBe(now.ozone);
    expect(airNow?.reading.components[2]).toBe(now.pm10);
    expect(parseAirNowObservations([])).toBeNull();

    const parsed = parseAirQuality(fixture("open-meteo-air-55115.json"));
    expect(roundAqi(parsed.current?.usAqi ?? null)).toBe(air.parse.current_aqi);
    expect(aqiCategory(air.parse.current_aqi)).toBe(air.parse.current_category);
    expect(dominantPollutant(parsed.current!)?.label).toBe(air.parse.dominant);
    expect(parsed.hourly).toHaveLength(air.parse.hourly_count);
    expect(parsed.daily).toEqual(
      air.parse.daily.map((row) => ({ date: row.date, maxAqi: row.max_aqi })),
    );
  });

  it("sends the same Open-Meteo forecast query as Rust", () => {
    const plan = planApi(
      new URL("https://coldfront.local/api/forecast?latitude=45.071&longitude=-92.9391"),
      undefined,
    );
    expect(plan.type).toBe("upstream");
    if (plan.type !== "upstream") return;
    const target = new URL(plan.upstream.url);
    expect(`${target.origin}${target.pathname}`).toBe(contract.open_meteo.base);
    expect(Object.fromEntries(target.searchParams)).toEqual({
      latitude: "45.071",
      longitude: "-92.9391",
      ...contract.open_meteo.params,
    });
  });

  it("maps weather codes", () => {
    for (const row of contract.codes) {
      expect(describeCode(row.code)).toEqual({ label: row.label, icon: row.icon });
    }
  });

  it("parses alerts", () => {
    expect(parseAlerts(fixture("nws-alerts-empty.json"))).toEqual([]);
    const alerts = parseAlerts(fixture("nws-alerts-wind.json"));
    expect(alerts).toHaveLength(1);
    expect(alerts[0].event).toBe("Wind Advisory");
    expect(alerts[0].severity).toBe("Moderate");
    expect(alerts[0].urgency).toBe("Expected");
    expect(alerts[0].description).toContain("West winds");
    expect(alerts[0].onset).toBe("2026-11-17T16:00:00-06:00");
    expect(alerts[0].ends).toBe("2026-11-17T21:00:00-06:00");
    expect(alerts[0].senderName).toBe("NWS Twin Cities MN");
    expect(alerts[0].instruction).toContain("high profile");
  });

  it("formats alert times", () => {
    for (const row of contract.alert_time) {
      expect(formatAlertTime(row.input)).toBe(row.label);
    }
  });

  it("shows alert start times unless the headline has them", () => {
    for (const row of contract.alert_start) {
      expect(alertStartTime(row.onset, row.headline)).toBe(row.label);
    }
  });

  it("builds the same radar tiles as Rust", () => {
    const point = latLonToTile(contract.place.latitude, contract.place.longitude, contract.tile.zoom);
    expect(point.x).toBe(contract.tile.x);
    expect(point.y).toBe(contract.tile.y);
    expect(point.pixelX).toBe(contract.tile.pixel_x);
    expect(point.pixelY).toBe(contract.tile.pixel_y);
    expect(iemTileUrl("q2-hsr-900913", point.zoom, point.x, point.y)).toBe(contract.tile.url);
    expect(iemTileRetryUrl(contract.tile.url, 1)).toBe(contract.tile.retry_url);
    expect(LIVE_TILE_MARGIN).toBe(contract.live_tile_margin);
    const interior = contract.tile_fallbacks.interior;
    const list = tileFallbacks(interior.zoom, interior.x, interior.y);
    expect(list).toHaveLength(interior.entries.length);
    for (const [index, actual] of list.entries()) {
      const want = interior.entries[index];
      expect(actual).toEqual({
        zoom: want.zoom,
        x: want.x,
        y: want.y,
        srcX: want.src_x,
        srcY: want.src_y,
        srcW: want.src_w,
        srcH: want.src_h,
        destX: want.dest_x,
        destY: want.dest_y,
        destW: want.dest_w,
        destH: want.dest_h,
      });
    }
    const minZoom = contract.tile_fallbacks.min_zoom;
    const minList = tileFallbacks(minZoom.zoom, minZoom.x, minZoom.y);
    expect(minList).toHaveLength(minZoom.count);
    expect(minList[0].zoom).toBe(minZoom.first_zoom);
    const maxZoom = contract.tile_fallbacks.max_zoom;
    const maxList = tileFallbacks(maxZoom.zoom, maxZoom.x, maxZoom.y);
    expect(maxList).toHaveLength(maxZoom.count);
    expect(maxList[0].zoom).toBe(maxZoom.first_zoom);
    const grid = tileWindow(
      contract.place.latitude,
      contract.place.longitude,
      contract.window.zoom,
      contract.window.span,
      contract.window.span,
    );
    expect(grid.originX).toBe(contract.window.origin_x);
    expect(grid.originY).toBe(contract.window.origin_y);
    expect(grid.pinX).toBe(contract.window.pin_x);
    expect(grid.pinY).toBe(contract.window.pin_y);
    const now = new Date(contract.radar_now);
    const web = webRadarFrames(now);
    expect(web).toHaveLength(contract.web_frames);
    expect(web[0]).toMatchObject({
      offsetMinutes: contract.web_first.offset_minutes,
      layer: contract.web_first.layer,
      label: contract.web_first.label,
    });
    expect(web[0].instantMs).toBe(Date.parse(contract.web_first.instant));
    expect(formatRadarClock(web[0].instantMs, "America/Chicago")).toBe(
      contract.web_first.clock_chicago,
    );
    expect(web.at(-1)).toMatchObject({
      offsetMinutes: contract.web_last.offset_minutes,
      layer: contract.web_last.layer,
      label: contract.web_last.label,
    });
    expect(web.at(-1)!.instantMs).toBe(Date.parse(contract.web_last.instant));
    expect(formatRadarClock(web.at(-1)!.instantMs, "America/Chicago")).toBe(
      contract.web_last.clock_chicago,
    );
    const applet = appletRadarFrames(now);
    expect(applet).toHaveLength(contract.applet_frames);
    expect(applet[0].offsetMinutes).toBe(contract.applet_first_offset);
    expect(applet.at(-1)?.label).toBe("Latest scan");
    const lookback = contract.radar_lookback;
    const web2h = webRadarFramesFor(2, now);
    expect(web2h).toHaveLength(lookback.web_2h_frames);
    expect(web2h[0].offsetMinutes).toBe(lookback.web_2h_first_offset);
    const web3h = webRadarFramesFor(3, now);
    expect(web3h).toHaveLength(lookback.web_3h_frames);
    expect(web3h[0].offsetMinutes).toBe(lookback.web_3h_first_offset);
    const applet2h = appletRadarFramesFor(2, now);
    expect(applet2h).toHaveLength(lookback.applet_2h_frames);
    expect(applet2h[0].offsetMinutes).toBe(lookback.applet_2h_first_offset);
    const applet3h = appletRadarFramesFor(3, now);
    expect(applet3h).toHaveLength(lookback.applet_3h_frames);
    expect(applet3h[0].offsetMinutes).toBe(lookback.applet_3h_first_offset);
    const intervals = contract.radar_intervals_ms;
    expect(webRadarIntervalMs(1)).toBe(intervals.web_1x);
    expect(webRadarIntervalMs(2)).toBe(intervals.web_2x);
    expect(webRadarIntervalMs(4)).toBe(intervals.web_4x);
    expect(appletRadarIntervalMs(1)).toBe(intervals.applet_1x);
    expect(appletRadarIntervalMs(2)).toBe(intervals.applet_2x);
    expect(appletRadarIntervalMs(4)).toBe(intervals.applet_4x);
    expect(PLAYBACK_PENDING_STALL_MS).toBe(contract.playback_pending_stall_ms);
    expect(formatRadarClock(web[0].instantMs, "America/Chicago")).toBe(
      contract.web_first.clock_chicago,
    );
    expect(
      nextPlaybackStep([50, 40, 30, 0], new Set([0, 50]), new Set([40]), 50),
    ).toEqual({ kind: "wait" });
    expect(
      nextPlaybackStep([50, 40, 30, 0], new Set([0, 50, 40]), new Set(), 50),
    ).toEqual({ kind: "advance", offsetMinutes: 40 });
  });

  it("matches relief band heights and ortho fit", () => {
    for (const band of contract.relief.bands) {
      expect(bandHeight(band.r, band.g, band.b)).toBeCloseTo(band.height);
    }
    const cover = fitOrthoHalfExtents(
      contract.relief.fit_cover.half_w,
      contract.relief.fit_cover.half_h,
      contract.relief.fit_cover.aspect,
      "cover",
    );
    expect(cover.halfW).toBeCloseTo(contract.relief.fit_cover.out_half_w);
    expect(cover.halfH).toBeCloseTo(contract.relief.fit_cover.out_half_h);
    const contain = fitOrthoHalfExtents(
      contract.relief.fit_contain.half_w,
      contract.relief.fit_contain.half_h,
      contract.relief.fit_contain.aspect,
      "contain",
    );
    expect(contain.halfW).toBeCloseTo(contract.relief.fit_contain.out_half_w);
    expect(contain.halfH).toBeCloseTo(contract.relief.fit_contain.out_half_h);
  });
});
