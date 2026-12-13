// SPDX-License-Identifier: GPL-3.0-only

//! Atmospore pollen forecast: shared bands, parse, and request URL.
//!
//! `apps/coldfront-web/lib/domain.ts` and `lib/pollen.ts` carry the same rules
//! for the web client. `fixtures/contract.json` locks them from both sides.

use crate::air::round_air_coordinates;
use crate::error::Error;
use crate::units::round_half_away_from_zero;
use serde_json::{Map, Value};

/// Official Atmospore site, shown in the pollen attribution.
pub const ATMOSPORE_HOME: &str = "https://atmospore.com/";

/// Atmospore point-forecast endpoint. The key travels in the `x-api-key` header.
pub const ATMOSPORE_BASE: &str = "https://pollenapi.com/v1/pollen";

/// Today plus the next four days.
const POLLEN_DAYS: u32 = 4;

const SPECIES_QUERY: &str = "tree_tot,grass_tot,weed_tot,tree,grass,weed";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum PollenBand {
    Low,
    Moderate,
    High,
    VeryHigh,
}

impl PollenBand {
    pub const ALL: [Self; 4] = [Self::Low, Self::Moderate, Self::High, Self::VeryHigh];

    /// Wire id used by Atmospore and the contract fixture.
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Moderate => "moderate",
            Self::High => "high",
            Self::VeryHigh => "very_high",
        }
    }

    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Low => "Low",
            Self::Moderate => "Moderate",
            Self::High => "High",
            Self::VeryHigh => "Very high",
        }
    }

    #[must_use]
    pub fn rank(self) -> u8 {
        match self {
            Self::Low => 1,
            Self::Moderate => 2,
            Self::High => 3,
            Self::VeryHigh => 4,
        }
    }

    /// Lowercase level word used in the combined air–pollen outlook sentence.
    #[must_use]
    pub fn outlook_level(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Moderate => "moderate",
            Self::High => "high",
            Self::VeryHigh => "very high",
        }
    }

    /// Short guidance line for the band.
    #[must_use]
    pub fn advice(self) -> &'static str {
        match self {
            Self::Low => "Pollen is low. Most people can be outside as usual.",
            Self::Moderate => "Pollen is moderate. Sensitive people may get symptoms.",
            Self::High => "Pollen is high. Allergy sufferers should limit time outside.",
            Self::VeryHigh => "Pollen is very high. Stay indoors if pollen triggers your symptoms.",
        }
    }

    /// Swatch RGB shared with the web pollen panel.
    #[must_use]
    pub fn swatch_rgb(self) -> (u8, u8, u8) {
        match self {
            Self::Low => (158, 255, 145),
            Self::Moderate => (255, 201, 5),
            Self::High => (255, 130, 5),
            Self::VeryHigh => (240, 34, 0),
        }
    }
}

/// Atmospore risk levels, normalized to one spelling. Unknown values are `None`.
#[must_use]
pub fn pollen_band(value: &str) -> Option<PollenBand> {
    let lowered = value.trim().to_lowercase();
    let mut normalized = String::with_capacity(lowered.len());
    let mut last_separator = false;
    for character in lowered.chars() {
        if character.is_whitespace() || character == '-' {
            if !last_separator {
                normalized.push('_');
                last_separator = true;
            }
        } else {
            normalized.push(character);
            last_separator = false;
        }
    }
    match normalized.as_str() {
        "low" => Some(PollenBand::Low),
        "moderate" => Some(PollenBand::Moderate),
        "high" => Some(PollenBand::High),
        "very_high" => Some(PollenBand::VeryHigh),
        _ => None,
    }
}

/// Strongest band in the list. `None` when every band is absent.
#[must_use]
pub fn pollen_worst_band(bands: &[Option<PollenBand>]) -> Option<PollenBand> {
    bands
        .iter()
        .flatten()
        .copied()
        .max_by_key(|band| band.rank())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PollenType {
    Tree,
    Grass,
    Weed,
}

impl PollenType {
    pub const ALL: [Self; 3] = [Self::Tree, Self::Grass, Self::Weed];

    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Tree => "Trees",
            Self::Grass => "Grass",
            Self::Weed => "Weeds",
        }
    }

    fn total_key(self) -> &'static str {
        match self {
            Self::Tree => "tree_tot",
            Self::Grass => "grass_tot",
            Self::Weed => "weed_tot",
        }
    }

    fn from_category(value: &str) -> Option<Self> {
        match value {
            "tree" => Some(Self::Tree),
            "grass" => Some(Self::Grass),
            "weed" => Some(Self::Weed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PollenReading {
    pub pollen_type: PollenType,
    pub band: Option<PollenBand>,
    /// Grains per cubic metre, one decimal.
    pub value: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PollenSpecies {
    pub key: String,
    pub name: String,
    pub band: PollenBand,
    pub value: Option<f64>,
}

/// A species earns a row when it has grains or a band above Low. Real payloads
/// list many species at zero, and a column of identical rows hides the signal.
#[must_use]
pub fn pollen_species_has_signal(species: &PollenSpecies) -> bool {
    species.value.is_some_and(|value| value > 0.0) || species.band > PollenBand::Low
}

#[derive(Debug, Clone, PartialEq)]
pub struct PollenDay {
    pub date: String,
    pub overall: Option<PollenBand>,
    pub readings: Vec<PollenReading>,
    /// Every species for the day, strongest first. Totals and unmapped
    /// categories are not species and are skipped.
    pub species: Vec<PollenSpecies>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PollenForecast {
    pub generated_at: Option<String>,
    pub days: Vec<PollenDay>,
}

impl PollenDay {
    /// Strongest of the three totals for this day.
    #[must_use]
    pub fn worst_band(&self) -> Option<PollenBand> {
        self.readings.iter().filter_map(|row| row.band).max()
    }
}

/// Round a pollen count to one decimal, half away from zero. Non-finite is absent.
#[must_use]
pub fn round_pollen_grains(value: f64) -> Option<f64> {
    if !value.is_finite() {
        return None;
    }
    Some(f64::from(round_half_away_from_zero(value * 10.0)) / 10.0)
}

/// Display form: `12.5`, `5`, `0`.
#[must_use]
pub fn format_pollen_grains(value: f64) -> String {
    let rounded = round_pollen_grains(value).unwrap_or(0.0);
    if rounded == 0.0 {
        return "0".to_string();
    }
    if rounded.fract() == 0.0 {
        format!("{rounded:.0}")
    } else {
        format!("{rounded:.1}")
    }
}

/// Build the Atmospore point request. Coordinates match the air-quality rounding.
#[must_use]
pub fn pollen_url(latitude: f64, longitude: f64, date: &str) -> String {
    let (latitude, longitude) = round_air_coordinates(latitude, longitude);
    format!(
        "{ATMOSPORE_BASE}?lat={latitude}&lon={longitude}&dt={date}\
         &forecast_days={POLLEN_DAYS}&species={SPECIES_QUERY}"
    )
}

/// Today's UTC date as `YYYY-MM-DD`. Atmospore day slots reset at 00:00 UTC.
#[must_use]
pub fn pollen_today_utc() -> String {
    jiff::Timestamp::now().strftime("%Y-%m-%d").to_string()
}

pub fn parse_pollen(bytes: &[u8]) -> Result<PollenForecast, Error> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|err| Error::Parse(err.to_string()))?;
    let data = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Parse("missing pollen data".into()))?;
    let mut days = Vec::new();
    for entry in data {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let Some(date) = entry
            .get("date")
            .and_then(Value::as_str)
            .filter(|date| !date.is_empty())
        else {
            continue;
        };
        let species = entry.get("species").and_then(Value::as_object);
        let readings = PollenType::ALL
            .iter()
            .map(|pollen_type| parse_reading(species, *pollen_type))
            .collect();
        let overall = entry
            .get("overall_risk")
            .and_then(Value::as_str)
            .and_then(pollen_band);
        days.push(PollenDay {
            date: date.to_string(),
            overall,
            readings,
            species: ranked_species(species),
        });
    }
    if days.is_empty() {
        return Err(Error::Parse("empty pollen data".into()));
    }
    let generated_at = value
        .get("meta")
        .and_then(Value::as_object)
        .and_then(|meta| meta.get("generated_at"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned);
    Ok(PollenForecast { generated_at, days })
}

fn parse_reading(species: Option<&Map<String, Value>>, pollen_type: PollenType) -> PollenReading {
    let item = species
        .and_then(|species| species.get(pollen_type.total_key()))
        .and_then(Value::as_object);
    let band = item
        .and_then(|item| item.get("risk_level"))
        .and_then(Value::as_str)
        .and_then(pollen_band);
    let value = item
        .and_then(|item| item.get("value"))
        .and_then(Value::as_f64)
        .and_then(round_pollen_grains);
    PollenReading {
        pollen_type,
        band,
        value,
    }
}

fn ranked_species(species: Option<&Map<String, Value>>) -> Vec<PollenSpecies> {
    let Some(species) = species else {
        return Vec::new();
    };
    let totals = PollenType::ALL.map(PollenType::total_key);
    let mut out = Vec::new();
    for (key, raw) in species {
        if totals.contains(&key.as_str()) {
            continue;
        }
        let Some(raw) = raw.as_object() else {
            continue;
        };
        let Some(band) = raw
            .get("risk_level")
            .and_then(Value::as_str)
            .and_then(pollen_band)
        else {
            continue;
        };
        let category = raw.get("category").and_then(Value::as_str);
        if category.and_then(PollenType::from_category).is_none() {
            continue;
        }
        let name = raw
            .get("display_name")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
            .unwrap_or(key);
        let value = raw
            .get("value")
            .and_then(Value::as_f64)
            .and_then(round_pollen_grains);
        out.push(PollenSpecies {
            key: key.clone(),
            name: name.to_string(),
            band,
            value,
        });
    }
    out.sort_by(|left, right| {
        right
            .band
            .rank()
            .cmp(&left.band.rank())
            .then_with(|| {
                right
                    .value
                    .unwrap_or(0.0)
                    .total_cmp(&left.value.unwrap_or(0.0))
            })
            // Rust reads JSON into a sorted map and JavaScript keeps insertion
            // order, so ties need an explicit key order for parity.
            .then_with(|| left.key.cmp(&right.key))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn band_normalizes_case_and_separators() {
        assert_eq!(pollen_band("Very High"), Some(PollenBand::VeryHigh));
        assert_eq!(pollen_band(" very-high "), Some(PollenBand::VeryHigh));
        assert_eq!(pollen_band("LOW"), Some(PollenBand::Low));
        assert_eq!(pollen_band("extreme"), None);
        assert_eq!(pollen_band(""), None);
    }

    #[test]
    fn grains_round_half_away_from_zero() {
        assert_eq!(round_pollen_grains(12.46), Some(12.5));
        assert_eq!(round_pollen_grains(-1.25), Some(-1.3));
        assert_eq!(round_pollen_grains(f64::NAN), None);
        assert_eq!(format_pollen_grains(5.0), "5");
        assert_eq!(format_pollen_grains(12.46), "12.5");
        assert_eq!(format_pollen_grains(-0.0), "0");
    }

    #[test]
    fn keeps_every_species_strongest_first() {
        let body = br#"{
            "data": [{
                "date": "2026-12-11",
                "species": {
                    "tree_tot": { "value": 12, "risk_level": "low", "category": "tree" },
                    "birch": { "value": 14, "risk_level": "high", "display_name": "Birch", "category": "tree" },
                    "ragweed": { "value": 4, "risk_level": "moderate", "display_name": "Ragweed", "category": "weed" },
                    "oak": { "value": 9, "risk_level": "low", "display_name": "Oak", "category": "tree" },
                    "ash": { "value": 9, "risk_level": "low", "display_name": "Ash", "category": "tree" },
                    "alder": { "value": 6, "risk_level": "low", "display_name": "Alder", "category": "tree" },
                    "mold": { "value": 2, "risk_level": "high", "display_name": "Mold", "category": "mold" }
                }
            }]
        }"#;
        let forecast = parse_pollen(body).expect("parse pollen");
        let names: Vec<&str> = forecast.days[0]
            .species
            .iter()
            .map(|row| row.name.as_str())
            .collect();
        // Oak and Ash tie on band and grains, so the key decides.
        assert_eq!(names, ["Birch", "Ragweed", "Ash", "Oak", "Alder"]);
    }

    #[test]
    fn quiet_species_are_hidden_from_the_list() {
        let species = |band, value| PollenSpecies {
            key: "k".into(),
            name: "K".into(),
            band,
            value,
        };
        assert!(!pollen_species_has_signal(&species(
            PollenBand::Low,
            Some(0.0)
        )));
        assert!(!pollen_species_has_signal(&species(PollenBand::Low, None)));
        assert!(pollen_species_has_signal(&species(
            PollenBand::Low,
            Some(0.1)
        )));
        assert!(pollen_species_has_signal(&species(
            PollenBand::Moderate,
            Some(0.0)
        )));
        assert!(pollen_species_has_signal(&species(
            PollenBand::VeryHigh,
            None
        )));
    }

    #[test]
    fn empty_pollen_body_is_a_parse_error() {
        assert!(parse_pollen(br#"{"data":[]}"#).is_err());
        assert!(parse_pollen(br#"{}"#).is_err());
    }

    #[test]
    fn url_rounds_coordinates() {
        assert_eq!(
            pollen_url(45.0712, -92.9391, "2026-12-11"),
            "https://pollenapi.com/v1/pollen?lat=45.07&lon=-92.94&dt=2026-12-11&forecast_days=4&species=tree_tot,grass_tot,weed_tot,tree,grass,weed"
        );
    }
}
