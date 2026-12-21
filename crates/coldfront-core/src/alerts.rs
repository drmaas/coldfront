// SPDX-License-Identifier: GPL-3.0-only

use crate::error::Error;
use serde_json::Value;

/// One active National Weather Service alert.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alert {
    pub id: String,
    pub event: String,
    pub headline: String,
    pub severity: String,
    pub urgency: String,
    pub description: String,
    pub instruction: String,
    pub onset: String,
    pub ends: String,
    pub sender_name: String,
}

/// Parse an `api.weather.gov` alert FeatureCollection.
pub fn parse_alerts(bytes: &[u8]) -> Result<Vec<Alert>, Error> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|err| Error::Parse(err.to_string()))?;
    let features = value
        .get("features")
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Parse("missing features".into()))?;
    let mut alerts = Vec::new();
    for feature in features {
        let Some(properties) = feature.get("properties") else {
            continue;
        };
        let event = text(properties, "event");
        if event.is_empty() {
            continue;
        }
        alerts.push(Alert {
            id: feature
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            event,
            headline: text(properties, "headline"),
            severity: text(properties, "severity"),
            urgency: text(properties, "urgency"),
            description: text(properties, "description"),
            instruction: text(properties, "instruction"),
            onset: text(properties, "onset"),
            ends: text(properties, "ends"),
            sender_name: text(properties, "senderName"),
        });
    }
    Ok(alerts)
}

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

const MONTHS: [(&str, &str); 12] = [
    ("Jan", "january"),
    ("Feb", "february"),
    ("Mar", "march"),
    ("Apr", "april"),
    ("May", "may"),
    ("Jun", "june"),
    ("Jul", "july"),
    ("Aug", "august"),
    ("Sep", "september"),
    ("Oct", "october"),
    ("Nov", "november"),
    ("Dec", "december"),
];

struct AlertTime {
    month: usize,
    day: u32,
    hour12: u32,
    minute: u32,
    suffix: &'static str,
}

fn parse_alert_time(value: &str) -> Option<AlertTime> {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() < 16
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !matches!(bytes[10], b'T' | b' ')
        || bytes[13] != b':'
    {
        return None;
    }
    let parse = |range: std::ops::Range<usize>| {
        trimmed.get(range).and_then(|part| part.parse::<u32>().ok())
    };
    let (_year, month, day, hour, minute) = (
        parse(0..4)?,
        parse(5..7)?,
        parse(8..10)?,
        parse(11..13)?,
        parse(14..16)?,
    );
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return None;
    }
    Some(AlertTime {
        month: (month - 1) as usize,
        day,
        hour12: match hour % 12 {
            0 => 12,
            value => value,
        },
        minute,
        suffix: if hour >= 12 { "PM" } else { "AM" },
    })
}

/// Format an NWS ISO 8601 time in its own offset, for example
/// `2026-11-17T21:00:00-06:00` becomes `Nov 17, 9:00 PM`.
/// Empty or unrecognized input returns the trimmed input unchanged.
#[must_use]
pub fn format_alert_time(value: &str) -> String {
    let trimmed = value.trim();
    let Some(time) = parse_alert_time(trimmed) else {
        return trimmed.to_string();
    };
    format!(
        "{} {}, {}:{:02} {}",
        MONTHS[time.month].0, time.day, time.hour12, time.minute, time.suffix
    )
}

/// Formatted alert start time, or `None` when the headline already gives
/// the same month, day, and clock time.
#[must_use]
pub fn alert_start_time(onset: &str, headline: &str) -> Option<String> {
    let time = parse_alert_time(onset)?;
    let mut hay = headline.to_ascii_lowercase();
    for (short, name) in MONTHS {
        hay = hay.replace(name, &short.to_ascii_lowercase());
    }
    let hay: String = hay
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == ':')
        .collect();
    let date = format!("{}{}", MONTHS[time.month].0.to_ascii_lowercase(), time.day);
    let suffix = time.suffix.to_ascii_lowercase();
    let matches_time = |clock: &str| {
        hay.contains(&format!("{date}at{clock}")) || hay.contains(&format!("{date}{clock}"))
    };
    let clock = format!("{}:{:02}{suffix}", time.hour12, time.minute);
    let hour_only = format!("{}{suffix}", time.hour12);
    let in_headline = matches_time(&clock) || (time.minute == 0 && matches_time(&hour_only));
    if in_headline {
        None
    } else {
        Some(format_alert_time(onset))
    }
}
