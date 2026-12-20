// SPDX-License-Identifier: GPL-3.0-only

use crate::error::Error;
use crate::pollen::PollenBand;
use crate::units::round_half_away_from_zero;
use serde_json::Value;
use std::collections::BTreeMap;

/// Official US AirNow site for readings and maps.
pub const AIRNOW_HOME: &str = "https://www.airnow.gov/";

/// AirNow current observations for one rounded place. Must match the Worker
/// `/api/air-now` upstream path in `apps/coldfront-web/lib/server/proxy.ts`.
pub const AIR_NOW_BASE: &str = "https://www.airnowapi.org/aq/observation/current/ziplatlong/";

/// Open-Meteo air-quality API path. Must match `AIR_QUALITY_BASE` in
/// `apps/coldfront-web/lib/server/proxy.ts` and `fixtures/contract.json`.
pub const AIR_QUALITY_BASE: &str = "https://air-quality-api.open-meteo.com/v1/air-quality";

const CURRENT_VARS: &str = "us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_ozone,us_aqi_nitrogen_dioxide,us_aqi_carbon_monoxide,us_aqi_sulphur_dioxide,pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide,sulphur_dioxide";

const HOURLY_VARS: &str = "us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_ozone,us_aqi_nitrogen_dioxide,us_aqi_carbon_monoxide,us_aqi_sulphur_dioxide";

/// Rounded latitude and longitude for upstream air-quality queries (~1 km).
#[must_use]
pub fn round_air_coordinates(latitude: f64, longitude: f64) -> (f64, f64) {
    let round2 = |value: f64| f64::from(round_half_away_from_zero(value * 100.0)) / 100.0;
    (round2(latitude), round2(longitude))
}

/// Build the Open-Meteo air-quality request URL. Matches the Worker `/api/air-quality` route.
#[must_use]
pub fn air_quality_url(latitude: f64, longitude: f64) -> String {
    let (latitude, longitude) = round_air_coordinates(latitude, longitude);
    format!(
        "{AIR_QUALITY_BASE}?latitude={latitude}&longitude={longitude}\
         &current={CURRENT_VARS}&hourly={HOURLY_VARS}&timezone=auto&forecast_days=5"
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AqiCategory {
    Good,
    Moderate,
    UnhealthySensitive,
    Unhealthy,
    VeryUnhealthy,
    Hazardous,
}

impl AqiCategory {
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Good => "Good",
            Self::Moderate => "Moderate",
            Self::UnhealthySensitive => "Unhealthy for Sensitive Groups",
            Self::Unhealthy => "Unhealthy",
            Self::VeryUnhealthy => "Very Unhealthy",
            Self::Hazardous => "Hazardous",
        }
    }
}

/// Round a finite US AQI sample for display and bucketing. Missing and non-finite stay absent.
#[must_use]
pub fn round_aqi(value: Option<f64>) -> Option<i32> {
    let value = value?;
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    Some(round_half_away_from_zero(value))
}

/// AirNow category from a rounded index (already an integer).
#[must_use]
pub fn aqi_category(rounded: i32) -> AqiCategory {
    if rounded <= 50 {
        AqiCategory::Good
    } else if rounded <= 100 {
        AqiCategory::Moderate
    } else if rounded <= 150 {
        AqiCategory::UnhealthySensitive
    } else if rounded <= 200 {
        AqiCategory::Unhealthy
    } else if rounded <= 300 {
        AqiCategory::VeryUnhealthy
    } else {
        AqiCategory::Hazardous
    }
}

/// ColorVision Assist RGB for category swatches (`r`, `g`, `b` each 0–255).
#[must_use]
pub fn aqi_swatch_rgb(category: AqiCategory) -> (u8, u8, u8) {
    match category {
        AqiCategory::Good => (158, 255, 145),
        AqiCategory::Moderate => (255, 201, 5),
        AqiCategory::UnhealthySensitive => (255, 130, 5),
        AqiCategory::Unhealthy => (240, 34, 0),
        AqiCategory::VeryUnhealthy => (137, 9, 151),
        AqiCategory::Hazardous => (100, 0, 21),
    }
}

/// Web facts list: `Air {n} · {category}`.
#[must_use]
pub fn format_air_facts_line(rounded: i32) -> String {
    format!("Air {rounded} · {}", aqi_category(rounded).name())
}

/// Applet Current caption: `Air {n} {category}`.
#[must_use]
pub fn format_air_caption(rounded: i32) -> String {
    format!("Air {rounded} {}", aqi_category(rounded).name())
}

/// Short guidance line for the current category.
#[must_use]
pub fn aqi_oneliner(category: AqiCategory, sensitive: bool) -> &'static str {
    let _ = sensitive;
    match category {
        AqiCategory::Good => "Air is fine for a normal day outside.",
        AqiCategory::Moderate => {
            "Unusually sensitive people may want shorter hard exercise outside."
        }
        AqiCategory::UnhealthySensitive => "Sensitive groups should shorten outdoor activity.",
        AqiCategory::Unhealthy => "Everyone should cut back on long outdoor exertion.",
        AqiCategory::VeryUnhealthy => "Avoid outdoor activity.",
        AqiCategory::Hazardous => "Stay indoors and keep windows closed.",
    }
}

/// Pieces of the combined air–pollen outlook for Fluent assembly in the applet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AirPollenOutlookParts {
    pub air: AirPollenOutlookAir,
    pub connector: AirPollenConnector,
    pub pollen: PollenBand,
}

/// Opening clause of the combined outlook, before the connector and pollen level.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AirPollenOutlookAir {
    GoodClean,
    Moderate,
    UnhealthySensitive,
    Unhealthy,
    VeryUnhealthy,
    Hazardous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AirPollenConnector {
    And,
    But,
}

/// One-day outlook naming air quality and pollen when both are known.
///
/// When pollen is absent, falls back to [`aqi_oneliner`]. When air is absent,
/// falls back to [`PollenBand::advice`].
#[must_use]
pub fn air_pollen_outlook(air: Option<AqiCategory>, pollen: Option<PollenBand>) -> Option<String> {
    match (air, pollen) {
        (Some(air_cat), Some(pollen_band)) => Some(air_pollen_outlook_line(air_cat, pollen_band)),
        (Some(air_cat), None) => Some(aqi_oneliner(air_cat, false).to_string()),
        (None, Some(pollen_band)) => Some(pollen_band.advice().to_string()),
        (None, None) => None,
    }
}

/// Builds fluent-ready parts for a combined outlook.
#[must_use]
pub fn air_pollen_outlook_parts(air: AqiCategory, pollen: PollenBand) -> AirPollenOutlookParts {
    AirPollenOutlookParts {
        air: air_pollen_outlook_air(air),
        connector: air_pollen_connector(air, pollen),
        pollen,
    }
}

#[must_use]
fn air_pollen_outlook_line(air: AqiCategory, pollen: PollenBand) -> String {
    let air_phrase = air_pollen_phrase(air);
    let connector = match air_pollen_connector(air, pollen) {
        AirPollenConnector::And => "and",
        AirPollenConnector::But => "but",
    };
    format!(
        "{air_phrase} {connector} pollen is {}.",
        pollen.outlook_level()
    )
}

fn air_pollen_outlook_air(air: AqiCategory) -> AirPollenOutlookAir {
    match air {
        AqiCategory::Good => AirPollenOutlookAir::GoodClean,
        AqiCategory::Moderate => AirPollenOutlookAir::Moderate,
        AqiCategory::UnhealthySensitive => AirPollenOutlookAir::UnhealthySensitive,
        AqiCategory::Unhealthy => AirPollenOutlookAir::Unhealthy,
        AqiCategory::VeryUnhealthy => AirPollenOutlookAir::VeryUnhealthy,
        AqiCategory::Hazardous => AirPollenOutlookAir::Hazardous,
    }
}

fn air_pollen_connector(air: AqiCategory, pollen: PollenBand) -> AirPollenConnector {
    let clean_air = matches!(air, AqiCategory::Good | AqiCategory::Moderate);
    let high_pollen = matches!(pollen, PollenBand::High | PollenBand::VeryHigh);
    if clean_air && high_pollen {
        AirPollenConnector::But
    } else {
        AirPollenConnector::And
    }
}

fn air_pollen_phrase(air: AqiCategory) -> &'static str {
    match air {
        AqiCategory::Good => "Outdoor air is clean",
        AqiCategory::Moderate => "Air quality is moderate",
        AqiCategory::UnhealthySensitive => "Air is unhealthy for sensitive groups",
        AqiCategory::Unhealthy => "Air is unhealthy",
        AqiCategory::VeryUnhealthy => "Air is very unhealthy",
        AqiCategory::Hazardous => "Air is hazardous",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pollutant {
    Pm25,
    Ozone,
    Pm10,
    No2,
    Co,
    So2,
}

impl Pollutant {
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Pm25 => "PM2.5",
            Self::Ozone => "Ozone",
            Self::Pm10 => "PM10",
            Self::No2 => "NO2",
            Self::Co => "CO",
            Self::So2 => "SO2",
        }
    }

    fn current_key(self) -> &'static str {
        match self {
            Self::Pm25 => "us_aqi_pm2_5",
            Self::Ozone => "us_aqi_ozone",
            Self::Pm10 => "us_aqi_pm10",
            Self::No2 => "us_aqi_nitrogen_dioxide",
            Self::Co => "us_aqi_carbon_monoxide",
            Self::So2 => "us_aqi_sulphur_dioxide",
        }
    }
}

pub const POLLUTANTS: [Pollutant; 6] = [
    Pollutant::Pm25,
    Pollutant::Ozone,
    Pollutant::Pm10,
    Pollutant::No2,
    Pollutant::Co,
    Pollutant::So2,
];

#[derive(Debug, Clone, PartialEq)]
pub struct AirReading {
    pub time: String,
    pub us_aqi: Option<f64>,
    pub components: [Option<f64>; 6],
}

#[derive(Debug, Clone, PartialEq)]
pub struct AirDay {
    pub date: String,
    pub max_aqi: Option<i32>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AirQuality {
    pub current: Option<AirReading>,
    pub hourly: Vec<AirReading>,
    pub daily: Vec<AirDay>,
}

/// AirNow current observation, kept separate from the Open-Meteo model.
#[derive(Debug, Clone, PartialEq)]
pub struct AirNowCurrent {
    pub reading: AirReading,
    pub reporting_area: Option<String>,
    pub observed_label: Option<String>,
}

/// Build the AirNow current-observations request URL. The key stays in the
/// query string, so callers must never log it. Errors from `HttpClient` omit it.
#[must_use]
pub fn air_now_url(latitude: f64, longitude: f64, api_key: &str) -> String {
    let (latitude, longitude) = round_air_coordinates(latitude, longitude);
    let key = api_key.trim();
    format!(
        "{AIR_NOW_BASE}?format=application/json&latitude={latitude}&longitude={longitude}&API_KEY={key}"
    )
}

/// Dominant pollutant: sub-index equal to rounded overall AQI; ties break in standard order.
#[must_use]
pub fn dominant_pollutant(reading: &AirReading) -> Option<Pollutant> {
    let target = round_aqi(reading.us_aqi)?;
    for pollutant in POLLUTANTS {
        let index = reading.components[pollutant_index(pollutant)];
        if round_aqi(index) == Some(target) {
            return Some(pollutant);
        }
    }
    None
}

fn pollutant_index(pollutant: Pollutant) -> usize {
    match pollutant {
        Pollutant::Pm25 => 0,
        Pollutant::Ozone => 1,
        Pollutant::Pm10 => 2,
        Pollutant::No2 => 3,
        Pollutant::Co => 4,
        Pollutant::So2 => 5,
    }
}

/// Floor a forecast anchor to the top of its local hour for air hourly rows.
#[must_use]
pub fn air_hour_anchor_hour(anchor_time: &str) -> String {
    if anchor_time.len() >= 13 {
        format!("{}:00", &anchor_time[..13])
    } else {
        anchor_time.to_string()
    }
}

/// Next 24 hourly rows at or after the anchor hour (ISO local timestamp).
#[must_use]
pub fn air_hourly_next24(quality: &AirQuality, anchor_time: &str) -> Vec<AirReading> {
    let hour_start = air_hour_anchor_hour(anchor_time);
    quality
        .hourly
        .iter()
        .filter(|row| row.time.as_str() >= hour_start.as_str())
        .take(24)
        .cloned()
        .collect()
}

/// Daily peak AQI per local date from hourly `us_aqi` (max finite rounded value).
#[must_use]
pub fn air_daily_peaks(hourly: &[AirReading], limit: usize) -> Vec<AirDay> {
    let mut by_date: BTreeMap<String, Option<i32>> = BTreeMap::new();
    for row in hourly {
        let Some(rounded) = round_aqi(row.us_aqi) else {
            continue;
        };
        let date = row.time.get(..10).unwrap_or(&row.time).to_string();
        by_date
            .entry(date)
            .and_modify(|max| {
                if max.is_none_or(|current| rounded > current) {
                    *max = Some(rounded);
                }
            })
            .or_insert(Some(rounded));
    }
    by_date
        .into_iter()
        .take(limit)
        .map(|(date, max_aqi)| AirDay { date, max_aqi })
        .collect()
}

pub fn parse_air_quality(bytes: &[u8]) -> Result<AirQuality, Error> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|err| Error::Parse(err.to_string()))?;
    let hourly = value
        .get("hourly")
        .ok_or_else(|| Error::Parse("missing hourly".into()))?;
    let times = string_array(hourly, "time")?;
    if times.is_empty() {
        return Err(Error::Parse("empty hourly".into()));
    }
    if hourly.get("us_aqi").is_none() {
        return Err(Error::Parse("missing hourly us_aqi".into()));
    }

    let hourly_rows = parse_reading_rows(hourly, &times)?;
    let current = value.get("current").map(parse_single_reading).transpose()?;
    let has_current_aqi = current
        .as_ref()
        .and_then(|row| round_aqi(row.us_aqi))
        .is_some();
    let has_hourly_aqi = hourly_rows
        .iter()
        .any(|row| round_aqi(row.us_aqi).is_some());
    if !has_current_aqi && !has_hourly_aqi {
        return Err(Error::Parse("no usable aqi".into()));
    }

    let daily = air_daily_peaks(&hourly_rows, 5);
    Ok(AirQuality {
        current,
        hourly: hourly_rows,
        daily,
    })
}

fn parse_reading_rows(hourly: &Value, times: &[String]) -> Result<Vec<AirReading>, Error> {
    let us_aqi = optional_number_array(hourly, "us_aqi", times.len())?;
    let components = POLLUTANTS.map(|pollutant| {
        optional_number_array(hourly, pollutant.current_key(), times.len())
            .unwrap_or_else(|_| (0..times.len()).map(|_| None).collect())
    });
    let mut rows = Vec::with_capacity(times.len());
    for (index, time) in times.iter().enumerate() {
        rows.push(AirReading {
            time: time.clone(),
            us_aqi: us_aqi[index],
            components: std::array::from_fn(|column| components[column][index]),
        });
    }
    Ok(rows)
}

fn parse_single_reading(current: &Value) -> Result<AirReading, Error> {
    let time = current
        .get("time")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::Parse("missing current time".into()))?
        .to_string();
    let us_aqi = optional_f64(current.get("us_aqi"));
    let components = POLLUTANTS.map(|pollutant| optional_f64(current.get(pollutant.current_key())));
    Ok(AirReading {
        time,
        us_aqi,
        components,
    })
}

fn string_array(parent: &Value, key: &str) -> Result<Vec<String>, Error> {
    let array = parent
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Parse(format!("missing {key}")))?;
    array
        .iter()
        .map(|entry| {
            entry
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| Error::Parse(format!("bad {key} entry")))
        })
        .collect()
}

fn optional_number_array(parent: &Value, key: &str, len: usize) -> Result<Vec<Option<f64>>, Error> {
    let Some(array) = parent.get(key).and_then(Value::as_array) else {
        return Ok((0..len).map(|_| None).collect());
    };
    if array.len() != len {
        return Err(Error::Parse(format!("{key} length mismatch")));
    }
    array
        .iter()
        .map(|entry| Ok(optional_f64(Some(entry))))
        .collect()
}

fn optional_f64(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    let number = value.as_f64()?;
    if !number.is_finite() {
        return None;
    }
    Some(number)
}

/// Parse AirNow current observation rows. An empty list or non-array body is
/// `Ok(None)`; malformed JSON is a parse error.
pub fn parse_air_now(bytes: &[u8]) -> Result<Option<AirNowCurrent>, Error> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|err| Error::Parse(err.to_string()))?;
    let Some(rows) = value.as_array() else {
        return Ok(None);
    };
    if rows.is_empty() {
        return Ok(None);
    }

    let mut components = [None; 6];
    let mut best_aqi: Option<i32> = None;
    let mut reporting_area: Option<String> = None;
    let mut observed_label: Option<String> = None;
    let mut time = String::new();

    for row in rows {
        if !row.is_object() {
            continue;
        }
        let pollutant = string_field_any(row, &["parameterName", "ParameterName"])
            .and_then(|name| air_now_pollutant(&name));
        let Some(aqi) = round_aqi(number_field_any(row, &["nowcastAQI", "AQI", "aqi"])) else {
            continue;
        };
        if let Some(pollutant) = pollutant {
            components[pollutant_index(pollutant)] = Some(f64::from(aqi));
        }
        if best_aqi.is_none_or(|best| aqi > best) {
            best_aqi = Some(aqi);
            if let Some(area) = string_field_any(row, &["reportingAreaName", "ReportingArea"]) {
                reporting_area = Some(area);
            }
            if let Some(label) = format_observed_label(row) {
                observed_label = Some(label);
            }
            if let Some(stamp) = observation_time(row) {
                time = stamp;
            }
        }
    }

    let Some(best_aqi) = best_aqi else {
        return Ok(None);
    };
    if time.is_empty() {
        time = jiff::Timestamp::now()
            .strftime("%Y-%m-%dT%H:%M")
            .to_string();
    }
    Ok(Some(AirNowCurrent {
        reading: AirReading {
            time,
            us_aqi: Some(f64::from(best_aqi)),
            components,
        },
        reporting_area,
        observed_label,
    }))
}

fn air_now_pollutant(raw: &str) -> Option<Pollutant> {
    let normalized = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    match normalized.as_str() {
        "pm2.5" | "pm25" | "pm2_5" => Some(Pollutant::Pm25),
        "ozone" | "o3" => Some(Pollutant::Ozone),
        "pm10" => Some(Pollutant::Pm10),
        "no2" | "nitrogen dioxide" => Some(Pollutant::No2),
        "co" | "carbon monoxide" => Some(Pollutant::Co),
        "so2" | "sulfur dioxide" | "sulphur dioxide" => Some(Pollutant::So2),
        _ => None,
    }
}

fn string_field_any(value: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        value
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    })
}

fn number_field_any(value: &Value, keys: &[&str]) -> Option<f64> {
    keys.iter().find_map(|key| {
        let raw = value.get(*key)?;
        if let Some(number) = raw.as_f64() {
            return number.is_finite().then_some(number);
        }
        let text = raw.as_str()?.trim();
        if text.is_empty() {
            return None;
        }
        text.parse::<f64>().ok().filter(|number| number.is_finite())
    })
}

fn format_observed_label(row: &Value) -> Option<String> {
    let date = string_field_any(row, &["dateObserved", "DateObserved"])?;
    let hour_raw = row.get("hourObserved").or_else(|| row.get("HourObserved"));
    let hour_text = hour_raw.and_then(|value| {
        if let Some(number) = value.as_f64().filter(|number| number.is_finite()) {
            return Some(format!("{:02}:00", number.trunc() as i64));
        }
        let text = value.as_str()?.trim();
        if text.is_empty() {
            return None;
        }
        if text.chars().count() == 2 {
            Some(format!("{text}:00"))
        } else {
            Some(text.to_string())
        }
    });
    let zone = string_field_any(row, &["localTimeZone", "LocalTimeZone"]);
    let mut parts = vec![date];
    if let Some(hour) = hour_text {
        parts.push(hour);
    }
    if let Some(zone) = zone {
        parts.push(zone);
    }
    Some(parts.join(" "))
}

fn observation_time(row: &Value) -> Option<String> {
    let date = string_field_any(row, &["dateObserved", "DateObserved"])?;
    let hour_raw = row.get("hourObserved").or_else(|| row.get("HourObserved"));
    let mut hour = 0u32;
    if let Some(raw) = hour_raw {
        if let Some(number) = raw.as_f64().filter(|number| number.is_finite()) {
            hour = number.trunc().max(0.0) as u32;
        } else if let Some(text) = raw.as_str() {
            let digits: String = text
                .trim()
                .chars()
                .take_while(char::is_ascii_digit)
                .collect();
            if let Ok(parsed) = digits.parse::<u32>() {
                hour = parsed;
            }
        }
    }
    Some(format!("{date}T{hour:02}:00"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn category_edges_match_airnow() {
        assert_eq!(aqi_category(0), AqiCategory::Good);
        assert_eq!(aqi_category(50), AqiCategory::Good);
        assert_eq!(aqi_category(51), AqiCategory::Moderate);
        assert_eq!(aqi_category(100), AqiCategory::Moderate);
        assert_eq!(aqi_category(101), AqiCategory::UnhealthySensitive);
        assert_eq!(aqi_category(150), AqiCategory::UnhealthySensitive);
        assert_eq!(aqi_category(151), AqiCategory::Unhealthy);
        assert_eq!(aqi_category(200), AqiCategory::Unhealthy);
        assert_eq!(aqi_category(201), AqiCategory::VeryUnhealthy);
        assert_eq!(aqi_category(300), AqiCategory::VeryUnhealthy);
        assert_eq!(aqi_category(301), AqiCategory::Hazardous);
        assert_eq!(aqi_category(500), AqiCategory::Hazardous);
    }

    #[test]
    fn non_finite_aqi_stays_absent() {
        assert_eq!(round_aqi(None), None);
        assert_eq!(round_aqi(Some(-1.0)), None);
        assert_eq!(round_aqi(Some(f64::NAN)), None);
        assert_eq!(round_aqi(Some(f64::INFINITY)), None);
    }

    #[test]
    fn air_pollen_outlook_contrasts_clean_air_with_high_pollen() {
        use crate::pollen::PollenBand;

        assert_eq!(
            air_pollen_outlook(Some(AqiCategory::Good), Some(PollenBand::High)),
            Some("Outdoor air is clean but pollen is high.".to_string())
        );
        assert_eq!(
            air_pollen_outlook(Some(AqiCategory::Good), None),
            Some(aqi_oneliner(AqiCategory::Good, false).to_string())
        );
        assert_eq!(
            air_pollen_outlook(None, Some(PollenBand::High)),
            Some(PollenBand::High.advice().to_string())
        );
    }

    #[test]
    fn air_hour_anchor_hour_floors_minutes() {
        assert_eq!(air_hour_anchor_hour("2026-11-17T16:45"), "2026-11-17T16:00");
    }

    #[test]
    fn air_hourly_next24_floors_anchor_to_hour() {
        let hourly = vec![
            AirReading {
                time: "2026-11-17T15:00".into(),
                us_aqi: Some(30.0),
                components: [None; 6],
            },
            AirReading {
                time: "2026-11-17T16:00".into(),
                us_aqi: Some(38.0),
                components: [None; 6],
            },
            AirReading {
                time: "2026-11-17T17:00".into(),
                us_aqi: Some(40.0),
                components: [None; 6],
            },
        ];
        let quality = AirQuality {
            current: None,
            hourly,
            daily: Vec::new(),
        };
        let next = air_hourly_next24(&quality, "2026-11-17T16:45");
        assert_eq!(next.len(), 2);
        assert_eq!(next[0].time, "2026-11-17T16:00");
        assert_eq!(next[1].time, "2026-11-17T17:00");
    }

    #[test]
    fn dominant_pollutant_prefers_pm25_on_tie() {
        let reading = AirReading {
            time: "2026-01-01T12:00".into(),
            us_aqi: Some(40.0),
            components: [Some(40.0), Some(40.0), Some(20.0), None, None, None],
        };
        assert_eq!(dominant_pollutant(&reading), Some(Pollutant::Pm25));
    }

    #[test]
    fn air_now_parse_keeps_the_worst_row_and_components() {
        let body = br#"[
            {"dateObserved":"2026-03-06","hourObserved":"14:00","localTimeZone":"CST",
             "reportingAreaName":"Minneapolis-St. Paul","parameterName":"PM2.5",
             "nowcastAQI":42,"aqiCategoryName":"Good"},
            {"dateObserved":"2026-03-06","hourObserved":"14:00","localTimeZone":"CST",
             "reportingAreaName":"Minneapolis-St. Paul","parameterName":"OZONE",
             "nowcastAQI":31,"aqiCategoryName":"Good"}
        ]"#;
        let parsed = parse_air_now(body).expect("parse").expect("reading");
        assert_eq!(round_aqi(parsed.reading.us_aqi), Some(42));
        assert_eq!(parsed.reading.components[0], Some(42.0));
        assert_eq!(parsed.reading.components[1], Some(31.0));
        assert_eq!(
            parsed.reporting_area.as_deref(),
            Some("Minneapolis-St. Paul")
        );
        assert_eq!(
            parsed.observed_label.as_deref(),
            Some("2026-03-06 14:00 CST")
        );
        assert!(parse_air_now(b"[]").expect("empty").is_none());
    }

    #[test]
    fn air_now_url_rounds_coordinates_and_keeps_the_key_in_the_query() {
        let url = air_now_url(45.071, -92.9391, "test-key");
        assert_eq!(
            url,
            "https://www.airnowapi.org/aq/observation/current/ziplatlong/?format=application/json&latitude=45.07&longitude=-92.94&API_KEY=test-key"
        );
    }
}
