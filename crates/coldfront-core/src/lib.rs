// SPDX-License-Identifier: GPL-3.0-only

//! Shared Coldfront domain logic.
//!
//! The COSMIC applet calls this crate directly. The web app keeps a parallel
//! TypeScript implementation and both run the JSON fixtures in `fixtures/`.

pub mod air;
pub mod alerts;
pub mod chart;
pub mod client;
pub mod conditions;
pub mod error;
pub mod forecast;
pub mod geocode;
pub mod location;
pub mod place;
pub mod pollen;
pub mod radar;
pub mod relief;
pub mod units;
pub mod weather;
pub mod zipcode;

pub use air::{
    AIR_NOW_BASE, AIR_QUALITY_BASE, AIRNOW_HOME, AirDay, AirNowCurrent, AirPollenConnector,
    AirPollenOutlookAir, AirPollenOutlookParts, AirQuality, AirReading, AqiCategory, POLLUTANTS,
    Pollutant, air_daily_peaks, air_hourly_next24, air_now_url, air_pollen_outlook,
    air_pollen_outlook_parts, air_quality_url, aqi_category, aqi_oneliner, aqi_swatch_rgb,
    dominant_pollutant, format_air_caption, format_air_facts_line, parse_air_now,
    parse_air_quality, round_air_coordinates, round_aqi,
};
pub use alerts::{Alert, alert_start_time, format_alert_time, parse_alerts};
pub use chart::{ChartPoint, RangePlacement, chart_points, range_placement};
pub use client::{HttpClient, forecast_url};
pub use conditions::{
    PRECIP_MM_THRESHOLD, PRECIP_PROB_THRESHOLD, cloud_cover_category,
    cloud_cover_from_weather_code, compass_direction_16, current_display_condition,
    day_header_label, day_list_label, daytime_display_condition, daytime_summary,
    daytime_wind_direction_degrees, display_icon_for_condition, format_hour_wind_strip,
    format_wind_readout, hour_display_condition, mean_wind_direction_degrees, nighttime_summary,
    wind_vane_rotation_degrees,
};
pub use error::Error;
pub use forecast::{
    Day, Forecast, Hour, day_label, format_as_of, format_clock_time, format_precip_amount_mm,
    hour_label, next_hours, parse_open_meteo,
};
pub use geocode::{
    GEOCODE_QUERY_MAX_LEN, GeocodeHit, format_geocode_label, geocode_query_allowed, geocode_url,
    parse_geocode_search, place_from_geocode_hit, state_abbreviation,
};
pub use location::{
    RouteTarget, coordinates_match, has_resolved_coordinates, is_zip_lookup, location_path,
    parse_route_path, place_from_coordinates,
};
pub use place::{Place, parse_zippopotam};
pub use pollen::{
    ATMOSPORE_BASE, ATMOSPORE_HOME, PollenBand, PollenDay, PollenForecast, PollenReading,
    PollenSpecies, PollenType, format_pollen_grains, parse_pollen, pollen_band,
    pollen_species_has_signal, pollen_today_utc, pollen_url, pollen_worst_band,
    round_pollen_grains,
};
pub use radar::{
    APPLET_RADAR_INTERVAL_MS, APPLET_RADAR_STEP_MINUTES, APPLET_ZOOM_MAX, APPLET_ZOOM_MIN,
    DecodedTile, GestureCamera, IEM_TILE_ORIGIN, LIVE_TILE_MARGIN, MAP_DISPLAY_HEIGHT,
    MAP_DISPLAY_WIDTH, MapCamera, MapViewport, PLAYBACK_PENDING_STALL_MS, RadarFrame,
    RadarLookback, RadarSpeed, Raster, SnapshotTransform, TILE_SIZE, TileCamera, TileFallback,
    TilePoint, TileWindow, WEB_RADAR_INTERVAL_MS, WEB_RADAR_STEP_MINUTES, applet_radar_frames,
    applet_radar_frames_at, applet_radar_frames_for, applet_radar_frames_lookback,
    applet_radar_interval_ms, compose_radar_map, compose_viewport, compose_viewport_ground,
    compose_viewport_radar_layer, decode_map_tile, format_radar_clock, iem_tile_retry_url,
    iem_tile_url, lat_lon_to_tile, map_background, map_viewport, maptiler_style, maptiler_tile_url,
    osm_tile_url, pin_mercator, radar_frame_at, radar_frame_instant, radar_layer, scale_raster,
    snapshot_transform, tile_camera, tile_fallbacks, tile_window, web_radar_frames,
    web_radar_frames_at, web_radar_frames_for, web_radar_frames_lookback, web_radar_interval_ms,
    world_to_screen, zoom_toward,
};
pub use relief::{
    DEFAULT_COLS, DEFAULT_PITCH, DEFAULT_ROWS, DEFAULT_YAW, EchoField, EchoSample, OrthoFit,
    ReliefCamera, band_height, build_echo_field, clamp_relief_distance, clamp_relief_pitch,
    default_relief_camera, denoise_radar, denoise_radar_png, echo_grid, fit_ortho_half_extents,
    hue_degrees, relief_camera_locked, render_relief, render_relief_with_pin, sample_echoes,
};
pub use units::{
    celsius_to_fahrenheit, display_temperature, display_wind_mph, kmh_to_mph,
    round_half_away_from_zero,
};
pub use weather::{WeatherInfo, describe, display_icon, symbolic_icon};
pub use zipcode::is_us_zip;
