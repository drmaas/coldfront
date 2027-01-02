// SPDX-License-Identifier: GPL-3.0-only

//! Both clients run these fixtures. The numbers live in `fixtures/contract.json`.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use coldfront_core::air::{AirQuality, AirReading, Pollutant};
use coldfront_core::forecast::{Current, Forecast, Hour};
use coldfront_core::pollen::{PollenBand, PollenSpecies, PollenType};
use coldfront_core::{
    LIVE_TILE_MARGIN, OrthoFit, PLAYBACK_PENDING_STALL_MS, RadarLookback, RadarSpeed, RouteTarget,
    air_daily_peaks, air_hourly_next24, air_pollen_outlook, air_quality_url, alert_start_time,
    applet_radar_frames_at, applet_radar_frames_for, applet_radar_interval_ms, aqi_category,
    aqi_oneliner, band_height, chart_points, cloud_cover_category, compass_direction_16,
    current_display_condition, day_header_label, day_label, day_list_label,
    daytime_display_condition, daytime_summary, describe, display_icon, display_temperature,
    display_wind_mph, dominant_pollutant, fit_ortho_half_extents, forecast_url, format_alert_time,
    format_as_of, format_clock_time, format_pollen_grains, format_radar_clock,
    hour_display_condition, hour_label, iem_tile_retry_url, iem_tile_url, is_us_zip, is_zip_lookup,
    lat_lon_to_tile, location_path, next_hours, nighttime_summary, parse_air_now,
    parse_air_quality, parse_alerts, parse_geocode_search, parse_open_meteo, parse_pollen,
    parse_route_path, parse_zippopotam, place_from_geocode_hit, pollen_band,
    pollen_species_has_signal, pollen_url, pollen_worst_band, range_placement,
    round_air_coordinates, round_aqi, round_half_away_from_zero, round_pollen_grains,
    tile_fallbacks, tile_window, web_radar_frames_at, web_radar_frames_for, web_radar_interval_ms,
    wind_vane_rotation_degrees,
};
use serde_json::Value;

fn fixture(name: &str) -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("fixtures")
        .join(name);
    fs::read(&path).unwrap_or_else(|err| panic!("read {}: {err}", path.display()))
}

fn contract() -> Value {
    serde_json::from_slice(&fixture("contract.json")).expect("contract json")
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 0.001, "{actual} != {expected}");
}

fn query_params(query: &str) -> BTreeMap<String, String> {
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| match pair.split_once('=') {
            Some((key, value)) => (key.to_string(), value.to_string()),
            None => (pair.to_string(), String::new()),
        })
        .collect()
}

#[test]
fn open_meteo_forecast_query_matches_the_contract() {
    let contract = contract();
    let spec = &contract["open_meteo"];
    let url = forecast_url(45.071, -92.9391);
    let (base, query) = url.split_once('?').expect("forecast url has a query");
    assert_eq!(base, spec["base"].as_str().unwrap());
    let mut expected: BTreeMap<String, String> = spec["params"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(key, value)| (key.clone(), value.as_str().unwrap().to_string()))
        .collect();
    expected.insert("latitude".into(), "45.071".into());
    expected.insert("longitude".into(), "-92.9391".into());
    assert_eq!(query_params(query), expected);
}

#[test]
fn geocode_and_location_rules_match_the_contract() {
    let contract = contract();
    let geocode = &contract["geocode"];
    assert!(!is_zip_lookup("Eureka, CA"));
    assert!(is_zip_lookup(geocode["eureka_ca_zip"].as_str().unwrap()));
    let hits = parse_geocode_search(&fixture("geocode-eureka.json")).unwrap();
    let place = place_from_geocode_hit(&hits[0]);
    assert_eq!(place.zip, geocode["eureka_ca_zip"].as_str().unwrap());
    assert_eq!(place.city, geocode["eureka_ca_city"].as_str().unwrap());
    assert_eq!(
        place.state_abbreviation,
        geocode["eureka_ca_state"].as_str().unwrap()
    );
    close(
        place.latitude,
        geocode["eureka_ca_latitude"].as_f64().unwrap(),
    );
    close(
        place.longitude,
        geocode["eureka_ca_longitude"].as_f64().unwrap(),
    );
    assert_eq!(location_path(&place), format!("/{}", place.zip));
    assert_eq!(parse_route_path("/95501"), RouteTarget::Zip("95501".into()));
}

#[test]
fn zip_rules_match_the_contract() {
    let zips = &contract()["zips"];
    for value in zips["valid"].as_array().unwrap() {
        assert!(is_us_zip(value.as_str().unwrap()), "{value}");
    }
    for value in zips["invalid"].as_array().unwrap() {
        assert!(!is_us_zip(value.as_str().unwrap()), "{value}");
    }
}

#[test]
fn place_forecast_and_labels_match_the_contract() {
    let contract = contract();
    let place = parse_zippopotam(&fixture("zippopotam-55115.json")).unwrap();
    let expected_place = &contract["place"];
    assert_eq!(place.zip, expected_place["zip"].as_str().unwrap());
    assert_eq!(place.city, expected_place["city"].as_str().unwrap());
    assert_eq!(place.state, expected_place["state"].as_str().unwrap());
    assert_eq!(
        place.state_abbreviation,
        expected_place["state_abbreviation"].as_str().unwrap()
    );
    close(place.latitude, expected_place["latitude"].as_f64().unwrap());
    close(
        place.longitude,
        expected_place["longitude"].as_f64().unwrap(),
    );

    let forecast = parse_open_meteo(&fixture("open-meteo-55115.json")).unwrap();
    let current = &contract["current"];
    assert_eq!(forecast.timezone, "America/Chicago");
    assert_eq!(forecast.current.time, current["time"].as_str().unwrap());
    close(
        forecast.current.temperature_c,
        current["temperature_c"].as_f64().unwrap(),
    );
    close(
        forecast.current.apparent_c,
        current["apparent_c"].as_f64().unwrap(),
    );
    assert_eq!(
        forecast.current.humidity,
        current["humidity"].as_i64().unwrap() as i32
    );
    close(
        forecast.current.wind_kmh,
        current["wind_kmh"].as_f64().unwrap(),
    );
    assert_eq!(
        forecast.current.weather_code,
        current["weather_code"].as_i64().unwrap() as i32
    );
    assert_eq!(
        forecast.hourly.len(),
        contract["hourly_count"].as_u64().unwrap() as usize
    );
    assert_eq!(
        forecast.daily.len(),
        contract["daily_count"].as_u64().unwrap() as usize
    );

    let info = current_display_condition(&forecast);
    assert_eq!(info.label, current["label"].as_str().unwrap());
    assert_eq!(info.icon, current["icon"].as_str().unwrap());
    assert_eq!(
        forecast.current.is_day,
        current["is_day"].as_bool().unwrap()
    );
    let icons = &contract["display_icons"];
    assert_eq!(
        display_icon("mainly-clear", true),
        icons["mainly_clear_day"].as_str().unwrap()
    );
    assert_eq!(
        display_icon("clear", false),
        icons["clear_night"].as_str().unwrap()
    );
    assert_eq!(
        display_icon("partly-cloudy", false),
        icons["partly_cloudy_night"].as_str().unwrap()
    );
    assert_eq!(
        display_icon("rain", false),
        icons["rain_night"].as_str().unwrap()
    );

    let hours = next_hours(&forecast, 24);
    assert_eq!(hours.len(), 24);
    assert_eq!(hours[0].time, contract["next_hour_time"].as_str().unwrap());
    assert_eq!(
        hours[0].precip_probability,
        Some(contract["next_hour0_pop"].as_i64().unwrap() as i32)
    );
    assert!(hours[0].is_day);
    assert!(!hours[1].is_day);
    let labels: Vec<String> = hours
        .iter()
        .take(9)
        .enumerate()
        .map(|(index, hour)| hour_label(&hour.time, index == 0))
        .collect();
    let expected_labels: Vec<&str> = contract["next_hour_labels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert_eq!(labels, expected_labels);
    assert_eq!(format_as_of(&forecast.current.time), "4:45 PM");

    let today = &forecast.current.time[..10];
    let day_labels: Vec<String> = forecast
        .daily
        .iter()
        .map(|day| day_label(&day.date, today))
        .collect();
    let expected_days: Vec<&str> = contract["day_labels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert_eq!(day_labels, expected_days);
    let daily0 = &contract["daily0"];
    close(
        forecast.daily[0].temp_max_c,
        daily0["max_c"].as_f64().unwrap(),
    );
    close(
        forecast.daily[0].temp_min_c,
        daily0["min_c"].as_f64().unwrap(),
    );
    assert_eq!(
        forecast.daily[0].precip_probability,
        daily0["pop"].as_i64().unwrap() as i32
    );
    assert_eq!(
        forecast.daily[0].weather_code,
        daily0["code"].as_i64().unwrap() as i32
    );
    close(
        forecast.daily[0].precip_sum_mm.unwrap(),
        daily0["precip_sum_mm"].as_f64().unwrap(),
    );
    close(
        forecast.daily[0].wind_max_kmh.unwrap(),
        daily0["wind_max_kmh"].as_f64().unwrap(),
    );
    assert_eq!(
        format_clock_time(forecast.daily[0].sunrise.as_deref().unwrap()),
        Some(daily0["sunrise"].as_str().unwrap().to_string())
    );
    assert_eq!(
        format_clock_time(forecast.daily[0].sunset.as_deref().unwrap()),
        Some(daily0["sunset"].as_str().unwrap().to_string())
    );
    assert_eq!(
        forecast.daily[0].humidity_mean,
        Some(daily0["humidity_mean"].as_i64().unwrap() as i32)
    );
    assert_eq!(
        forecast.daily[4].precip_probability,
        contract["daily4_pop"].as_i64().unwrap() as i32
    );

    let display = &contract["display"];
    assert_eq!(
        display_temperature(forecast.current.temperature_c, true),
        display["temp_f"].as_i64().unwrap() as i32
    );
    assert_eq!(
        display_temperature(forecast.current.apparent_c, true),
        display["apparent_f"].as_i64().unwrap() as i32
    );
    assert_eq!(
        display_temperature(forecast.current.temperature_c, false),
        display["temp_c"].as_i64().unwrap() as i32
    );
    assert_eq!(
        display_wind_mph(forecast.current.wind_kmh),
        display["wind_mph"].as_i64().unwrap() as i32
    );
    let rounding = &contract["rounding"];
    assert_eq!(
        round_half_away_from_zero(rounding["input"].as_f64().unwrap()),
        rounding["away_from_zero"].as_i64().unwrap() as i32
    );

    let chart = &contract["chart"];
    let values: Vec<f64> = chart["values"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_f64().unwrap())
        .collect();
    let points = chart_points(
        &values,
        chart["column_width"].as_f64().unwrap(),
        chart["height"].as_f64().unwrap(),
        chart["pad"].as_f64().unwrap(),
    );
    let expected_points = chart["points"].as_array().unwrap();
    assert_eq!(points.len(), expected_points.len());
    for (point, expected) in points.iter().zip(expected_points) {
        close(point.x, expected["x"].as_f64().unwrap());
        close(point.y, expected["y"].as_f64().unwrap());
    }
    let range = &chart["range"];
    let bar = range_placement(
        range["low"].as_f64().unwrap(),
        range["high"].as_f64().unwrap(),
        range["scale_min"].as_f64().unwrap(),
        range["scale_max"].as_f64().unwrap(),
    );
    close(bar.left, range["left"].as_f64().unwrap());
    close(bar.width, range["width"].as_f64().unwrap());
    let equal = &chart["equal_range"];
    let equal_bar = range_placement(
        equal["low"].as_f64().unwrap(),
        equal["high"].as_f64().unwrap(),
        equal["scale_min"].as_f64().unwrap(),
        equal["scale_max"].as_f64().unwrap(),
    );
    close(equal_bar.left, equal["left"].as_f64().unwrap());
    close(equal_bar.width, equal["width"].as_f64().unwrap());
}

#[test]
fn conditions_helpers_match_the_contract() {
    let conditions = &contract()["conditions"];
    let degrees = conditions["compass_e_deg"].as_f64().unwrap();
    assert_eq!(
        compass_direction_16(degrees),
        conditions["compass_e"].as_str().unwrap()
    );
    close(
        wind_vane_rotation_degrees(degrees),
        conditions["vane_from_e"].as_f64().unwrap(),
    );
    let today = "2026-11-17";
    assert_eq!(
        day_header_label(today, today),
        conditions["header_today"].as_str().unwrap()
    );
    assert_eq!(
        day_list_label(today, "2026-11-18"),
        conditions["list_tue"].as_str().unwrap()
    );
    let hour = Hour {
        time: "2026-12-05T12:00".into(),
        temperature_c: 5.0,
        weather_code: 71,
        precip_probability: Some(9),
        is_day: true,
        cloud_cover_percent: 40.0,
        wind_kmh: 8.0,
        wind_direction_deg: Some(90.0),
        precipitation_mm: Some(0.0),
        visibility_m: Some(10_000.0),
    };
    assert_eq!(
        hour_display_condition(&hour).label,
        conditions["low_pop_snow_label"].as_str().unwrap()
    );
    assert_eq!(cloud_cover_category(40.0, true).label, "Partly cloudy");
    assert_eq!(
        cloud_cover_category(5.0, false).label,
        conditions["clear_night_label"].as_str().unwrap()
    );

    let forecast = parse_open_meteo(&fixture("open-meteo-55115.json")).unwrap();
    let date = forecast.daily[0].date.clone();
    assert_eq!(
        daytime_display_condition(&forecast, &date).label,
        conditions["daily0_derived_label"].as_str().unwrap()
    );
    let night_summary = nighttime_summary(&forecast, &date, true);
    assert!(
        night_summary.contains(conditions["night_summary_low_f"].as_str().unwrap()),
        "{night_summary}"
    );
    assert!(
        night_summary.contains(conditions["night_summary_low_fragment"].as_str().unwrap()),
        "{night_summary}"
    );

    let cloudy = Hour {
        time: "2026-06-01T12:00".into(),
        temperature_c: 10.0,
        weather_code: 3,
        precip_probability: Some(0),
        is_day: true,
        cloud_cover_percent: 82.0,
        wind_kmh: 5.0,
        wind_direction_deg: Some(0.0),
        precipitation_mm: Some(0.0),
        visibility_m: Some(10_000.0),
    };
    let overcast = Hour {
        cloud_cover_percent: 92.0,
        time: "2026-06-01T13:00".into(),
        ..cloudy.clone()
    };
    let vote_forecast = Forecast {
        latitude: 0.0,
        longitude: 0.0,
        timezone: "UTC".into(),
        current: Current {
            time: "2026-06-01T12:00".into(),
            temperature_c: 10.0,
            apparent_c: 10.0,
            humidity: 50,
            wind_kmh: 5.0,
            wind_direction_deg: None,
            weather_code: 3,
            is_day: true,
        },
        hourly: vec![cloudy, overcast],
        daily: vec![],
    };
    assert_eq!(
        daytime_display_condition(&vote_forecast, "2026-06-01").label,
        conditions["vote_overcast_label"].as_str().unwrap()
    );
    let rain = Hour {
        time: "2026-06-01T11:00".into(),
        temperature_c: 10.0,
        weather_code: 61,
        precip_probability: Some(35),
        is_day: true,
        cloud_cover_percent: 80.0,
        wind_kmh: 5.0,
        wind_direction_deg: Some(0.0),
        precipitation_mm: Some(0.0),
        visibility_m: Some(10_000.0),
    };
    let partly = Hour {
        cloud_cover_percent: 35.0,
        weather_code: 3,
        time: "2026-06-01T12:00".into(),
        precip_probability: Some(0),
        ..rain.clone()
    };
    let tie_forecast = Forecast {
        hourly: vec![rain, partly],
        ..vote_forecast.clone()
    };
    assert_eq!(
        daytime_display_condition(&tie_forecast, "2026-06-01").label,
        conditions["vote_tie_winner_label"].as_str().unwrap()
    );
    let day_summary = daytime_summary(&forecast, &date, true);
    assert!(
        day_summary.contains(conditions["day0_summary_high_f"].as_str().unwrap()),
        "{day_summary}"
    );
}

#[test]
fn weather_codes_match_the_contract() {
    for row in contract()["codes"].as_array().unwrap() {
        let info = describe(row["code"].as_i64().unwrap() as i32);
        assert_eq!(info.label, row["label"].as_str().unwrap());
        assert_eq!(info.icon, row["icon"].as_str().unwrap());
    }
}

#[test]
fn alerts_parse_empty_and_a_wind_advisory() {
    let empty = parse_alerts(&fixture("nws-alerts-empty.json")).unwrap();
    assert!(empty.is_empty());
    let alerts = parse_alerts(&fixture("nws-alerts-wind.json")).unwrap();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].event, "Wind Advisory");
    assert_eq!(alerts[0].severity, "Moderate");
    assert_eq!(alerts[0].urgency, "Expected");
    assert!(alerts[0].description.contains("West winds"));
    assert_eq!(alerts[0].onset, "2026-11-17T16:00:00-06:00");
    assert_eq!(alerts[0].ends, "2026-11-17T21:00:00-06:00");
    assert_eq!(alerts[0].sender_name, "NWS Twin Cities MN");
    assert!(alerts[0].instruction.contains("high profile"));
}

#[test]
fn alert_times_match_the_contract() {
    let contract = contract();
    for row in contract["alert_time"].as_array().unwrap() {
        assert_eq!(
            format_alert_time(row["input"].as_str().unwrap()),
            row["label"].as_str().unwrap()
        );
    }
    for row in contract["alert_start"].as_array().unwrap() {
        let actual = alert_start_time(
            row["onset"].as_str().unwrap(),
            row["headline"].as_str().unwrap(),
        );
        assert_eq!(actual.as_deref(), row["label"].as_str());
    }
}

#[test]
fn radar_tiles_and_frames_match_the_contract() {
    let contract = contract();
    let tile = &contract["tile"];
    let point = lat_lon_to_tile(
        contract["place"]["latitude"].as_f64().unwrap(),
        contract["place"]["longitude"].as_f64().unwrap(),
        tile["zoom"].as_u64().unwrap() as u32,
    );
    assert_eq!(point.x, tile["x"].as_u64().unwrap() as u32);
    assert_eq!(point.y, tile["y"].as_u64().unwrap() as u32);
    assert_eq!(point.pixel_x, tile["pixel_x"].as_u64().unwrap() as u32);
    assert_eq!(point.pixel_y, tile["pixel_y"].as_u64().unwrap() as u32);
    assert_eq!(
        iem_tile_url("q2-hsr-900913", point.zoom, point.x, point.y),
        tile["url"].as_str().unwrap()
    );
    assert_eq!(
        iem_tile_retry_url(tile["url"].as_str().unwrap(), 1),
        tile["retry_url"].as_str().unwrap()
    );
    assert_eq!(
        LIVE_TILE_MARGIN,
        contract["live_tile_margin"].as_u64().unwrap() as u32
    );
    let fallbacks = &contract["tile_fallbacks"];
    let interior = &fallbacks["interior"];
    let list = tile_fallbacks(
        interior["zoom"].as_u64().unwrap() as u32,
        interior["x"].as_u64().unwrap() as u32,
        interior["y"].as_u64().unwrap() as u32,
    );
    let expected = interior["entries"].as_array().unwrap();
    assert_eq!(list.len(), expected.len());
    for (actual, want) in list.iter().zip(expected) {
        assert_eq!(actual.zoom, want["zoom"].as_u64().unwrap() as u32);
        assert_eq!(actual.x, want["x"].as_u64().unwrap() as u32);
        assert_eq!(actual.y, want["y"].as_u64().unwrap() as u32);
        assert_eq!(actual.src_x, want["src_x"].as_u64().unwrap() as u32);
        assert_eq!(actual.src_y, want["src_y"].as_u64().unwrap() as u32);
        assert_eq!(actual.src_w, want["src_w"].as_u64().unwrap() as u32);
        assert_eq!(actual.src_h, want["src_h"].as_u64().unwrap() as u32);
        assert_eq!(actual.dest_x, want["dest_x"].as_u64().unwrap() as u32);
        assert_eq!(actual.dest_y, want["dest_y"].as_u64().unwrap() as u32);
        assert_eq!(actual.dest_w, want["dest_w"].as_u64().unwrap() as u32);
        assert_eq!(actual.dest_h, want["dest_h"].as_u64().unwrap() as u32);
    }
    let min_zoom = &fallbacks["min_zoom"];
    let min_list = tile_fallbacks(
        min_zoom["zoom"].as_u64().unwrap() as u32,
        min_zoom["x"].as_u64().unwrap() as u32,
        min_zoom["y"].as_u64().unwrap() as u32,
    );
    assert_eq!(min_list.len(), min_zoom["count"].as_u64().unwrap() as usize);
    assert_eq!(
        min_list[0].zoom,
        min_zoom["first_zoom"].as_u64().unwrap() as u32
    );
    let max_zoom = &fallbacks["max_zoom"];
    let max_list = tile_fallbacks(
        max_zoom["zoom"].as_u64().unwrap() as u32,
        max_zoom["x"].as_u64().unwrap() as u32,
        max_zoom["y"].as_u64().unwrap() as u32,
    );
    assert_eq!(max_list.len(), max_zoom["count"].as_u64().unwrap() as usize);
    assert_eq!(
        max_list[0].zoom,
        max_zoom["first_zoom"].as_u64().unwrap() as u32
    );

    let window = &contract["window"];
    let grid = tile_window(
        contract["place"]["latitude"].as_f64().unwrap(),
        contract["place"]["longitude"].as_f64().unwrap(),
        window["zoom"].as_u64().unwrap() as u32,
        window["span"].as_u64().unwrap() as u32,
        window["span"].as_u64().unwrap() as u32,
    );
    assert_eq!(grid.origin_x, window["origin_x"].as_u64().unwrap() as u32);
    assert_eq!(grid.origin_y, window["origin_y"].as_u64().unwrap() as u32);
    assert_eq!(grid.pin_x, window["pin_x"].as_u64().unwrap() as u32);
    assert_eq!(grid.pin_y, window["pin_y"].as_u64().unwrap() as u32);

    let now: jiff::Timestamp = contract["radar_now"]
        .as_str()
        .unwrap()
        .parse()
        .expect("radar_now");
    let web = web_radar_frames_at(now);
    assert_eq!(web.len(), contract["web_frames"].as_u64().unwrap() as usize);
    assert_eq!(
        web[0].offset_minutes,
        contract["web_first"]["offset_minutes"].as_u64().unwrap() as u32
    );
    assert_eq!(
        web[0].layer,
        contract["web_first"]["layer"].as_str().unwrap()
    );
    assert_eq!(
        web[0].label,
        contract["web_first"]["label"].as_str().unwrap()
    );
    assert_eq!(
        web[0].instant.to_string(),
        contract["web_first"]["instant"].as_str().unwrap()
    );
    assert_eq!(
        format_radar_clock(web[0].instant, Some("America/Chicago")),
        contract["web_first"]["clock_chicago"].as_str().unwrap()
    );
    let last = web.last().unwrap();
    assert_eq!(
        last.offset_minutes,
        contract["web_last"]["offset_minutes"].as_u64().unwrap() as u32
    );
    assert_eq!(last.layer, contract["web_last"]["layer"].as_str().unwrap());
    assert_eq!(last.label, contract["web_last"]["label"].as_str().unwrap());
    assert_eq!(
        last.instant.to_string(),
        contract["web_last"]["instant"].as_str().unwrap()
    );
    assert_eq!(
        format_radar_clock(last.instant, Some("America/Chicago")),
        contract["web_last"]["clock_chicago"].as_str().unwrap()
    );

    let applet = applet_radar_frames_at(now);
    assert_eq!(
        applet.len(),
        contract["applet_frames"].as_u64().unwrap() as usize
    );
    assert_eq!(
        applet[0].offset_minutes,
        contract["applet_first_offset"].as_u64().unwrap() as u32
    );
    assert_eq!(applet.last().unwrap().label, "Latest scan");

    let lookback = &contract["radar_lookback"];
    let web_2h = web_radar_frames_for(RadarLookback::Hours2, now);
    assert_eq!(
        web_2h.len(),
        lookback["web_2h_frames"].as_u64().unwrap() as usize
    );
    assert_eq!(
        web_2h[0].offset_minutes,
        lookback["web_2h_first_offset"].as_u64().unwrap() as u32
    );
    let web_3h = web_radar_frames_for(RadarLookback::Hours3, now);
    assert_eq!(
        web_3h.len(),
        lookback["web_3h_frames"].as_u64().unwrap() as usize
    );
    assert_eq!(
        web_3h[0].offset_minutes,
        lookback["web_3h_first_offset"].as_u64().unwrap() as u32
    );
    let applet_2h = applet_radar_frames_for(RadarLookback::Hours2, now);
    assert_eq!(
        applet_2h.len(),
        lookback["applet_2h_frames"].as_u64().unwrap() as usize
    );
    assert_eq!(
        applet_2h[0].offset_minutes,
        lookback["applet_2h_first_offset"].as_u64().unwrap() as u32
    );
    let applet_3h = applet_radar_frames_for(RadarLookback::Hours3, now);
    assert_eq!(
        applet_3h.len(),
        lookback["applet_3h_frames"].as_u64().unwrap() as usize
    );
    assert_eq!(
        applet_3h[0].offset_minutes,
        lookback["applet_3h_first_offset"].as_u64().unwrap() as u32
    );

    let intervals = &contract["radar_intervals_ms"];
    assert_eq!(
        web_radar_interval_ms(RadarSpeed::X1),
        intervals["web_1x"].as_u64().unwrap() as u32
    );
    assert_eq!(
        web_radar_interval_ms(RadarSpeed::X2),
        intervals["web_2x"].as_u64().unwrap() as u32
    );
    assert_eq!(
        web_radar_interval_ms(RadarSpeed::X4),
        intervals["web_4x"].as_u64().unwrap() as u32
    );
    assert_eq!(
        applet_radar_interval_ms(RadarSpeed::X1),
        intervals["applet_1x"].as_u64().unwrap() as u32
    );
    assert_eq!(
        applet_radar_interval_ms(RadarSpeed::X2),
        intervals["applet_2x"].as_u64().unwrap() as u32
    );
    assert_eq!(
        applet_radar_interval_ms(RadarSpeed::X4),
        intervals["applet_4x"].as_u64().unwrap() as u32
    );
    assert_eq!(
        PLAYBACK_PENDING_STALL_MS,
        contract["playback_pending_stall_ms"].as_u64().unwrap() as u32
    );
}

#[test]
fn pollen_rules_and_parse_match_the_contract() {
    let contract = contract();
    let pollen = &contract["pollen"];
    assert_eq!(
        coldfront_core::ATMOSPORE_HOME,
        pollen["home"].as_str().unwrap()
    );

    let bands = pollen["bands"].as_array().unwrap();
    assert_eq!(bands.len(), PollenBand::ALL.len());
    for (band, row) in PollenBand::ALL.iter().zip(bands) {
        assert_eq!(band.id(), row["id"].as_str().unwrap());
        assert_eq!(band.name(), row["label"].as_str().unwrap());
        assert_eq!(u64::from(band.rank()), row["rank"].as_u64().unwrap());
        let swatch = row["swatch"].as_array().unwrap();
        let (red, green, blue) = band.swatch_rgb();
        assert_eq!(
            vec![u64::from(red), u64::from(green), u64::from(blue)],
            swatch
                .iter()
                .map(|value| value.as_u64().unwrap())
                .collect::<Vec<_>>()
        );
        assert_eq!(band.advice(), row["advice"].as_str().unwrap());
    }

    for row in pollen["normalization"].as_array().unwrap() {
        let band = pollen_band(row["raw"].as_str().unwrap()).expect("band");
        assert_eq!(band.id(), row["band"].as_str().unwrap());
    }
    for raw in pollen["unknown"].as_array().unwrap() {
        assert!(pollen_band(raw.as_str().unwrap()).is_none(), "{raw}");
    }

    let types = pollen["types"].as_array().unwrap();
    for (pollen_type, row) in PollenType::ALL.iter().zip(types) {
        assert_eq!(pollen_type.label(), row["label"].as_str().unwrap());
    }

    let worst = &pollen["worst"];
    let bands: Vec<Option<PollenBand>> = worst["bands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().and_then(pollen_band))
        .collect();
    assert_eq!(
        pollen_worst_band(&bands).map(PollenBand::id),
        Some(worst["worst"].as_str().unwrap())
    );

    for row in pollen["grains"].as_array().unwrap() {
        let input = row["input"].as_f64().unwrap();
        assert_eq!(
            round_pollen_grains(input).unwrap(),
            row["rounded"].as_f64().unwrap()
        );
    }
    assert_eq!(format_pollen_grains(5.0), "5");
    assert_eq!(format_pollen_grains(12.46), "12.5");

    let spec = &pollen["url"];
    let url = pollen_url(
        spec["latitude"].as_f64().unwrap(),
        spec["longitude"].as_f64().unwrap(),
        spec["date"].as_str().unwrap(),
    );
    let (base, query) = url.split_once('?').expect("pollen query");
    assert_eq!(base, spec["base"].as_str().unwrap());
    let params = query_params(query);
    assert_eq!(
        params.get("lat").unwrap(),
        &spec["rounded_latitude"].as_f64().unwrap().to_string()
    );
    assert_eq!(
        params.get("lon").unwrap(),
        &spec["rounded_longitude"].as_f64().unwrap().to_string()
    );
    assert_eq!(params.get("dt").unwrap(), spec["date"].as_str().unwrap());
    for (key, value) in spec["params"].as_object().unwrap() {
        assert_eq!(params.get(key.as_str()).map(String::as_str), value.as_str());
    }

    let forecast = parse_pollen(&fixture("atmospore-pollen-55115.json")).expect("parse pollen");
    let parsed = &pollen["parse"];
    assert_eq!(
        forecast.days.len(),
        parsed["days"].as_u64().unwrap() as usize
    );
    assert_eq!(
        forecast.generated_at.as_deref(),
        parsed["generated_at"].as_str()
    );
    let today = &forecast.days[0];
    assert_eq!(today.date, parsed["day0_date"].as_str().unwrap());
    assert_eq!(
        today.overall.map(PollenBand::id),
        parsed["day0_overall"].as_str()
    );
    assert_eq!(
        today.worst_band().map(PollenBand::id),
        parsed["day0_worst"].as_str()
    );
    let expected_values = [
        parsed["day0_tree_value"].as_f64().unwrap(),
        parsed["day0_grass_value"].as_f64().unwrap(),
        parsed["day0_weed_value"].as_f64().unwrap(),
    ];
    for (reading, expected) in today.readings.iter().zip(expected_values) {
        assert_eq!(reading.value, Some(expected));
    }
    let names: Vec<&str> = today.species.iter().map(|row| row.name.as_str()).collect();
    let expected_names: Vec<&str> = parsed["species"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert_eq!(names, expected_names);
    let keys: Vec<&str> = today.species.iter().map(|row| row.key.as_str()).collect();
    let expected_keys: Vec<&str> = parsed["species_keys"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert_eq!(keys, expected_keys);
    let expected_bands: Vec<&str> = parsed["species_bands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    let bands: Vec<&str> = today.species.iter().map(|row| row.band.id()).collect();
    assert_eq!(bands, expected_bands);
    let expected_values: Vec<f64> = parsed["species_values"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_f64().unwrap())
        .collect();
    for row in pollen["signal"].as_array().unwrap() {
        let species = PollenSpecies {
            key: "k".into(),
            name: "K".into(),
            band: pollen_band(row["band"].as_str().unwrap()).expect("signal band"),
            value: row["value"].as_f64(),
        };
        assert_eq!(
            pollen_species_has_signal(&species),
            row["visible"].as_bool().unwrap(),
            "signal row {:?}",
            row
        );
    }

    let values: Vec<f64> = today
        .species
        .iter()
        .map(|row| row.value.unwrap_or_default())
        .collect();
    assert_eq!(values, expected_values);
}

#[test]
fn relief_bands_and_ortho_match_the_contract() {
    let relief = &contract()["relief"];
    for band in relief["bands"].as_array().unwrap() {
        let height = band_height(
            band["r"].as_u64().unwrap() as u8,
            band["g"].as_u64().unwrap() as u8,
            band["b"].as_u64().unwrap() as u8,
        )
        .expect("band");
        close(f64::from(height), band["height"].as_f64().unwrap());
    }
    let cover = &relief["fit_cover"];
    let (half_w, half_h) = fit_ortho_half_extents(
        cover["half_w"].as_f64().unwrap() as f32,
        cover["half_h"].as_f64().unwrap() as f32,
        cover["aspect"].as_f64().unwrap() as f32,
        OrthoFit::Cover,
    );
    close(f64::from(half_w), cover["out_half_w"].as_f64().unwrap());
    close(f64::from(half_h), cover["out_half_h"].as_f64().unwrap());
    let contain = &relief["fit_contain"];
    let (half_w, half_h) = fit_ortho_half_extents(
        contain["half_w"].as_f64().unwrap() as f32,
        contain["half_h"].as_f64().unwrap() as f32,
        contain["aspect"].as_f64().unwrap() as f32,
        OrthoFit::Contain,
    );
    close(f64::from(half_w), contain["out_half_w"].as_f64().unwrap());
    close(f64::from(half_h), contain["out_half_h"].as_f64().unwrap());
}

#[test]
fn air_quality_rules_match_the_contract() {
    let contract = contract();
    let air = &contract["air"];
    let spec = &contract["air_quality"];

    let url = air_quality_url(45.071, -92.9391);
    let (base, query) = url.split_once('?').expect("air query");
    assert_eq!(base, spec["base"].as_str().unwrap());
    let params: BTreeMap<String, String> = query
        .split('&')
        .filter_map(|pair| {
            pair.split_once('=')
                .map(|(key, value)| (key.to_string(), value.to_string()))
        })
        .collect();
    let expected: BTreeMap<String, String> = spec["params"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(key, value)| (key.clone(), value.as_str().unwrap().to_string()))
        .collect();
    assert_eq!(
        params.get("latitude").unwrap(),
        &spec["rounded_latitude"].as_f64().unwrap().to_string()
    );
    assert_eq!(
        params.get("longitude").unwrap(),
        &spec["rounded_longitude"].as_f64().unwrap().to_string()
    );
    for (key, value) in &expected {
        assert_eq!(
            params.get(key.as_str()).map(String::as_str),
            Some(value.as_str())
        );
    }

    for row in spec["coordinate_rounding"].as_array().unwrap() {
        let lat = row["latitude"].as_f64().unwrap();
        let lon = row["longitude"].as_f64().unwrap();
        let (rounded_lat, rounded_lon) = round_air_coordinates(lat, lon);
        assert_eq!(rounded_lat, row["rounded_latitude"].as_f64().unwrap());
        assert_eq!(rounded_lon, row["rounded_longitude"].as_f64().unwrap());
    }

    for row in air["category_edges"].as_array().unwrap() {
        if row["absent"].as_bool() == Some(true) {
            assert_eq!(round_aqi(Some(row["input"].as_f64().unwrap())), None);
            assert_eq!(round_aqi(None), None);
            continue;
        }
        let rounded = if let Some(explicit) = row.get("rounded") {
            explicit.as_i64().unwrap() as i32
        } else {
            round_aqi(Some(row["input"].as_f64().unwrap())).unwrap()
        };
        assert_eq!(
            aqi_category(rounded).name(),
            row["category"].as_str().unwrap()
        );
    }

    assert!(air["non_finite_absent"].as_bool().unwrap());
    assert_eq!(round_aqi(Some(f64::NAN)), None);

    let next24 = &air["hourly_next24"];
    let sample_hourly: Vec<AirReading> = next24["hourly"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| AirReading {
            time: row["time"].as_str().unwrap().into(),
            us_aqi: row.get("us_aqi").and_then(|value| value.as_f64()),
            components: [None; 6],
        })
        .collect();
    let quality = AirQuality {
        current: None,
        hourly: sample_hourly,
        daily: Vec::new(),
    };
    let next = air_hourly_next24(&quality, next24["anchor"].as_str().unwrap());
    assert_eq!(next.len(), next24["count"].as_u64().unwrap() as usize);
    assert_eq!(next[0].time, next24["first_time"].as_str().unwrap());

    let dominant = &air["dominant"];
    let reading = AirReading {
        time: "2026-01-01T00:00".into(),
        us_aqi: Some(dominant["us_aqi"].as_f64().unwrap()),
        components: [Some(40.0), Some(40.0), Some(20.0), None, None, None],
    };
    assert_eq!(
        dominant_pollutant(&reading).map(Pollutant::label),
        Some(dominant["winner"].as_str().unwrap())
    );

    let sample_rows: Vec<AirReading> = air["daily_sample"]["hourly"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| AirReading {
            time: row["time"].as_str().unwrap().into(),
            us_aqi: row.get("us_aqi").and_then(|value| value.as_f64()),
            components: [None; 6],
        })
        .collect();
    let peaks = air_daily_peaks(&sample_rows, 5);
    let expected_peaks = air["daily_sample"]["peaks"].as_array().unwrap();
    assert_eq!(peaks.len(), expected_peaks.len());
    for (peak, expected_row) in peaks.iter().zip(expected_peaks) {
        assert_eq!(peak.date, expected_row["date"].as_str().unwrap());
        assert_eq!(
            peak.max_aqi,
            Some(expected_row["max_aqi"].as_i64().unwrap() as i32)
        );
    }

    for (category, line) in air["oneliners"].as_object().unwrap() {
        let category = match category.as_str() {
            "Good" => aqi_category(0),
            "Moderate" => aqi_category(51),
            "Unhealthy for Sensitive Groups" => aqi_category(101),
            "Unhealthy" => aqi_category(151),
            "Very Unhealthy" => aqi_category(201),
            "Hazardous" => aqi_category(301),
            _ => panic!("unknown category"),
        };
        assert_eq!(aqi_oneliner(category, false), line.as_str().unwrap());
    }

    let outlook = air["pollen_outlook"].as_object().unwrap();
    for case in outlook["cases"].as_array().unwrap() {
        let air_cat = match case["air"].as_str().unwrap() {
            "Good" => aqi_category(0),
            "Moderate" => aqi_category(51),
            "Unhealthy for Sensitive Groups" => aqi_category(101),
            "Unhealthy" => aqi_category(151),
            "Very Unhealthy" => aqi_category(201),
            "Hazardous" => aqi_category(301),
            other => panic!("unknown air category {other}"),
        };
        let pollen_id = case["pollen"].as_str().unwrap();
        let pollen_band =
            pollen_band(pollen_id).unwrap_or_else(|| panic!("unknown pollen {pollen_id}"));
        assert_eq!(
            air_pollen_outlook(Some(air_cat), Some(pollen_band)),
            Some(case["line"].as_str().unwrap().to_string())
        );
    }
    for row in outlook["pollen_unavailable"].as_array().unwrap() {
        let name = row["air"].as_str().unwrap();
        let air_cat = match name {
            "Good" => aqi_category(0),
            "Moderate" => aqi_category(51),
            "Unhealthy for Sensitive Groups" => aqi_category(101),
            "Unhealthy" => aqi_category(151),
            "Very Unhealthy" => aqi_category(201),
            "Hazardous" => aqi_category(301),
            other => panic!("unknown air category {other}"),
        };
        assert_eq!(
            air_pollen_outlook(Some(air_cat), None),
            Some(air["oneliners"][name].as_str().unwrap().to_string())
        );
    }
    for pollen_id in outlook["air_unavailable"].as_array().unwrap() {
        let pollen_id = pollen_id.as_str().unwrap();
        let pollen_band =
            pollen_band(pollen_id).unwrap_or_else(|| panic!("unknown pollen {pollen_id}"));
        let advice = contract["pollen"]["bands"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"].as_str() == Some(pollen_id))
            .and_then(|row| row["advice"].as_str())
            .unwrap_or_else(|| panic!("missing pollen advice for {pollen_id}"));
        assert_eq!(
            air_pollen_outlook(None, Some(pollen_band)),
            Some(advice.to_string())
        );
    }

    let air_now = &contract["air_now"]["parse"];
    let parsed_now = parse_air_now(&fixture("airnow-55115.json"))
        .expect("parse airnow")
        .expect("airnow reading");
    assert_eq!(
        round_aqi(parsed_now.reading.us_aqi),
        Some(air_now["aqi"].as_i64().unwrap() as i32)
    );
    assert_eq!(parsed_now.reading.time, air_now["time"].as_str().unwrap());
    assert_eq!(
        parsed_now.reporting_area.as_deref(),
        air_now["reporting_area"].as_str()
    );
    assert_eq!(
        parsed_now.observed_label.as_deref(),
        air_now["observed_label"].as_str()
    );
    assert_eq!(parsed_now.reading.components[0], air_now["pm25"].as_f64());
    assert_eq!(parsed_now.reading.components[1], air_now["ozone"].as_f64());
    assert_eq!(parsed_now.reading.components[2], None);
    assert!(parse_air_now(b"[]").expect("empty airnow").is_none());

    let parsed_air = parse_air_quality(&fixture("open-meteo-air-55115.json")).expect("parse air");
    let expect = &air["parse"];
    assert_eq!(
        round_aqi(parsed_air.current.as_ref().and_then(|c| c.us_aqi)),
        Some(expect["current_aqi"].as_i64().unwrap() as i32)
    );
    let current = parsed_air.current.as_ref().unwrap();
    assert_eq!(
        aqi_category(round_aqi(current.us_aqi).unwrap()).name(),
        expect["current_category"].as_str().unwrap()
    );
    assert_eq!(
        dominant_pollutant(current).map(Pollutant::label),
        Some(expect["dominant"].as_str().unwrap())
    );
    assert_eq!(
        parsed_air.hourly.len(),
        expect["hourly_count"].as_u64().unwrap() as usize
    );
    assert_eq!(
        parsed_air.daily.len(),
        expect["daily"].as_array().unwrap().len()
    );
    for (day, expected_row) in parsed_air
        .daily
        .iter()
        .zip(expect["daily"].as_array().unwrap())
    {
        assert_eq!(day.date, expected_row["date"].as_str().unwrap());
        assert_eq!(
            day.max_aqi,
            Some(expected_row["max_aqi"].as_i64().unwrap() as i32)
        );
    }
}
