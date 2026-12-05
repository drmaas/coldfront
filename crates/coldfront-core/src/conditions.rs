// SPDX-License-Identifier: GPL-3.0-only

use crate::forecast::{Forecast, Hour};
use crate::units::{display_wind_mph, round_half_away_from_zero};
use crate::weather::{WeatherInfo, describe, display_icon};

/// Minimum precipitation probability before showing a precip label.
pub const PRECIP_PROB_THRESHOLD: i32 = 35;

/// Minimum hourly precipitation (mm) before showing a precip label.
pub const PRECIP_MM_THRESHOLD: f64 = 0.1;

const COMPASS_16: [&str; 16] = [
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW",
    "NNW",
];

const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

#[derive(Debug, Clone, Copy)]
struct ConditionVote {
    info: WeatherInfo,
    weight: f64,
}

/// 16-point compass label for meteorological direction (wind **from**).
#[must_use]
pub fn compass_direction_16(degrees: f64) -> &'static str {
    let normalized = normalize_degrees(degrees);
    let index = ((normalized / 22.5).round() as usize) % 16;
    COMPASS_16[index]
}

/// CSS/SVG rotation for a wind vane arrow pointing **downwind**.
/// The shared arrow glyph points south (180°); rotate to the wind-from bearing.
#[must_use]
pub fn wind_vane_rotation_degrees(wind_from_degrees: f64) -> f64 {
    normalize_degrees(wind_from_degrees)
}

/// Circular mean wind direction in degrees (meteorological **from**), or `None` when no samples.
#[must_use]
pub fn mean_wind_direction_degrees(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut sum_sin = 0.0;
    let mut sum_cos = 0.0;
    for degrees in values {
        let radians = degrees.to_radians();
        sum_sin += radians.sin();
        sum_cos += radians.cos();
    }
    if sum_sin.abs() < f64::EPSILON && sum_cos.abs() < f64::EPSILON {
        return Some(normalize_degrees(values[0]));
    }
    Some(normalize_degrees(sum_sin.atan2(sum_cos).to_degrees()))
}

/// Short list label: `Today` or `Wed 06`.
#[must_use]
pub fn day_list_label(date: &str, today: &str) -> String {
    if date == today {
        return "Today".to_string();
    }
    let Some((year, month, day)) = parse_ymd(date) else {
        return date.to_string();
    };
    let weekday = weekday_short(year, month, day).unwrap_or("Day");
    format!("{weekday} {day:02}")
}

/// Header label: `Today, December 5` or `Wednesday, December 10`.
#[must_use]
pub fn day_header_label(date: &str, today: &str) -> String {
    let (year, month, day) = parse_ymd(date).unwrap_or((0, 0, 0));
    let month_name = MONTH_NAMES
        .get(month.saturating_sub(1) as usize)
        .unwrap_or(&"");
    if date == today {
        return format!("Today, {month_name} {day}");
    }
    let weekday = weekday_long(year, month, day).unwrap_or("Day");
    format!("{weekday}, {month_name} {day}")
}

/// Condition for the current hour (matches Open-Meteo `current.time`).
#[must_use]
pub fn current_display_condition(forecast: &Forecast) -> WeatherInfo {
    let hour = forecast
        .hourly
        .iter()
        .rfind(|hour| hour.time.as_str() <= forecast.current.time.as_str())
        .or_else(|| forecast.hourly.first());
    let Some(hour) = hour else {
        return describe(forecast.current.weather_code);
    };
    hour_display_condition(hour)
}

/// Daytime condition (06:00–17:59 local) for a `YYYY-MM-DD` daily row.
#[must_use]
pub fn daytime_display_condition(forecast: &Forecast, date: &str) -> WeatherInfo {
    period_display_condition(&daytime_hours(forecast, date), true)
}

/// Mean daytime (06:00–17:00) wind direction for a daily row.
#[must_use]
pub fn daytime_wind_direction_degrees(forecast: &Forecast, date: &str) -> Option<f64> {
    let values: Vec<f64> = daytime_hours(forecast, date)
        .iter()
        .filter_map(|hour| hour.wind_direction_deg)
        .collect();
    mean_wind_direction_degrees(&values)
}

/// Weather.com-style daytime summary sentence.
#[must_use]
pub fn daytime_summary(forecast: &Forecast, date: &str, fahrenheit: bool) -> String {
    period_summary(&daytime_hours(forecast, date), true, fahrenheit)
}

/// Weather.com-style nighttime summary sentence.
#[must_use]
pub fn nighttime_summary(forecast: &Forecast, date: &str, fahrenheit: bool) -> String {
    period_summary(&nighttime_hours(forecast, date), false, fahrenheit)
}

#[must_use]
pub fn display_icon_for_condition(info: WeatherInfo, is_day: bool) -> &'static str {
    display_icon(info.icon, is_day)
}

#[must_use]
pub fn hour_display_condition(hour: &Hour) -> WeatherInfo {
    if should_show_precip(hour) {
        return describe(hour.weather_code);
    }
    if is_fog_hour(hour) {
        return WeatherInfo {
            label: "Fog",
            icon: "fog",
        };
    }
    hour_display_condition_for_period(hour, hour.is_day)
}

fn hour_display_condition_for_period(hour: &Hour, daytime: bool) -> WeatherInfo {
    if should_show_precip(hour) {
        return describe(hour.weather_code);
    }
    if is_fog_hour(hour) {
        return WeatherInfo {
            label: "Fog",
            icon: "fog",
        };
    }
    cloud_cover_category(hour.cloud_cover_percent, daytime)
}

fn period_display_condition(hours: &[&Hour], daytime: bool) -> WeatherInfo {
    if hours.is_empty() {
        return WeatherInfo {
            label: "Unknown",
            icon: "unknown",
        };
    }
    let mut votes: Vec<ConditionVote> = Vec::new();
    for hour in hours {
        let info = hour_display_condition_for_period(hour, daytime);
        let weight = vote_weight(hour, &info);
        if let Some(existing) = votes.iter_mut().find(|vote| vote.info.label == info.label) {
            existing.weight += weight;
        } else {
            votes.push(ConditionVote { info, weight });
        }
    }
    votes
        .into_iter()
        .reduce(|left, right| {
            if right.weight >= left.weight {
                right
            } else {
                left
            }
        })
        .map(|vote| vote.info)
        .unwrap_or(WeatherInfo {
            label: "Unknown",
            icon: "unknown",
        })
}

fn period_summary(hours: &[&Hour], daytime: bool, fahrenheit: bool) -> String {
    if hours.is_empty() {
        return String::new();
    }
    let info = period_display_condition(hours, daytime);
    let sky = summary_sky_phrase(&info, daytime);
    let mut parts = vec![sky];

    if let Some(temp) = period_temperature_display(hours, daytime, fahrenheit) {
        if daytime {
            parts.push(format!("High {temp}{}", if fahrenheit { "F" } else { "C" }));
        } else {
            parts.push(format!(
                "Low around {temp}{}",
                if fahrenheit { "F" } else { "C" }
            ));
        }
    }

    let wind_dirs: Vec<f64> = hours
        .iter()
        .filter_map(|hour| hour.wind_direction_deg)
        .collect();
    let speeds: Vec<f64> = hours.iter().map(|hour| hour.wind_kmh).collect();
    if let (Some(direction), Some((min_speed, max_speed))) = (
        mean_wind_direction_degrees(&wind_dirs),
        wind_speed_range(&speeds, fahrenheit),
    ) {
        let compass = compass_direction_16(direction);
        let unit = if fahrenheit { "mph" } else { "km/h" };
        let wind_text = if min_speed == max_speed {
            format!("Winds {compass} at {min_speed} {unit}")
        } else {
            format!("Winds {compass} at {min_speed} to {max_speed} {unit}")
        };
        parts.push(wind_text);
    }

    let notable_pop = hours
        .iter()
        .filter_map(|hour| hour.precip_probability)
        .max()
        .unwrap_or(0);
    if notable_pop >= PRECIP_PROB_THRESHOLD {
        parts.push(format!("Chance of precip {notable_pop}%"));
    }

    parts.join(". ") + "."
}

fn summary_sky_phrase(info: &WeatherInfo, daytime: bool) -> String {
    if daytime {
        return match info.label {
            "Clear" => "Sunny".to_string(),
            "Mostly clear" => "Mostly sunny".to_string(),
            "Partly cloudy" => "Partly cloudy".to_string(),
            "Mostly cloudy" => "Mostly cloudy".to_string(),
            "Fog" => "Foggy".to_string(),
            label => label.to_string(),
        };
    }
    match info.label {
        "Clear" | "Mostly clear" => info.label.to_string(),
        "Partly cloudy" => "Partly cloudy skies".to_string(),
        "Mostly cloudy" | "Cloudy" | "Overcast" => format!("{} skies", info.label),
        "Fog" => "Foggy".to_string(),
        label => label.to_string(),
    }
}

fn period_temperature_display(hours: &[&Hour], daytime: bool, fahrenheit: bool) -> Option<i32> {
    if hours.is_empty() {
        return None;
    }
    let values: Vec<i32> = hours
        .iter()
        .map(|hour| crate::units::display_temperature(hour.temperature_c, fahrenheit))
        .collect();
    if daytime {
        values.into_iter().max()
    } else {
        values.into_iter().min()
    }
}

fn wind_speed_range(speeds_kmh: &[f64], fahrenheit: bool) -> Option<(i32, i32)> {
    if speeds_kmh.is_empty() {
        return None;
    }
    let mut values: Vec<i32> = speeds_kmh
        .iter()
        .map(|kmh| {
            if fahrenheit {
                display_wind_mph(*kmh)
            } else {
                round_half_away_from_zero(*kmh)
            }
        })
        .collect();
    values.sort_unstable();
    Some((*values.first()?, *values.last()?))
}

fn vote_weight(hour: &Hour, info: &WeatherInfo) -> f64 {
    if is_precip_icon(info.icon) {
        let pop = f64::from(hour.precip_probability.unwrap_or(0));
        let amount = hour.precipitation_mm.unwrap_or(0.0).min(0.5);
        return 1.0 + pop / 100.0 + amount;
    }
    1.0 + hour.cloud_cover_percent / 100.0
}

fn should_show_precip(hour: &Hour) -> bool {
    if !is_precip_code(hour.weather_code) {
        return false;
    }
    let pop = hour.precip_probability.unwrap_or(0);
    let amount = hour.precipitation_mm.unwrap_or(0.0);
    pop >= PRECIP_PROB_THRESHOLD || amount >= PRECIP_MM_THRESHOLD
}

fn is_fog_hour(hour: &Hour) -> bool {
    if hour.weather_code != 45 && hour.weather_code != 48 {
        return false;
    }
    if let Some(visibility) = hour.visibility_m {
        return visibility < 4000.0;
    }
    hour.cloud_cover_percent >= 90.0
}

fn is_precip_icon(icon: &str) -> bool {
    matches!(
        icon,
        "drizzle"
            | "freezing-drizzle"
            | "rain"
            | "freezing-rain"
            | "snow"
            | "rain-showers"
            | "snow-showers"
            | "thunder"
    )
}

fn is_precip_code(code: i32) -> bool {
    matches!(
        code,
        51 | 53
            | 55
            | 56
            | 57
            | 61
            | 63
            | 65
            | 66
            | 67
            | 71
            | 73
            | 75
            | 77
            | 80
            | 81
            | 82
            | 85
            | 86
            | 95
            | 96
            | 99
    )
}

#[must_use]
pub fn cloud_cover_category(cloud_cover_percent: f64, is_day: bool) -> WeatherInfo {
    let cover = cloud_cover_percent.clamp(0.0, 100.0);
    if cover <= 10.0 {
        return if is_day {
            WeatherInfo {
                label: "Sunny",
                icon: "clear",
            }
        } else {
            WeatherInfo {
                label: "Clear",
                icon: "clear",
            }
        };
    }
    if cover <= 25.0 {
        return if is_day {
            WeatherInfo {
                label: "Mostly sunny",
                icon: "mainly-clear",
            }
        } else {
            WeatherInfo {
                label: "Mostly clear",
                icon: "mainly-clear",
            }
        };
    }
    if cover <= 50.0 {
        return WeatherInfo {
            label: "Partly cloudy",
            icon: "partly-cloudy",
        };
    }
    if cover <= 70.0 {
        return WeatherInfo {
            label: "Mostly cloudy",
            icon: "partly-cloudy",
        };
    }
    if cover <= 88.0 {
        return WeatherInfo {
            label: "Cloudy",
            icon: "overcast",
        };
    }
    WeatherInfo {
        label: "Overcast",
        icon: "overcast",
    }
}

#[must_use]
pub fn cloud_cover_from_weather_code(code: i32) -> f64 {
    match code {
        0 => 5.0,
        1 => 20.0,
        2 => 45.0,
        3 => 95.0,
        45 | 48 => 100.0,
        51..=67 | 80..=82 => 85.0,
        71..=77 | 85..=86 => 90.0,
        95..=99 => 80.0,
        _ => 60.0,
    }
}

fn daytime_hours<'a>(forecast: &'a Forecast, date: &str) -> Vec<&'a Hour> {
    forecast
        .hourly
        .iter()
        .filter(|hour| hour_on_date(hour, date) && period_hour(hour, 6, 18))
        .collect()
}

fn nighttime_hours<'a>(forecast: &'a Forecast, date: &str) -> Vec<&'a Hour> {
    let mut hours: Vec<&Hour> = forecast
        .hourly
        .iter()
        .filter(|hour| hour_on_date(hour, date) && period_hour(hour, 18, 24))
        .collect();
    if let Some(next_date) = next_date_string(date) {
        hours.extend(
            forecast
                .hourly
                .iter()
                .filter(|hour| hour_on_date(hour, &next_date) && period_hour(hour, 0, 6)),
        );
    }
    hours
}

fn period_hour(hour: &Hour, start: u32, end: u32) -> bool {
    let Some(hour_value) = clock_hour(&hour.time) else {
        return false;
    };
    hour_value >= start && hour_value < end
}

fn hour_on_date(hour: &Hour, date: &str) -> bool {
    hour.time.starts_with(date)
}

fn next_date_string(date: &str) -> Option<String> {
    let (year, month, day) = parse_ymd(date)?;
    let days_in_month = days_in_month(year, month);
    let (year, month, day) = if day >= days_in_month {
        if month == 12 {
            (year + 1, 1, 1)
        } else {
            (year, month + 1, 1)
        }
    } else {
        (year, month, day + 1)
    };
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

fn parse_ymd(date: &str) -> Option<(i32, u32, u32)> {
    let year = date.get(0..4)?.parse().ok()?;
    let month = date.get(5..7)?.parse().ok()?;
    let day = date.get(8..10)?.parse().ok()?;
    Some((year, month, day))
}

fn weekday_short(year: i32, month: u32, day: u32) -> Option<&'static str> {
    let index = weekday_index(year, month, day)?;
    Some(match index {
        0 => "Sun",
        1 => "Mon",
        2 => "Tue",
        3 => "Wed",
        4 => "Thu",
        5 => "Fri",
        6 => "Sat",
        _ => return None,
    })
}

fn weekday_long(year: i32, month: u32, day: u32) -> Option<&'static str> {
    let index = weekday_index(year, month, day)?;
    Some(match index {
        0 => "Sunday",
        1 => "Monday",
        2 => "Tuesday",
        3 => "Wednesday",
        4 => "Thursday",
        5 => "Friday",
        6 => "Saturday",
        _ => return None,
    })
}

fn weekday_index(year: i32, month: u32, day: u32) -> Option<u32> {
    let (year, month) = if month < 3 {
        (year - 1, month + 12)
    } else {
        (year, month)
    };
    let k = year % 100;
    let j = year / 100;
    let h = (day as i32 + ((13 * (month as i32 + 1)) / 5) + k + (k / 4) + (j / 4) + 5 * j) % 7;
    Some(((h + 6) % 7) as u32)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 30,
    }
}

fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn clock_hour(time: &str) -> Option<u32> {
    time.get(11..13)?.parse().ok()
}

/// Compact wind caption for narrow hourly columns (`11 E`).
#[must_use]
pub fn format_hour_wind_strip(
    wind_kmh: f64,
    wind_from_degrees: Option<f64>,
    fahrenheit: bool,
) -> String {
    let speed = if fahrenheit {
        display_wind_mph(wind_kmh)
    } else {
        round_half_away_from_zero(wind_kmh)
    };
    let Some(direction) = wind_from_degrees else {
        return speed.to_string();
    };
    format!("{speed} {}", compass_direction_16(direction))
}

/// Human-readable wind speed and compass direction with optional vane rotation.
#[must_use]
pub fn format_wind_readout(
    wind_kmh: f64,
    wind_from_degrees: Option<f64>,
    fahrenheit: bool,
) -> String {
    let speed = if fahrenheit {
        display_wind_mph(wind_kmh)
    } else {
        round_half_away_from_zero(wind_kmh)
    };
    let unit = if fahrenheit { "mph" } else { "km/h" };
    let Some(direction) = wind_from_degrees else {
        return format!("{speed} {unit}");
    };
    let compass = compass_direction_16(direction);
    format!("{speed} {unit} {compass}")
}

fn normalize_degrees(degrees: f64) -> f64 {
    let mut value = degrees % 360.0;
    if value < 0.0 {
        value += 360.0;
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forecast::Hour;

    fn hour_at(
        time: &str,
        code: i32,
        cloud: f64,
        pop: i32,
        precip_mm: f64,
        wind_kmh: f64,
        wind_dir: f64,
    ) -> Hour {
        Hour {
            time: time.to_string(),
            temperature_c: 10.0,
            weather_code: code,
            precip_probability: Some(pop),
            is_day: true,
            cloud_cover_percent: cloud,
            wind_kmh,
            wind_direction_deg: Some(wind_dir),
            precipitation_mm: Some(precip_mm),
            visibility_m: Some(10_000.0),
        }
    }

    #[test]
    fn low_pop_snow_code_falls_back_to_cloud_cover() {
        let hour = hour_at("2026-12-05T12:00", 71, 40.0, 9, 0.0, 8.0, 90.0);
        let info = hour_display_condition(&hour);
        assert_eq!(info.label, "Partly cloudy");
        assert_eq!(info.icon, "partly-cloudy");
    }

    #[test]
    fn high_pop_shows_precip_label() {
        let hour = hour_at("2026-12-05T12:00", 61, 80.0, 45, 0.0, 8.0, 180.0);
        let info = hour_display_condition(&hour);
        assert_eq!(info.label, "Rain");
    }

    #[test]
    fn compass_and_vane_match_weather_com_convention() {
        assert_eq!(compass_direction_16(90.0), "E");
        assert_eq!(compass_direction_16(337.0), "NNW");
        assert!((wind_vane_rotation_degrees(90.0) - 90.0).abs() < 0.001);
    }

    #[test]
    fn date_labels_match_weather_com_style() {
        assert_eq!(
            day_header_label("2026-12-05", "2026-12-05"),
            "Today, December 5"
        );
        assert_eq!(day_list_label("2026-12-07", "2026-12-05"), "Mon 07");
    }

    #[test]
    fn fog_requires_support() {
        let mut hour = hour_at("2026-12-05T08:00", 45, 100.0, 0, 0.0, 5.0, 0.0);
        hour.visibility_m = Some(800.0);
        assert_eq!(hour_display_condition(&hour).label, "Fog");
        hour.visibility_m = Some(10_000.0);
        assert_eq!(
            hour_display_condition_for_period(&hour, false).label,
            "Overcast"
        );
    }

    #[test]
    fn night_clear_uses_clear_not_sunny() {
        let hour = hour_at("2026-12-05T22:00", 0, 5.0, 0, 0.0, 5.0, 0.0);
        assert_eq!(
            hour_display_condition_for_period(&hour, false).label,
            "Clear"
        );
    }

    #[test]
    fn vote_keys_by_label_not_icon() {
        let cloudy = hour_at("2026-06-01T12:00", 3, 82.0, 0, 0.0, 5.0, 0.0);
        let overcast = hour_at("2026-06-01T13:00", 3, 92.0, 0, 0.0, 5.0, 0.0);
        let winner = period_display_condition(&[&cloudy, &overcast], true);
        assert_eq!(winner.label, "Overcast");
    }

    #[test]
    fn vote_tie_prefers_later_label() {
        let rain = hour_at("2026-06-01T11:00", 61, 80.0, 35, 0.0, 5.0, 0.0);
        let partly = hour_at("2026-06-01T12:00", 3, 35.0, 0, 0.0, 5.0, 0.0);
        let winner = period_display_condition(&[&rain, &partly], true);
        assert_eq!(winner.label, "Partly cloudy");
    }

    #[test]
    fn night_summary_low_uses_overnight_hours() {
        let mut hours = [
            hour_at("2026-06-01T20:00", 1, 25.0, 0, 0.0, 5.0, 270.0),
            hour_at("2026-06-02T02:00", 1, 1.0, 0, 0.0, 5.0, 270.0),
        ];
        hours[0].temperature_c = 12.0;
        hours[1].temperature_c = 1.0;
        let summary = period_summary(&hours.iter().collect::<Vec<_>>(), false, true);
        assert!(summary.contains("Low around 34F"));
    }
}
