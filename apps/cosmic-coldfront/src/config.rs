// SPDX-License-Identifier: GPL-3.0-only

use coldfront_core::{Place, has_resolved_coordinates, is_us_zip};
use cosmic::cosmic_config::{self, CosmicConfigEntry, cosmic_config_derive::CosmicConfigEntry};

use crate::app::APP_ID;

#[derive(Debug, Clone, CosmicConfigEntry, PartialEq)]
#[version = 2]
pub struct Config {
    pub zip: String,
    /// Resolved city name when the location came from geocoding.
    pub city: String,
    pub state_abbreviation: String,
    pub latitude: f64,
    pub longitude: f64,
    pub fahrenheit: bool,
    /// Optional MapTiler key. `MAPTILER_API_KEY` in the environment wins over this.
    pub maptiler_api_key: String,
    /// When there is no MapTiler key, fetch OpenStreetMap raster tiles.
    /// Off by default: the OSMF tile policy disallows using the public servers
    /// as the backend of a distributed app. Turn this on for a personal install.
    pub allow_osm_basemap: bool,
    /// Optional Atmospore key for the pollen forecast. `ATMOSPORE_API_KEY` in the
    /// environment wins over this.
    pub atmospore_api_key: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            zip: String::new(),
            city: String::new(),
            state_abbreviation: String::new(),
            latitude: 0.0,
            longitude: 0.0,
            fahrenheit: true,
            maptiler_api_key: String::new(),
            allow_osm_basemap: false,
            atmospore_api_key: String::new(),
        }
    }
}

impl Config {
    pub fn clear_resolved_place(&mut self) {
        self.city.clear();
        self.state_abbreviation.clear();
        self.latitude = 0.0;
        self.longitude = 0.0;
    }

    pub fn apply_place(&mut self, place: &Place) {
        self.zip = if is_us_zip(&place.zip) {
            place.zip.clone()
        } else {
            String::new()
        };
        self.city = place.city.clone();
        self.state_abbreviation = place.state_abbreviation.clone();
        self.latitude = place.latitude;
        self.longitude = place.longitude;
    }

    pub fn has_weather_location(&self) -> bool {
        is_us_zip(&self.zip) || has_resolved_coordinates(self.latitude, self.longitude)
    }

    #[cfg(test)]
    pub fn saved_place(&self) -> Option<Place> {
        if !has_resolved_coordinates(self.latitude, self.longitude) {
            return None;
        }
        Some(Place {
            zip: self.zip.clone(),
            city: self.city.clone(),
            state: String::new(),
            state_abbreviation: self.state_abbreviation.clone(),
            latitude: self.latitude,
            longitude: self.longitude,
        })
    }
}

pub fn load() -> Config {
    cosmic_config::Config::new(APP_ID, Config::VERSION)
        .map(|context| match Config::get_entry(&context) {
            Ok(config) => config,
            Err((_, config)) => config,
        })
        .unwrap_or_default()
}

pub fn save(config: &Config) {
    let Ok(context) = cosmic_config::Config::new(APP_ID, Config::VERSION) else {
        eprintln!("cosmic-coldfront: could not open config");
        return;
    };
    if let Err(error) = config.write_entry(&context) {
        eprintln!("cosmic-coldfront: could not save config: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_only_config_still_loads() {
        let config = Config {
            zip: "95501".into(),
            ..Config::default()
        };
        assert!(config.has_weather_location());
        assert!(config.saved_place().is_none());
    }

    #[test]
    fn version_1_config_keeps_saved_zip_and_keys() {
        use cosmic::cosmic_config::ConfigSet;

        let root = std::env::temp_dir().join(format!("coldfront-config-v1-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        let v1 = cosmic_config::Config::with_custom_path(APP_ID, 1, root.clone())
            .expect("version 1 config");
        v1.set("zip", "54016").unwrap();
        v1.set("city", "Hudson").unwrap();
        v1.set("state_abbreviation", "WI").unwrap();
        v1.set("latitude", 44.9747).unwrap();
        v1.set("longitude", -92.7569).unwrap();
        v1.set("fahrenheit", true).unwrap();
        v1.set("maptiler_api_key", "map-key").unwrap();
        v1.set("allow_osm_basemap", true).unwrap();

        let v2 = cosmic_config::Config::with_custom_path(APP_ID, Config::VERSION, root.clone())
            .expect("version 2 config");
        let loaded = Config::get_entry(&v2).expect("version 1 should load as version 2");

        assert_eq!(loaded.zip, "54016");
        assert_eq!(loaded.city, "Hudson");
        assert_eq!(loaded.state_abbreviation, "WI");
        assert!((loaded.latitude - 44.9747).abs() < f64::EPSILON);
        assert!((loaded.longitude + 92.7569).abs() < f64::EPSILON);
        assert!(loaded.fahrenheit);
        assert_eq!(loaded.maptiler_api_key, "map-key");
        assert!(loaded.allow_osm_basemap);
        assert!(loaded.atmospore_api_key.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn saved_coordinates_fallback_without_zip() {
        let config = Config {
            city: "Eureka".into(),
            state_abbreviation: "CA".into(),
            latitude: 40.8021,
            longitude: -124.1637,
            ..Config::default()
        };
        assert!(config.has_weather_location());
        let place = config.saved_place().expect("place");
        assert_eq!(place.city, "Eureka");
        assert_eq!(place.state_abbreviation, "CA");
        assert!(place.zip.is_empty());
    }
}
