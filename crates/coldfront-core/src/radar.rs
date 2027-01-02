// SPDX-License-Identifier: GPL-3.0-only

//! Iowa State Mesonet NEXRAD tile URLs and a small raster compositor.
//!
//! libcosmic has no map widget. The applet fetches these tiles and draws the
//! composited image. The web app uses the same URL and frame list.

use std::sync::Arc;

use crate::error::Error;
use crate::units::round_half_away_from_zero;
use image::{Rgba, RgbaImage, imageops};
use jiff::{Timestamp, ToSpan};

pub const IEM_TILE_ORIGIN: &str = "https://iem.weather.im/cache/tile.py/1.0.0";
pub const MAP_DISPLAY_WIDTH: u32 = 400;
pub const MAP_DISPLAY_HEIGHT: u32 = 260;
pub const APPLET_ZOOM_MIN: u32 = 5;
pub const APPLET_ZOOM_MAX: u32 = 11;
pub const TILE_SIZE: u32 = 256;
/// Extra tiles around the live viewport while gesturing.
pub const LIVE_TILE_MARGIN: u32 = 2;
/// Default web radar playback interval (1×).
pub const WEB_RADAR_INTERVAL_MS: u32 = 750;
/// Default applet radar playback interval (1×).
pub const APPLET_RADAR_INTERVAL_MS: u32 = 800;
/// Wall-clock time Play may wait on one pending offset before skipping it.
pub const PLAYBACK_PENDING_STALL_MS: u32 = 12_000;
/// Web frame step in minutes.
pub const WEB_RADAR_STEP_MINUTES: u32 = 5;
/// Applet frame step in minutes (2h and 3h lookbacks).
pub const APPLET_RADAR_STEP_MINUTES: u32 = 10;

/// Decoded 256×256 map tile kept in the applet tile cache.
pub type DecodedTile = Arc<RgbaImage>;

/// Session lookback for the radar loop. Default is one hour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RadarLookback {
    Hours1,
    Hours2,
    Hours3,
}

impl RadarLookback {
    #[must_use]
    pub const fn hours(self) -> u32 {
        match self {
            Self::Hours1 => 1,
            Self::Hours2 => 2,
            Self::Hours3 => 3,
        }
    }

    /// Cycle 1h → 2h → 3h → 1h.
    #[must_use]
    pub const fn next(self) -> Self {
        match self {
            Self::Hours1 => Self::Hours2,
            Self::Hours2 => Self::Hours3,
            Self::Hours3 => Self::Hours1,
        }
    }
}

/// Session playback speed multiplier for the radar loop. Default is 1×.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RadarSpeed {
    X1,
    X2,
    X4,
}

impl RadarSpeed {
    #[must_use]
    pub const fn multiplier(self) -> u32 {
        match self {
            Self::X1 => 1,
            Self::X2 => 2,
            Self::X4 => 4,
        }
    }

    /// Cycle 1× → 2× → 4× → 1×.
    #[must_use]
    pub const fn next(self) -> Self {
        match self {
            Self::X1 => Self::X2,
            Self::X2 => Self::X4,
            Self::X4 => Self::X1,
        }
    }
}

/// One radar animation frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RadarFrame {
    pub offset_minutes: u32,
    /// Even-minute UTC instant for this frame (same floor as the archive layer stamp).
    pub instant: Timestamp,
    pub layer: String,
    pub label: String,
}

/// Web Mercator tile containing a latitude and longitude.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TilePoint {
    pub zoom: u32,
    pub x: u32,
    pub y: u32,
    pub pixel_x: u32,
    pub pixel_y: u32,
}

/// A tile grid centered near a point, in tile coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TileWindow {
    pub zoom: u32,
    pub origin_x: u32,
    pub origin_y: u32,
    pub span_x: u32,
    pub span_y: u32,
    /// Pin position in pixels of the uncropped grid, from the top left.
    pub pin_x: u32,
    pub pin_y: u32,
}

/// RGBA image ready for an iced `Handle::from_rgba`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

/// Alternate tile to draw when `(zoom, x, y)` is not cached yet.
///
/// Ancestors come first (z-1 then z-2), then the four children at z+1.
/// `src_*` is the sample rect inside the fallback tile (0..256).
/// `dest_*` is where that sample lands inside the missing tile's screen rect
/// (also 0..256). Scale both by the live screen size of one tile when drawing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TileFallback {
    pub zoom: u32,
    pub x: u32,
    pub y: u32,
    pub src_x: u32,
    pub src_y: u32,
    pub src_w: u32,
    pub src_h: u32,
    pub dest_x: u32,
    pub dest_y: u32,
    pub dest_w: u32,
    pub dest_h: u32,
}

/// Tile grid and crop for an interactive map view (pan/zoom).
///
/// The grid includes a margin of tiles around the visible area so edge tiles
/// are ready while the user drags. `crop_x`/`crop_y` are the top-left of the
/// visible view inside that grid, in pixels. The pin is in view pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MapViewport {
    pub zoom: u32,
    pub origin_x: u32,
    pub origin_y: u32,
    pub span_x: u32,
    pub span_y: u32,
    pub crop_x: u32,
    pub crop_y: u32,
    pub view_width: u32,
    pub view_height: u32,
    pub pin_x: i32,
    pub pin_y: i32,
}

impl MapViewport {
    /// Convert to a [`TileWindow`] for loaders that still take that type.
    #[must_use]
    pub fn as_tile_window(&self) -> TileWindow {
        TileWindow {
            zoom: self.zoom,
            origin_x: self.origin_x,
            origin_y: self.origin_y,
            span_x: self.span_x,
            span_y: self.span_y,
            pin_x: 0,
            pin_y: 0,
        }
    }

    /// Absolute tile coordinates in row-major order matching a tile slice.
    #[must_use]
    pub fn tile_coords(&self) -> Vec<(u32, u32)> {
        let mut coords = Vec::with_capacity((self.span_x * self.span_y) as usize);
        for row in 0..self.span_y {
            for col in 0..self.span_x {
                coords.push((self.origin_x + col, self.origin_y + row));
            }
        }
        coords
    }
}

/// Twelve frames, every five minutes from 55 minutes ago through the latest scan.
#[must_use]
pub fn web_radar_frames() -> Vec<RadarFrame> {
    web_radar_frames_lookback(RadarLookback::Hours1)
}

/// Web radar frames for a lookback using the current time.
#[must_use]
pub fn web_radar_frames_lookback(lookback: RadarLookback) -> Vec<RadarFrame> {
    web_radar_frames_for(lookback, Timestamp::now())
}

/// Same as [`web_radar_frames`], with a fixed `now` for tests.
#[must_use]
pub fn web_radar_frames_at(now: Timestamp) -> Vec<RadarFrame> {
    web_radar_frames_for(RadarLookback::Hours1, now)
}

/// Web radar frames for a lookback. Step stays five minutes.
///
/// One hour keeps the historic 55…0 list. Two and three hours run from
/// `hours * 60` through 0.
#[must_use]
pub fn web_radar_frames_for(lookback: RadarLookback, now: Timestamp) -> Vec<RadarFrame> {
    match lookback {
        RadarLookback::Hours1 => (0..=11)
            .rev()
            .map(|step| frame(step * WEB_RADAR_STEP_MINUTES, now))
            .collect(),
        RadarLookback::Hours2 | RadarLookback::Hours3 => {
            let oldest = lookback.hours() * 60;
            let steps = oldest / WEB_RADAR_STEP_MINUTES;
            (0..=steps)
                .rev()
                .map(|step| frame(step * WEB_RADAR_STEP_MINUTES, now))
                .collect()
        }
    }
}

/// Six frames, every ten minutes. Fewer tiles than the web loop, so the popup
/// can show the latest scan quickly and then animate.
#[must_use]
pub fn applet_radar_frames() -> Vec<RadarFrame> {
    applet_radar_frames_lookback(RadarLookback::Hours1)
}

/// Applet radar frames for a lookback using the current time.
#[must_use]
pub fn applet_radar_frames_lookback(lookback: RadarLookback) -> Vec<RadarFrame> {
    applet_radar_frames_for(lookback, Timestamp::now())
}

/// Same as [`applet_radar_frames`], with a fixed `now` for tests.
#[must_use]
pub fn applet_radar_frames_at(now: Timestamp) -> Vec<RadarFrame> {
    applet_radar_frames_for(RadarLookback::Hours1, now)
}

/// Applet radar frames for a lookback. One hour keeps offsets 50…0.
/// Two and three hours use ten-minute steps from `hours * 60` through 0.
#[must_use]
pub fn applet_radar_frames_for(lookback: RadarLookback, now: Timestamp) -> Vec<RadarFrame> {
    match lookback {
        RadarLookback::Hours1 => [50, 40, 30, 20, 10, 0]
            .into_iter()
            .map(|offset| frame(offset, now))
            .collect(),
        RadarLookback::Hours2 | RadarLookback::Hours3 => {
            let oldest = lookback.hours() * 60;
            let steps = oldest / APPLET_RADAR_STEP_MINUTES;
            (0..=steps)
                .rev()
                .map(|step| frame(step * APPLET_RADAR_STEP_MINUTES, now))
                .collect()
        }
    }
}

/// One radar frame for an arbitrary offset using the current time.
#[must_use]
pub fn radar_frame_at(offset_minutes: u32) -> RadarFrame {
    frame(offset_minutes, Timestamp::now())
}

/// Web playback interval for a speed multiplier (1× / 2× / 4×).
#[must_use]
pub fn web_radar_interval_ms(speed: RadarSpeed) -> u32 {
    radar_interval_ms(WEB_RADAR_INTERVAL_MS, speed)
}

/// Applet playback interval for a speed multiplier (1× / 2× / 4×).
#[must_use]
pub fn applet_radar_interval_ms(speed: RadarSpeed) -> u32 {
    radar_interval_ms(APPLET_RADAR_INTERVAL_MS, speed)
}

fn radar_interval_ms(base_ms: u32, speed: RadarSpeed) -> u32 {
    let interval = f64::from(base_ms) / f64::from(speed.multiplier());
    round_half_away_from_zero(interval).max(1) as u32
}

/// Even-minute UTC instant for a radar offset.
///
/// Matches the archive stamp floor used by [`radar_layer`]. Offset 0 uses the
/// same floor of `now` even though the live layer is `q2-hsr`.
#[must_use]
pub fn radar_frame_instant(offset_minutes: u32, now: Timestamp) -> Timestamp {
    let past = now
        .checked_sub(i64::from(offset_minutes).minutes())
        .unwrap_or(now);
    let secs = past.as_second();
    let floored = secs - secs.rem_euclid(120);
    Timestamp::from_second(floored).unwrap_or(past)
}

/// IEM tile layer for one animation offset.
///
/// Latest uses MRMS hybrid-scan reflectivity (`q2-hsr`), which drops most
/// ground clutter that NEXRAD base reflectivity keeps. Older frames use the
/// MRMS SeamlessHSR archive (`mrms::lcref-{UTC}`), floored to an even minute.
#[must_use]
pub fn radar_layer(offset_minutes: u32, now: Timestamp) -> String {
    if offset_minutes == 0 {
        return "q2-hsr-900913".to_string();
    }
    let stamp = radar_frame_instant(offset_minutes, now)
        .strftime("%Y%m%d%H%M")
        .to_string();
    format!("mrms::lcref-{stamp}")
}

/// `h:mm AM/PM` for a radar frame instant in an IANA zone.
///
/// Unknown or empty `time_zone` uses the system zone.
#[must_use]
pub fn format_radar_clock(instant: Timestamp, time_zone: Option<&str>) -> String {
    let zone = time_zone
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .and_then(|name| jiff::tz::TimeZone::get(name).ok())
        .unwrap_or_else(jiff::tz::TimeZone::system);
    let zoned = instant.to_zoned_datetime(zone);
    let hour24 = i32::from(zoned.hour());
    let minute = zoned.minute();
    let suffix = if hour24 >= 12 { "PM" } else { "AM" };
    let hour12 = match hour24 % 12 {
        0 => 12,
        value => value,
    };
    format!("{hour12}:{minute:02} {suffix}")
}

#[must_use]
pub fn iem_tile_url(layer: &str, zoom: u32, x: u32, y: u32) -> String {
    format!("{IEM_TILE_ORIGIN}/{layer}/{zoom}/{x}/{y}.png")
}

/// Cache-busting retry URL for a radar tile that hit a cached upstream error.
///
/// IEM's tile edge can cache a 422 response for a fresh archive tile, so a
/// unique query token is needed to reach the origin again.
#[must_use]
pub fn iem_tile_retry_url(url: &str, nonce: u64) -> String {
    format!("{url}?retry={nonce}")
}

#[must_use]
pub fn maptiler_style(dark: bool) -> &'static str {
    if dark { "basic-v2-dark" } else { "basic-v2" }
}

/// Clear color behind missing basemap tiles, matching each client's theme.
#[must_use]
pub fn map_background(dark: bool) -> Rgba<u8> {
    if dark {
        Rgba([24, 25, 28, 255])
    } else {
        Rgba([213, 227, 236, 255])
    }
}

/// MapTiler's bare `{z}/{x}/{y}` path returns 512×512 (larger geographic coverage).
/// Request the explicit `256/` size so XYZ indices match IEM / OSM mercator tiles.
#[must_use]
pub fn maptiler_tile_url(zoom: u32, x: u32, y: u32, key: &str, dark: bool) -> String {
    let style = maptiler_style(dark);
    format!("https://api.maptiler.com/maps/{style}/256/{zoom}/{x}/{y}.png?key={key}")
}

/// Public OSM raster tiles. The applet only requests these when the user opts in.
/// The OSMF tile usage policy forbids shipping an app that hits this server by default.
#[must_use]
pub fn osm_tile_url(zoom: u32, x: u32, y: u32) -> String {
    format!("https://tile.openstreetmap.org/{zoom}/{x}/{y}.png")
}

#[must_use]
pub fn lat_lon_to_tile(latitude: f64, longitude: f64, zoom: u32) -> TilePoint {
    let (x, y) = world(latitude, longitude, zoom);
    let tile_x = x.floor().max(0.0) as u32;
    let tile_y = y.floor().max(0.0) as u32;
    TilePoint {
        zoom,
        x: tile_x,
        y: tile_y,
        pixel_x: clamp_pixel((x - f64::from(tile_x)) * f64::from(TILE_SIZE)),
        pixel_y: clamp_pixel((y - f64::from(tile_y)) * f64::from(TILE_SIZE)),
    }
}

#[must_use]
pub fn tile_window(
    latitude: f64,
    longitude: f64,
    zoom: u32,
    span_x: u32,
    span_y: u32,
) -> TileWindow {
    let (x, y) = world(latitude, longitude, zoom);
    let limit = (1i32 << zoom) - span_x as i32;
    let limit_y = (1i32 << zoom) - span_y as i32;
    let origin_x =
        round_half_away_from_zero(x - f64::from(span_x) / 2.0).clamp(0, limit.max(0)) as u32;
    let origin_y =
        round_half_away_from_zero(y - f64::from(span_y) / 2.0).clamp(0, limit_y.max(0)) as u32;
    let pin_x =
        round_half_away_from_zero((x - f64::from(origin_x)) * f64::from(TILE_SIZE)).max(0) as u32;
    let pin_y =
        round_half_away_from_zero((y - f64::from(origin_y)) * f64::from(TILE_SIZE)).max(0) as u32;
    TileWindow {
        zoom,
        origin_x,
        origin_y,
        span_x,
        span_y,
        pin_x,
        pin_y,
    }
}

/// Center, zoom, pan, and size for [`map_viewport`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MapCamera {
    pub latitude: f64,
    pub longitude: f64,
    pub zoom: u32,
    pub pan_x: f64,
    pub pan_y: f64,
    pub view_width: u32,
    pub view_height: u32,
    pub margin: u32,
}

/// Continuous camera used while the applet pans and zooms.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GestureCamera {
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
}

/// Affine map from a settled radar bitmap to the live camera.
///
/// `sx_live = scale * sx_settled + tx` in CSS / logical pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SnapshotTransform {
    pub scale: f64,
    pub tx: f64,
    pub ty: f64,
}

/// Integer tile camera derived from a continuous gesture camera.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TileCamera {
    pub zoom: u32,
    pub pan_x: f64,
    pub pan_y: f64,
    pub view_width: u32,
    pub view_height: u32,
    /// Scale from tile pixels to logical view pixels: `2^(zoom - floor(zoom))`.
    pub scale: f64,
}

/// Affine map from a settled radar bitmap to the live camera.
#[must_use]
pub fn snapshot_transform(
    settled: GestureCamera,
    live: GestureCamera,
    width: f64,
    height: f64,
) -> SnapshotTransform {
    let scale = 2f64.powf(live.zoom - settled.zoom);
    SnapshotTransform {
        scale,
        tx: width / 2.0 + live.pan_x - scale * (width / 2.0 + settled.pan_x),
        ty: height / 2.0 + live.pan_y - scale * (height / 2.0 + settled.pan_y),
    }
}

/// Zoom toward a screen origin, keeping that point fixed in the view.
#[must_use]
pub fn zoom_toward(
    camera: GestureCamera,
    next_zoom: f64,
    origin_x: f64,
    origin_y: f64,
    width: f64,
    height: f64,
) -> GestureCamera {
    let zoom = next_zoom.clamp(f64::from(APPLET_ZOOM_MIN), f64::from(APPLET_ZOOM_MAX));
    if (zoom - camera.zoom).abs() < f64::EPSILON {
        return GestureCamera {
            zoom,
            pan_x: camera.pan_x,
            pan_y: camera.pan_y,
        };
    }
    let factor = 2f64.powf(zoom - camera.zoom);
    GestureCamera {
        zoom,
        pan_x: factor * (width / 2.0 + camera.pan_x - origin_x) - width / 2.0 + origin_x,
        pan_y: factor * (height / 2.0 + camera.pan_y - origin_y) - height / 2.0 + origin_y,
    }
}

/// Ordered parent/child substitutes for a missing tile at `(zoom, x, y)`.
///
/// Zoom is clamped to [`APPLET_ZOOM_MIN`]..=[`APPLET_ZOOM_MAX`]. Ancestors
/// outside the min zoom and children outside the max zoom are omitted.
#[must_use]
pub fn tile_fallbacks(zoom: u32, x: u32, y: u32) -> Vec<TileFallback> {
    let zoom = zoom.clamp(APPLET_ZOOM_MIN, APPLET_ZOOM_MAX);
    let limit = 1u32 << zoom;
    let x = x.min(limit.saturating_sub(1));
    let y = y.min(limit.saturating_sub(1));
    let mut out = Vec::with_capacity(6);

    for steps in 1u32..=2 {
        let parent_zoom = zoom.saturating_sub(steps);
        if parent_zoom < APPLET_ZOOM_MIN || parent_zoom >= zoom {
            continue;
        }
        let shift = steps;
        let parent_x = x >> shift;
        let parent_y = y >> shift;
        let cell = TILE_SIZE >> shift;
        let src_x = (x & ((1 << shift) - 1)) * cell;
        let src_y = (y & ((1 << shift) - 1)) * cell;
        out.push(TileFallback {
            zoom: parent_zoom,
            x: parent_x,
            y: parent_y,
            src_x,
            src_y,
            src_w: cell,
            src_h: cell,
            dest_x: 0,
            dest_y: 0,
            dest_w: TILE_SIZE,
            dest_h: TILE_SIZE,
        });
    }

    let child_zoom = zoom + 1;
    if child_zoom <= APPLET_ZOOM_MAX {
        let half = TILE_SIZE / 2;
        for (dx, dy) in [(0u32, 0u32), (1, 0), (0, 1), (1, 1)] {
            out.push(TileFallback {
                zoom: child_zoom,
                x: x * 2 + dx,
                y: y * 2 + dy,
                src_x: 0,
                src_y: 0,
                src_w: TILE_SIZE,
                src_h: TILE_SIZE,
                dest_x: dx * half,
                dest_y: dy * half,
                dest_w: half,
                dest_h: half,
            });
        }
    }

    out
}

/// Map a continuous zoom onto the integer [`map_viewport`] camera.
#[must_use]
pub fn tile_camera(
    zoom: f64,
    pan_x: f64,
    pan_y: f64,
    view_width: u32,
    view_height: u32,
) -> TileCamera {
    let zoom = zoom.clamp(f64::from(APPLET_ZOOM_MIN), f64::from(APPLET_ZOOM_MAX));
    let tile_zoom = zoom.floor() as u32;
    let tile_zoom = tile_zoom.clamp(APPLET_ZOOM_MIN, APPLET_ZOOM_MAX);
    let scale = 2f64.powf(zoom - f64::from(tile_zoom));
    let view_width = ((f64::from(view_width.max(1)) / scale).round() as u32).max(1);
    let view_height = ((f64::from(view_height.max(1)) / scale).round() as u32).max(1);
    TileCamera {
        zoom: tile_zoom,
        pan_x: pan_x / scale,
        pan_y: pan_y / scale,
        view_width,
        view_height,
        scale,
    }
}

/// Mercator unit coordinates for a latitude and longitude (zoom-independent).
#[must_use]
pub fn pin_mercator(latitude: f64, longitude: f64) -> (f64, f64) {
    let mx = (longitude + 180.0) / 360.0;
    let lat_rad = latitude.to_radians();
    let my = (1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / std::f64::consts::PI) / 2.0;
    (mx, my)
}

/// Screen point for a mercator location under a continuous camera.
#[must_use]
pub fn world_to_screen(
    latitude: f64,
    longitude: f64,
    camera: GestureCamera,
    width: f64,
    height: f64,
    mx: f64,
    my: f64,
) -> (f64, f64) {
    let (pin_x, pin_y) = pin_mercator(latitude, longitude);
    (
        (mx - pin_x) * f64::from(TILE_SIZE) * 2f64.powf(camera.zoom) + width / 2.0 + camera.pan_x,
        (my - pin_y) * f64::from(TILE_SIZE) * 2f64.powf(camera.zoom) + height / 2.0 + camera.pan_y,
    )
}

/// Resize a raster to `width` by `height`.
///
/// Scale near 1.0 uses nearest neighbor so integer zooms stay sharp.
#[must_use]
pub fn scale_raster(source: &Raster, width: u32, height: u32) -> Raster {
    let width = width.max(1);
    let height = height.max(1);
    if source.width == width && source.height == height {
        return source.clone();
    }
    let Some(image) = RgbaImage::from_raw(source.width, source.height, source.pixels.clone())
    else {
        return Raster {
            width,
            height,
            pixels: vec![0; (width * height * 4) as usize],
        };
    };
    let sx = f64::from(width) / f64::from(source.width.max(1));
    let sy = f64::from(height) / f64::from(source.height.max(1));
    let integer_scale = (sx - sx.round()).abs() < 0.001
        && (sy - sy.round()).abs() < 0.001
        && sx >= 1.0
        && sy >= 1.0;
    let filter = if integer_scale {
        imageops::FilterType::Nearest
    } else {
        imageops::FilterType::Triangle
    };
    let resized = imageops::resize(&image, width, height, filter);
    Raster {
        width: resized.width(),
        height: resized.height(),
        pixels: resized.into_raw(),
    }
}

/// Tile grid covering a panned/zoomed view, with a one-tile margin by default.
///
/// `pan_x`/`pan_y` are screen pixels: positive values move the map content
/// right/down, matching the web `RadarMap` canvas.
#[must_use]
pub fn map_viewport(camera: MapCamera) -> MapViewport {
    let zoom = camera.zoom.clamp(APPLET_ZOOM_MIN, APPLET_ZOOM_MAX);
    let view_width = camera.view_width.max(1);
    let view_height = camera.view_height.max(1);
    let (cx, cy) = world(camera.latitude, camera.longitude, zoom);
    let left = cx
        - f64::from(view_width) / 2.0 / f64::from(TILE_SIZE)
        - camera.pan_x / f64::from(TILE_SIZE);
    let top = cy
        - f64::from(view_height) / 2.0 / f64::from(TILE_SIZE)
        - camera.pan_y / f64::from(TILE_SIZE);
    let limit = 1u32 << zoom;
    let margin = camera.margin as i32;
    let x0 = (left.floor() as i32 - margin).max(0) as u32;
    let y0 = (top.floor() as i32 - margin).max(0) as u32;
    let x1 = ((left + f64::from(view_width) / f64::from(TILE_SIZE)).floor() as i32 + margin)
        .clamp(0, limit.saturating_sub(1) as i32) as u32;
    let y1 = ((top + f64::from(view_height) / f64::from(TILE_SIZE)).floor() as i32 + margin)
        .clamp(0, limit.saturating_sub(1) as i32) as u32;
    let origin_x = x0.min(limit.saturating_sub(1));
    let origin_y = y0.min(limit.saturating_sub(1));
    let span_x = x1.saturating_sub(origin_x).saturating_add(1).max(1);
    let span_y = y1.saturating_sub(origin_y).saturating_add(1).max(1);
    let crop_x = round_half_away_from_zero((left - f64::from(origin_x)) * f64::from(TILE_SIZE))
        .max(0) as u32;
    let crop_y =
        round_half_away_from_zero((top - f64::from(origin_y)) * f64::from(TILE_SIZE)).max(0) as u32;
    let pin_x = round_half_away_from_zero(f64::from(view_width) / 2.0 + camera.pan_x);
    let pin_y = round_half_away_from_zero(f64::from(view_height) / 2.0 + camera.pan_y);
    MapViewport {
        zoom,
        origin_x,
        origin_y,
        span_x,
        span_y,
        crop_x,
        crop_y,
        view_width,
        view_height,
        pin_x,
        pin_y,
    }
}

/// Stack basemap and radar tiles for an interactive viewport and draw the pin.
///
/// Missing tiles leave `background` (basemap) or stay transparent (radar).
/// Output size matches `viewport.view_width` by `viewport.view_height`.
pub fn compose_viewport(
    viewport: &MapViewport,
    basemap: &[Option<DecodedTile>],
    radar: &[Option<DecodedTile>],
    background: Rgba<u8>,
) -> Result<Raster, Error> {
    let mut output = compose_viewport_layers(viewport, basemap, radar, background)?;
    draw_pin(&mut output, viewport.pin_x, viewport.pin_y);
    Ok(Raster {
        width: output.width(),
        height: output.height(),
        pixels: output.into_raw(),
    })
}

/// Basemap (or `background` fill) only. No radar underlay or pin for Relief.
///
/// Relief draws its pin mast above the echo heightfield in `render_relief`.
pub fn compose_viewport_ground(
    viewport: &MapViewport,
    basemap: &[Option<DecodedTile>],
    background: Rgba<u8>,
) -> Result<Raster, Error> {
    let output = compose_viewport_layers(viewport, basemap, &[], background)?;
    Ok(Raster {
        width: output.width(),
        height: output.height(),
        pixels: output.into_raw(),
    })
}

/// Radar tiles only on a transparent clear. Same crop and size as the ground.
pub fn compose_viewport_radar_layer(
    viewport: &MapViewport,
    radar: &[Option<DecodedTile>],
) -> Result<Raster, Error> {
    let output = compose_viewport_layers(viewport, &[], radar, Rgba([0, 0, 0, 0]))?;
    Ok(Raster {
        width: output.width(),
        height: output.height(),
        pixels: output.into_raw(),
    })
}

fn compose_viewport_layers(
    viewport: &MapViewport,
    basemap: &[Option<DecodedTile>],
    radar: &[Option<DecodedTile>],
    clear: Rgba<u8>,
) -> Result<RgbaImage, Error> {
    let grid = viewport.as_tile_window();
    let width = grid.span_x.saturating_mul(TILE_SIZE);
    let height = grid.span_y.saturating_mul(TILE_SIZE);
    if width == 0 || height == 0 || viewport.view_width == 0 || viewport.view_height == 0 {
        return Err(Error::Parse("map viewport is empty".into()));
    }
    let crop_w = viewport.view_width.min(width);
    let crop_h = viewport.view_height.min(height);
    let max_left = width.saturating_sub(crop_w);
    let max_top = height.saturating_sub(crop_h);
    let left = viewport.crop_x.min(max_left);
    let top = viewport.crop_y.min(max_top);
    // Allocate only the visible crop; blits clip against the buffer bounds.
    let mut image = RgbaImage::from_pixel(crop_w, crop_h, clear);
    let offset_x = i64::from(left);
    let offset_y = i64::from(top);
    blit_tiles(&mut image, &grid, basemap, offset_x, offset_y);
    blit_overlay_tiles(&mut image, &grid, radar, offset_x, offset_y);

    if crop_w == viewport.view_width && crop_h == viewport.view_height {
        Ok(image)
    } else {
        Ok(imageops::resize(
            &image,
            viewport.view_width,
            viewport.view_height,
            imageops::FilterType::Triangle,
        ))
    }
}

/// Stack basemap tiles, radar tiles, crop around the pin, and draw the pin.
///
/// Missing tiles leave the pale background (basemap) or stay transparent (radar).
pub fn compose_radar_map(
    grid: &TileWindow,
    basemap: &[Option<Vec<u8>>],
    radar: &[Option<Vec<u8>>],
) -> Result<Raster, Error> {
    let decode_layer = |tiles: &[Option<Vec<u8>>]| -> Vec<Option<DecodedTile>> {
        tiles
            .iter()
            .map(|item| item.as_ref().and_then(|bytes| decode_map_tile(bytes)))
            .collect()
    };
    let basemap_decoded = decode_layer(basemap);
    let radar_decoded = decode_layer(radar);
    let width = grid.span_x.saturating_mul(TILE_SIZE);
    let height = grid.span_y.saturating_mul(TILE_SIZE);
    if width == 0 || height == 0 {
        return Err(Error::Parse("map grid is empty".into()));
    }
    let crop_w = 512.min(width);
    let crop_h = 340.min(height);
    let pin_x = grid.pin_x.min(width.saturating_sub(1));
    let pin_y = grid.pin_y.min(height.saturating_sub(1));
    let left = (pin_x as i32 - crop_w as i32 / 2).clamp(0, (width - crop_w) as i32) as u32;
    let top = (pin_y as i32 - crop_h as i32 / 2).clamp(0, (height - crop_h) as i32) as u32;
    let local_x = pin_x as i32 - left as i32;
    let local_y = pin_y as i32 - top as i32;
    let scale_x = f64::from(MAP_DISPLAY_WIDTH) / f64::from(crop_w);
    let scale_y = f64::from(MAP_DISPLAY_HEIGHT) / f64::from(crop_h);
    let draw_x = (f64::from(local_x) * scale_x).round() as i32;
    let draw_y = (f64::from(local_y) * scale_y).round() as i32;
    let viewport = MapViewport {
        zoom: grid.zoom,
        origin_x: grid.origin_x,
        origin_y: grid.origin_y,
        span_x: grid.span_x,
        span_y: grid.span_y,
        crop_x: left,
        crop_y: top,
        view_width: MAP_DISPLAY_WIDTH,
        view_height: MAP_DISPLAY_HEIGHT,
        pin_x: draw_x,
        pin_y: draw_y,
    };
    compose_viewport(
        &viewport,
        &basemap_decoded,
        &radar_decoded,
        map_background(false),
    )
}

fn frame(offset_minutes: u32, now: Timestamp) -> RadarFrame {
    let label = if offset_minutes == 0 {
        "Latest scan".to_string()
    } else {
        format!("{offset_minutes} min ago")
    };
    RadarFrame {
        offset_minutes,
        instant: radar_frame_instant(offset_minutes, now),
        layer: radar_layer(offset_minutes, now),
        label,
    }
}

fn world(latitude: f64, longitude: f64, zoom: u32) -> (f64, f64) {
    let tiles = f64::from(1u32 << zoom);
    let x = (longitude + 180.0) / 360.0 * tiles;
    let lat_rad = latitude.to_radians();
    let y = (1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / std::f64::consts::PI) / 2.0 * tiles;
    (x, y)
}

fn clamp_pixel(value: f64) -> u32 {
    round_half_away_from_zero(value).clamp(0, 255) as u32
}

fn blit_tiles(
    image: &mut RgbaImage,
    grid: &TileWindow,
    tiles: &[Option<DecodedTile>],
    offset_x: i64,
    offset_y: i64,
) {
    for row in 0..grid.span_y {
        for col in 0..grid.span_x {
            let index = (row * grid.span_x + col) as usize;
            let Some(tile) = tiles.get(index).and_then(Option::as_ref) else {
                continue;
            };
            imageops::overlay(
                image,
                tile.as_ref(),
                i64::from(col * TILE_SIZE) - offset_x,
                i64::from(row * TILE_SIZE) - offset_y,
            );
        }
    }
}

/// Fill that radar pixels blend onto before they cover the basemap.
///
/// The light fill is deliberate in both appearances. A translucent echo over a
/// dark basemap would read darker than the same echo in light mode.
fn overlay_base() -> Rgba<u8> {
    map_background(false)
}

/// Blend one color channel over the light radar fill. `alpha` is not zero.
#[inline]
fn flatten_overlay_channel(value: u8, alpha: u32, base: u8) -> u8 {
    ((u32::from(value) * alpha + u32::from(base) * (255 - alpha)) / 255) as u8
}

/// Resolve one radar pixel against [`overlay_base`]. `None` means transparent.
///
/// Wet pixels come out opaque, so the basemap under them cannot tint them.
/// Clear pixels stay transparent, so the basemap still shows through.
#[cfg(test)]
#[inline]
fn flatten_overlay_pixel(source: Rgba<u8>, base: Rgba<u8>) -> Option<Rgba<u8>> {
    let alpha = u32::from(source[3]);
    if alpha == 0 {
        return None;
    }
    let mut out = [0u8; 4];
    for channel in 0..3 {
        out[channel] = flatten_overlay_channel(source[channel], alpha, base[channel]);
    }
    out[3] = 255;
    Some(Rgba(out))
}

#[cfg(test)]
fn flatten_overlay_tile(tile: &RgbaImage) -> RgbaImage {
    let base = overlay_base();
    let mut out = tile.clone();
    for pixel in out.pixels_mut() {
        if let Some(flat) = flatten_overlay_pixel(*pixel, base) {
            *pixel = flat;
        }
    }
    out
}

/// Blend one radar tile over the light fill into the cropped output, without a temp copy.
fn blend_overlay_tile(image: &mut RgbaImage, tile: &RgbaImage, x: i64, y: i64, base: Rgba<u8>) {
    let tile_w = tile.width();
    let img_w = image.width();
    let x0 = x.max(0);
    let y0 = y.max(0);
    let x1 = (x + i64::from(tile_w)).min(i64::from(img_w));
    let y1 = (y + i64::from(tile.height())).min(i64::from(image.height()));
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let tile_raw = tile.as_raw();
    let out_raw = image.as_mut();
    for dy in y0..y1 {
        let sy = (dy - y) as u32;
        let row = (dy as u32 * img_w) as usize;
        for dx in x0..x1 {
            let sx = (dx - x) as u32;
            let src = (sy * tile_w + sx) as usize * 4;
            let alpha = u32::from(tile_raw[src + 3]);
            if alpha == 0 {
                continue;
            }
            let dst = (row + dx as usize) * 4;
            out_raw[dst] = flatten_overlay_channel(tile_raw[src], alpha, base[0]);
            out_raw[dst + 1] = flatten_overlay_channel(tile_raw[src + 1], alpha, base[1]);
            out_raw[dst + 2] = flatten_overlay_channel(tile_raw[src + 2], alpha, base[2]);
            out_raw[dst + 3] = 255;
        }
    }
}

fn blit_overlay_tiles(
    image: &mut RgbaImage,
    grid: &TileWindow,
    tiles: &[Option<DecodedTile>],
    offset_x: i64,
    offset_y: i64,
) {
    let base = overlay_base();
    for row in 0..grid.span_y {
        for col in 0..grid.span_x {
            let index = (row * grid.span_x + col) as usize;
            let Some(tile) = tiles.get(index).and_then(Option::as_ref) else {
                continue;
            };
            blend_overlay_tile(
                image,
                tile.as_ref(),
                i64::from(col * TILE_SIZE) - offset_x,
                i64::from(row * TILE_SIZE) - offset_y,
                base,
            );
        }
    }
}

/// Decode a PNG tile once for the applet cache.
#[must_use]
pub fn decode_map_tile(bytes: &[u8]) -> Option<DecodedTile> {
    decode_map_tile_uncached(bytes).map(Arc::new)
}

fn decode_map_tile_uncached(bytes: &[u8]) -> Option<RgbaImage> {
    let image = image::load_from_memory(bytes).ok()?.to_rgba8();
    if image.width() == TILE_SIZE && image.height() == TILE_SIZE {
        Some(image)
    } else {
        Some(imageops::resize(
            &image,
            TILE_SIZE,
            TILE_SIZE,
            imageops::FilterType::Triangle,
        ))
    }
}

fn draw_pin(image: &mut RgbaImage, x: i32, y: i32) {
    draw_disc(image, x, y - 8, 8, Rgba([255, 255, 255, 255]));
    draw_disc(image, x, y - 8, 5, Rgba([225, 29, 72, 255]));
    draw_disc(image, x, y, 3, Rgba([225, 29, 72, 255]));
}

fn draw_disc(image: &mut RgbaImage, cx: i32, cy: i32, radius: i32, color: Rgba<u8>) {
    let radius_sq = radius * radius;
    let width = image.width() as i32;
    let height = image.height() as i32;
    for py in (cy - radius).max(0)..=(cy + radius).min(height - 1) {
        for px in (cx - radius).max(0)..=(cx + radius).min(width - 1) {
            let dx = px - cx;
            let dy = py - cy;
            if dx * dx + dy * dy <= radius_sq {
                image.put_pixel(px as u32, py as u32, color);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::{
        APPLET_ZOOM_MAX, APPLET_ZOOM_MIN, DecodedTile, GestureCamera, MAP_DISPLAY_HEIGHT,
        MAP_DISPLAY_WIDTH, MapCamera, MapViewport, TILE_SIZE, TileWindow, compose_radar_map,
        compose_viewport, decode_map_tile, map_background, map_viewport, maptiler_style,
        maptiler_tile_url, pin_mercator, radar_layer, snapshot_transform, tile_fallbacks,
        world_to_screen, zoom_toward,
    };
    use image::{ExtendedColorType, ImageEncoder, Rgba, RgbaImage, codecs::png::PngEncoder};
    use jiff::Timestamp;

    #[test]
    fn radar_layer_uses_hsr_latest_and_even_minute_archive() {
        let now: Timestamp = "2026-11-20T05:10:00Z".parse().expect("now");
        assert_eq!(radar_layer(0, now), "q2-hsr-900913");
        assert_eq!(radar_layer(55, now), "mrms::lcref-202611200414");
        assert_eq!(radar_layer(10, now), "mrms::lcref-202611200500");
    }

    #[test]
    fn compose_draws_a_pin_on_a_solid_basemap() {
        let tile = RgbaImage::from_pixel(256, 256, Rgba([10, 20, 200, 255]));
        let mut bytes = Vec::new();
        PngEncoder::new(&mut bytes)
            .write_image(tile.as_raw(), 256, 256, ExtendedColorType::Rgba8)
            .expect("png");
        let grid = TileWindow {
            zoom: 1,
            origin_x: 0,
            origin_y: 0,
            span_x: 1,
            span_y: 1,
            pin_x: 128,
            pin_y: 128,
        };
        let raster = compose_radar_map(&grid, &[Some(bytes)], &[None]).expect("compose");
        assert_eq!(raster.width, MAP_DISPLAY_WIDTH);
        assert_eq!(raster.height, MAP_DISPLAY_HEIGHT);
        let head = pixel(&raster.pixels, raster.width, 200, 122);
        assert!(head[0] > 180, "pin red channel {}", head[0]);
        assert!(head[2] < 120, "pin blue channel {}", head[2]);
        let corner = pixel(&raster.pixels, raster.width, 4, 4);
        assert!(corner[2] > 150, "basemap blue channel {}", corner[2]);
    }

    #[test]
    fn map_viewport_centers_pin_with_zero_pan() {
        let view = map_viewport(MapCamera {
            latitude: 41.6,
            longitude: -93.6,
            zoom: 7,
            pan_x: 0.0,
            pan_y: 0.0,
            view_width: 880,
            view_height: 520,
            margin: 1,
        });
        assert_eq!(view.zoom, 7);
        assert_eq!(view.view_width, 880);
        assert_eq!(view.view_height, 520);
        assert_eq!(view.pin_x, 440);
        assert_eq!(view.pin_y, 260);
        assert!(view.span_x >= 3);
        assert!(view.span_y >= 3);
        assert_eq!(
            view.tile_coords().len(),
            (view.span_x * view.span_y) as usize
        );
    }

    #[test]
    fn map_viewport_pan_moves_pin() {
        let view = map_viewport(MapCamera {
            latitude: 41.6,
            longitude: -93.6,
            zoom: 7,
            pan_x: 40.0,
            pan_y: -20.0,
            view_width: 400,
            view_height: 300,
            margin: 1,
        });
        assert_eq!(view.pin_x, 240);
        assert_eq!(view.pin_y, 130);
    }

    #[test]
    fn map_viewport_clamps_zoom() {
        assert_eq!(
            map_viewport(MapCamera {
                latitude: 0.0,
                longitude: 0.0,
                zoom: 1,
                pan_x: 0.0,
                pan_y: 0.0,
                view_width: 100,
                view_height: 100,
                margin: 0,
            })
            .zoom,
            APPLET_ZOOM_MIN
        );
        assert_eq!(
            map_viewport(MapCamera {
                latitude: 0.0,
                longitude: 0.0,
                zoom: 20,
                pan_x: 0.0,
                pan_y: 0.0,
                view_width: 100,
                view_height: 100,
                margin: 0,
            })
            .zoom,
            APPLET_ZOOM_MAX
        );
    }

    #[test]
    fn radar_blends_onto_the_light_stage_fill() {
        let mut tile = RgbaImage::from_pixel(2, 2, Rgba([0, 0, 0, 0]));
        tile.put_pixel(0, 0, Rgba([200, 0, 0, 128]));
        let flat = super::flatten_overlay_tile(&tile);
        let base = map_background(false);
        assert_eq!(flat.get_pixel(0, 0)[3], 255);
        assert_eq!(
            flat.get_pixel(0, 0)[0],
            ((200 * 128 + u32::from(base[0]) * 127) / 255) as u8
        );
        assert_eq!(flat.get_pixel(1, 1)[3], 0);
    }

    #[test]
    fn compose_viewport_matches_compose_radar_map_on_same_png_bytes() {
        let basemap = RgbaImage::from_pixel(256, 256, Rgba([40, 80, 120, 255]));
        let mut basemap_bytes = Vec::new();
        PngEncoder::new(&mut basemap_bytes)
            .write_image(basemap.as_raw(), 256, 256, ExtendedColorType::Rgba8)
            .expect("png");
        let radar = RgbaImage::from_pixel(256, 256, Rgba([200, 50, 50, 180]));
        let mut radar_bytes = Vec::new();
        PngEncoder::new(&mut radar_bytes)
            .write_image(radar.as_raw(), 256, 256, ExtendedColorType::Rgba8)
            .expect("png");
        let grid = TileWindow {
            zoom: 7,
            origin_x: 0,
            origin_y: 0,
            span_x: 3,
            span_y: 3,
            pin_x: 384,
            pin_y: 384,
        };
        let basemap_tiles = vec![Some(basemap_bytes.clone()); 9];
        let radar_tiles = vec![Some(radar_bytes.clone()); 9];
        let legacy =
            compose_radar_map(&grid, &basemap_tiles, &radar_tiles).expect("legacy compose");
        let basemap_decoded: Vec<Option<DecodedTile>> = basemap_tiles
            .iter()
            .map(|tile| tile.as_ref().and_then(|bytes| decode_map_tile(bytes)))
            .collect();
        let radar_decoded: Vec<Option<DecodedTile>> = radar_tiles
            .iter()
            .map(|tile| tile.as_ref().and_then(|bytes| decode_map_tile(bytes)))
            .collect();
        let width = grid.span_x * 256;
        let height = grid.span_y * 256;
        let crop_w = 512.min(width);
        let crop_h = 340.min(height);
        let pin_x = grid.pin_x.min(width.saturating_sub(1));
        let pin_y = grid.pin_y.min(height.saturating_sub(1));
        let left = (pin_x as i32 - crop_w as i32 / 2).clamp(0, (width - crop_w) as i32) as u32;
        let top = (pin_y as i32 - crop_h as i32 / 2).clamp(0, (height - crop_h) as i32) as u32;
        let local_x = pin_x as i32 - left as i32;
        let local_y = pin_y as i32 - top as i32;
        let scale_x = f64::from(MAP_DISPLAY_WIDTH) / f64::from(crop_w);
        let scale_y = f64::from(MAP_DISPLAY_HEIGHT) / f64::from(crop_h);
        let draw_x = (f64::from(local_x) * scale_x).round() as i32;
        let draw_y = (f64::from(local_y) * scale_y).round() as i32;
        let viewport = MapViewport {
            zoom: grid.zoom,
            origin_x: grid.origin_x,
            origin_y: grid.origin_y,
            span_x: grid.span_x,
            span_y: grid.span_y,
            crop_x: left,
            crop_y: top,
            view_width: MAP_DISPLAY_WIDTH,
            view_height: MAP_DISPLAY_HEIGHT,
            pin_x: draw_x,
            pin_y: draw_y,
        };
        let modern = compose_viewport(
            &viewport,
            &basemap_decoded,
            &radar_decoded,
            map_background(false),
        )
        .expect("viewport");
        assert_eq!(legacy.width, modern.width);
        assert_eq!(legacy.height, modern.height);
        assert_eq!(legacy.pixels, modern.pixels);
    }

    #[test]
    fn maptiler_and_background_follow_appearance() {
        assert_eq!(
            maptiler_tile_url(7, 30, 46, "secret-key", false),
            "https://api.maptiler.com/maps/basic-v2/256/7/30/46.png?key=secret-key"
        );
        assert_eq!(
            maptiler_tile_url(7, 30, 46, "secret-key", true),
            "https://api.maptiler.com/maps/basic-v2-dark/256/7/30/46.png?key=secret-key"
        );
        assert_eq!(maptiler_style(true), "basic-v2-dark");
        assert_eq!(map_background(false), Rgba([213, 227, 236, 255]));
        assert_eq!(map_background(true), Rgba([24, 25, 28, 255]));
    }

    #[test]
    fn compose_viewport_matches_view_size_and_draws_pin() {
        let tile = Arc::new(RgbaImage::from_pixel(256, 256, Rgba([10, 20, 200, 255])));
        let view = map_viewport(MapCamera {
            latitude: 0.0,
            longitude: 0.0,
            zoom: 5,
            pan_x: 0.0,
            pan_y: 0.0,
            view_width: 200,
            view_height: 150,
            margin: 0,
        });
        let tiles: Vec<Option<DecodedTile>> = (0..(view.span_x * view.span_y))
            .map(|_| Some(Arc::clone(&tile)))
            .collect();
        let raster = compose_viewport(
            &view,
            &tiles,
            &vec![None; tiles.len()],
            map_background(false),
        )
        .expect("compose");
        assert_eq!(raster.width, 200);
        assert_eq!(raster.height, 150);
        let pin = pixel(
            &raster.pixels,
            raster.width,
            view.pin_x.clamp(0, 199) as u32,
            (view.pin_y - 8).clamp(0, 149) as u32,
        );
        assert!(pin[0] > 180, "pin red channel {}", pin[0]);
    }

    #[test]
    fn snapshot_transform_maps_settled_point_to_live() {
        let latitude = 41.6;
        let longitude = -93.6;
        let width = 400.0;
        let height = 280.0;
        let settled = GestureCamera {
            zoom: 6.25,
            pan_x: 40.0,
            pan_y: -20.0,
        };
        let live = GestureCamera {
            zoom: 7.1,
            pan_x: -15.0,
            pan_y: 30.0,
        };
        let sx = 120.0;
        let sy = 90.0;
        let (pin_x, pin_y) = pin_mercator(latitude, longitude);
        // Invert settled screen → world using continuous mercator.
        let tiles = 2f64.powf(settled.zoom);
        let mx = pin_x + (sx - width / 2.0 - settled.pan_x) / (256.0 * tiles);
        let my = pin_y + (sy - height / 2.0 - settled.pan_y) / (256.0 * tiles);
        let (expected_x, expected_y) =
            world_to_screen(latitude, longitude, live, width, height, mx, my);
        let xform = snapshot_transform(settled, live, width, height);
        let mapped_x = xform.scale * sx + xform.tx;
        let mapped_y = xform.scale * sy + xform.ty;
        assert!((mapped_x - expected_x).abs() < 1e-6);
        assert!((mapped_y - expected_y).abs() < 1e-6);
    }

    #[test]
    fn snapshot_transform_is_identity_when_cameras_match() {
        let camera = GestureCamera {
            zoom: 6.0,
            pan_x: 12.0,
            pan_y: -8.0,
        };
        let xform = snapshot_transform(camera, camera, 320.0, 240.0);
        assert!((xform.scale - 1.0).abs() < 1e-12);
        assert!(xform.tx.abs() < 1e-10);
        assert!(xform.ty.abs() < 1e-10);
    }

    #[test]
    fn tile_fallbacks_lists_ancestors_then_children() {
        let list = tile_fallbacks(7, 30, 47);
        assert_eq!(list.len(), 6);
        assert_eq!(list[0].zoom, 6);
        assert_eq!(list[0].x, 15);
        assert_eq!(list[0].y, 23);
        assert_eq!(list[0].src_x, 0);
        assert_eq!(list[0].src_y, 128);
        assert_eq!(list[0].src_w, 128);
        assert_eq!(list[0].dest_w, TILE_SIZE);
        assert_eq!(list[1].zoom, 5);
        assert_eq!(list[1].x, 7);
        assert_eq!(list[1].y, 11);
        assert_eq!(list[1].src_x, 128);
        assert_eq!(list[1].src_y, 192);
        assert_eq!(list[1].src_w, 64);
        assert_eq!(list[2].zoom, 8);
        assert_eq!(list[2].x, 60);
        assert_eq!(list[2].y, 94);
        assert_eq!(list[2].dest_x, 0);
        assert_eq!(list[2].dest_y, 0);
        assert_eq!(list[2].dest_w, 128);
        assert_eq!(list[5].x, 61);
        assert_eq!(list[5].y, 95);
        assert_eq!(list[5].dest_x, 128);
        assert_eq!(list[5].dest_y, 128);
    }

    #[test]
    fn tile_fallbacks_omits_ancestors_at_min_zoom() {
        let list = tile_fallbacks(APPLET_ZOOM_MIN, 4, 5);
        assert!(list.iter().all(|item| item.zoom > APPLET_ZOOM_MIN));
        assert_eq!(list.len(), 4);
        assert_eq!(list[0].zoom, APPLET_ZOOM_MIN + 1);
    }

    #[test]
    fn tile_fallbacks_omits_children_at_max_zoom() {
        let list = tile_fallbacks(APPLET_ZOOM_MAX, 100, 200);
        assert!(list.iter().all(|item| item.zoom < APPLET_ZOOM_MAX));
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].zoom, APPLET_ZOOM_MAX - 1);
        assert_eq!(list[1].zoom, APPLET_ZOOM_MAX - 2);
    }

    #[test]
    fn zoom_toward_keeps_origin_fixed() {
        let latitude = 35.1;
        let longitude = -106.6;
        let width = 500.0;
        let height = 300.0;
        let origin_x = 200.0;
        let origin_y = 100.0;
        let before = GestureCamera {
            zoom: 6.0,
            pan_x: 0.0,
            pan_y: 0.0,
        };
        let after = zoom_toward(before, 7.0, origin_x, origin_y, width, height);
        let (pin_x, pin_y) = pin_mercator(latitude, longitude);
        let mx = pin_x + (origin_x - width / 2.0 - before.pan_x) / (256.0 * 2f64.powf(before.zoom));
        let my =
            pin_y + (origin_y - height / 2.0 - before.pan_y) / (256.0 * 2f64.powf(before.zoom));
        let (sx, sy) = world_to_screen(latitude, longitude, after, width, height, mx, my);
        assert!((sx - origin_x).abs() < 1e-6);
        assert!((sy - origin_y).abs() < 1e-6);
    }

    fn pixel(pixels: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
        let index = ((y * width + x) * 4) as usize;
        [
            pixels[index],
            pixels[index + 1],
            pixels[index + 2],
            pixels[index + 3],
        ]
    }
}
