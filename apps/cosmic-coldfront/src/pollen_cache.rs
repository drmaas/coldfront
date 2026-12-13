// SPDX-License-Identifier: GPL-3.0-only

//! Last successful Atmospore body, kept for its rounded place and UTC day.
//!
//! The forecast is a reading, not a setting, so it stays out of cosmic-config
//! version 2. One small cache file under the user cache directory keeps a panel
//! or applet restart inside the free-plan quota. Every read and write failure
//! is ignored, so the cache never breaks the pollen block.

use std::path::{Path, PathBuf};

use coldfront_core::{PollenForecast, parse_pollen};
use serde::{Deserialize, Serialize};

/// Cache file name inside the Coldfront cache directory.
const CACHE_FILE: &str = "pollen.json";

#[derive(Debug, Serialize, Deserialize)]
struct Record {
    latitude: f64,
    longitude: f64,
    day: String,
    body: String,
}

fn cache_dir() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|value| !value.is_empty())
                .map(|home| PathBuf::from(home).join(".cache"))
        })?;
    Some(base.join("cosmic-coldfront"))
}

/// Read the cached body when it belongs to this rounded place and UTC day.
pub(crate) fn load_for(latitude: f64, longitude: f64, day: &str) -> Option<PollenForecast> {
    load_at(&cache_dir()?.join(CACHE_FILE), latitude, longitude, day)
}

/// Keep one successful body. Any failure is ignored.
pub(crate) fn store(latitude: f64, longitude: f64, day: &str, body: &[u8]) {
    let Some(dir) = cache_dir() else {
        return;
    };
    store_at(&dir.join(CACHE_FILE), latitude, longitude, day, body);
}

fn load_at(path: &Path, latitude: f64, longitude: f64, day: &str) -> Option<PollenForecast> {
    let record = read_at(path)?;
    if record.latitude != latitude || record.longitude != longitude || record.day != day {
        return None;
    }
    parse_pollen(record.body.as_bytes()).ok()
}

fn store_at(path: &Path, latitude: f64, longitude: f64, day: &str, body: &[u8]) {
    let Ok(body) = std::str::from_utf8(body) else {
        return;
    };
    let record = Record {
        latitude,
        longitude,
        day: day.to_string(),
        body: body.to_string(),
    };
    let _ = write_at(path, &record);
}

fn read_at(path: &Path) -> Option<Record> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Write through a temporary file so a stop mid-write cannot leave a partial body.
fn write_at(path: &Path, record: &Record) -> std::io::Result<()> {
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    std::fs::create_dir_all(parent)?;
    let bytes = serde_json::to_vec(record).map_err(std::io::Error::other)?;
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, bytes)?;
    std::fs::rename(&temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_body() -> &'static [u8] {
        br#"{"data":[{"date":"2026-12-13","species":{"tree_tot":{"value":3,"risk_level":"low"}}}]}"#
    }

    fn temp_file(name: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("coldfront-pollen-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        root.join(CACHE_FILE)
    }

    #[test]
    fn loads_the_same_place_and_day() {
        let path = temp_file("same");
        store_at(&path, 45.07, -92.94, "2026-12-13", sample_body());
        let forecast = load_at(&path, 45.07, -92.94, "2026-12-13").expect("cached day");
        assert_eq!(forecast.days[0].date, "2026-12-13");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn ignores_a_place_or_day_mismatch() {
        let path = temp_file("mismatch");
        store_at(&path, 45.07, -92.94, "2026-12-13", sample_body());
        assert!(load_at(&path, 45.08, -92.94, "2026-12-13").is_none());
        assert!(load_at(&path, 45.07, -92.94, "2026-12-14").is_none());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_broken_file_reads_as_no_cache() {
        let path = temp_file("broken");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"not json").unwrap();
        assert!(load_at(&path, 45.07, -92.94, "2026-12-13").is_none());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn store_rebuilds_a_missing_directory() {
        let path = temp_file("rebuilt");
        store_at(&path, 45.07, -92.94, "2026-12-13", sample_body());
        assert!(path.is_file());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
