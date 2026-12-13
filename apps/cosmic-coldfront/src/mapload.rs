// SPDX-License-Identifier: GPL-3.0-only

//! Fetch basemap and MRMS radar tiles and composite them into one image.
//!
//! Tiles are cached by source, zoom, and coordinates so pan/zoom can recompose
//! without refetching. Radar frames load only when the Radar tab needs them.
//! Each IEM radar tile is denoised once at 256×256 and stored in the cache.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::sync::Arc;

use coldfront_core::{
    Alert, DecodedTile, Error, Forecast, HttpClient, LIVE_TILE_MARGIN, MapCamera, MapViewport,
    Place, RadarFrame, Raster, compose_viewport, compose_viewport_ground,
    compose_viewport_radar_layer, decode_map_tile, denoise_radar_png, has_resolved_coordinates,
    iem_tile_url, is_us_zip, map_background, map_viewport, maptiler_tile_url, osm_tile_url,
    radar_frame_at, scale_raster, tile_camera,
};
use cosmic::iced::widget::image::Handle;

/// Compact Radar tab image. Near full popup content width so the on-map timeline
/// (lookback · slider · Now · Play · speed) fits beside the zoom plate.
pub const MAP_VIEW_WIDTH: u32 = 416;
pub const MAP_VIEW_HEIGHT: u32 = 220;
const TILE_MARGIN: u32 = 1;
const DENOISE_CAP: usize = 1024;
const BASEMAP_CAP: usize = 512;
/// Max tiles per live-fetch batch while gesturing.
pub const LIVE_FETCH_BATCH: usize = 24;

/// Shared RGBA bytes so the iced handle and decoded tile do not double memory.
struct SharedPixels(DecodedTile);

impl AsRef<[u8]> for SharedPixels {
    fn as_ref(&self) -> &[u8] {
        self.0.as_raw()
    }
}

/// One decoded tile plus a GPU handle created once at insert.
#[derive(Clone)]
pub struct CachedTile {
    pub image: DecodedTile,
    pub handle: Handle,
}

impl fmt::Debug for CachedTile {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("CachedTile")
            .field("width", &self.image.width())
            .field("height", &self.image.height())
            .finish_non_exhaustive()
    }
}

fn handle_for(image: &DecodedTile) -> Handle {
    Handle::from_rgba(
        image.width(),
        image.height(),
        cosmic::iced::core::Bytes::from_owner(SharedPixels(Arc::clone(image))),
    )
}

#[derive(Clone)]
pub enum BasemapKind {
    /// MapTiler raster tiles. `dark` follows the desktop appearance.
    MapTiler {
        key: String,
        dark: bool,
    },
    /// Opt-in only. The OSMF public tile servers are not a default app backend.
    Osm,
    None,
}

impl BasemapKind {
    #[must_use]
    pub fn is_dark(&self) -> bool {
        matches!(self, Self::MapTiler { dark: true, .. })
    }
}

impl fmt::Debug for BasemapKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MapTiler { .. } => write!(formatter, "MapTiler"),
            Self::Osm => write!(formatter, "Osm"),
            Self::None => write!(formatter, "None"),
        }
    }
}

#[derive(Clone, Debug)]
pub struct WeatherBundle {
    pub place: Place,
    pub forecast: Forecast,
    pub alerts: Vec<Alert>,
}

#[derive(Clone, Debug)]
pub struct LoadedFrame {
    pub offset_minutes: u32,
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    pub radar_tiles: usize,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum TileLayer {
    MapTiler,
    Osm,
    Radar { offset_minutes: u32 },
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct TileKey {
    pub layer: TileLayer,
    pub zoom: u32,
    pub x: u32,
    pub y: u32,
}

#[derive(Clone, Debug, Default)]
pub struct TileCache {
    tiles: HashMap<TileKey, Option<CachedTile>>,
    /// Insertion order for denoised radar tiles (LRU eviction at [`DENOISE_CAP`]).
    denoise_order: VecDeque<TileKey>,
    /// Insertion order for basemap tiles (LRU eviction at [`BASEMAP_CAP`]).
    basemap_order: VecDeque<TileKey>,
}

impl TileCache {
    pub fn clear(&mut self) {
        self.tiles.clear();
        self.denoise_order.clear();
        self.basemap_order.clear();
    }

    /// Drop radar tiles and keep basemap tiles.
    ///
    /// Radar keys carry an offset, not the scan instant, so a cached offset
    /// would keep an old scan forever. A same-place refresh wants the newest
    /// scans and the same basemap.
    pub fn clear_radar(&mut self) {
        self.tiles
            .retain(|key, _| !matches!(key.layer, TileLayer::Radar { .. }));
        self.denoise_order.clear();
    }

    /// Keep successful tiles from `other` without dropping entries already cached.
    ///
    /// Stale fetch tasks still contribute edge tiles when their generation no
    /// longer matches, so pan does not lose work that already finished.
    pub fn absorb(&mut self, other: &TileCache) {
        for (key, value) in &other.tiles {
            if let Some(tile) = value {
                let is_radar = matches!(key.layer, TileLayer::Radar { .. });
                let is_basemap = matches!(key.layer, TileLayer::MapTiler | TileLayer::Osm);
                let already = matches!(self.tiles.get(key), Some(Some(_)));
                self.tiles.insert(*key, Some(tile.clone()));
                if is_radar && !already {
                    self.touch_denoise(*key);
                }
                if is_basemap && !already {
                    self.touch_basemap(*key);
                }
            }
        }
    }

    fn get(&self, key: TileKey) -> Option<&Option<CachedTile>> {
        self.tiles.get(&key)
    }

    /// Successful tile for a key, if present.
    #[must_use]
    pub fn lookup(&self, key: TileKey) -> Option<&CachedTile> {
        self.get(key).and_then(Option::as_ref)
    }

    /// Successful tile by layer coordinates.
    #[must_use]
    pub fn lookup_xy(&self, layer: TileLayer, zoom: u32, x: u32, y: u32) -> Option<&CachedTile> {
        self.lookup(TileKey { layer, zoom, x, y })
    }

    pub(crate) fn insert_ok(&mut self, key: TileKey, image: DecodedTile) {
        let is_radar = matches!(key.layer, TileLayer::Radar { .. });
        let is_basemap = matches!(key.layer, TileLayer::MapTiler | TileLayer::Osm);
        let handle = handle_for(&image);
        self.tiles.insert(key, Some(CachedTile { image, handle }));
        if is_radar {
            self.touch_denoise(key);
        }
        if is_basemap {
            self.touch_basemap(key);
        }
    }

    fn touch_denoise(&mut self, key: TileKey) {
        self.denoise_order.retain(|item| *item != key);
        self.denoise_order.push_back(key);
        while self.denoise_order.len() > DENOISE_CAP {
            let Some(oldest) = self.denoise_order.pop_front() else {
                break;
            };
            self.tiles.remove(&oldest);
        }
    }

    fn touch_basemap(&mut self, key: TileKey) {
        self.basemap_order.retain(|item| *item != key);
        self.basemap_order.push_back(key);
        while self.basemap_order.len() > BASEMAP_CAP {
            let Some(oldest) = self.basemap_order.pop_front() else {
                break;
            };
            self.tiles.remove(&oldest);
        }
    }

    /// Store fetched tile bytes, denoising radar tiles once. Denoise failure leaves
    /// the key absent so the next settle retries.
    fn store_fetched(&mut self, key: TileKey, bytes: Vec<u8>, denoise: bool) {
        let raw = if denoise {
            denoise_radar_png(&bytes).unwrap_or(bytes)
        } else {
            bytes
        };
        let Some(tile) = decode_map_tile(&raw) else {
            return;
        };
        self.insert_ok(key, tile);
    }

    /// True when the cache has no successful tile yet (absent or prior miss).
    fn needs_fetch(&self, key: TileKey) -> bool {
        !matches!(self.get(key), Some(Some(_)))
    }

    /// Count of successful radar tiles for an offset at this viewport.
    #[must_use]
    pub fn radar_tile_count(&self, viewport: &MapViewport, offset_minutes: u32) -> usize {
        let layer = TileLayer::Radar { offset_minutes };
        viewport
            .tile_coords()
            .iter()
            .filter(|&&(x, y)| self.lookup_xy(layer, viewport.zoom, x, y).is_some())
            .count()
    }

    /// True when every radar slot for this viewport has an exact cached tile.
    #[must_use]
    pub fn viewport_offset_radar_ready(&self, viewport: &MapViewport, offset_minutes: u32) -> bool {
        let coords = viewport.tile_coords();
        !coords.is_empty() && self.radar_tile_count(viewport, offset_minutes) == coords.len()
    }
}

pub async fn load_weather(client: &HttpClient, zip: &str) -> Result<WeatherBundle, Error> {
    let place = client.lookup_zip(zip).await?;
    load_weather_at_place(client, &place).await
}

pub async fn load_weather_at_place(
    client: &HttpClient,
    place: &Place,
) -> Result<WeatherBundle, Error> {
    let forecast = client.forecast(place.latitude, place.longitude).await?;
    let alerts = client
        .alerts(place.latitude, place.longitude)
        .await
        .unwrap_or_default();
    Ok(WeatherBundle {
        place: place.clone(),
        forecast,
        alerts,
    })
}

pub async fn load_weather_from_config(
    client: &HttpClient,
    zip: &str,
    city: &str,
    state_abbreviation: &str,
    latitude: f64,
    longitude: f64,
) -> Result<WeatherBundle, Error> {
    if is_us_zip(zip) {
        return load_weather(client, zip).await;
    }
    if has_resolved_coordinates(latitude, longitude) {
        let place = Place {
            zip: zip.to_owned(),
            city: city.to_owned(),
            state: String::new(),
            state_abbreviation: state_abbreviation.to_owned(),
            latitude,
            longitude,
        };
        return load_weather_at_place(client, &place).await;
    }
    Err(Error::InvalidZip)
}

#[must_use]
pub fn viewport_for(
    latitude: f64,
    longitude: f64,
    zoom: f64,
    pan_x: f64,
    pan_y: f64,
    view_width: u32,
    view_height: u32,
) -> (MapViewport, f64) {
    viewport_for_margin(
        latitude,
        longitude,
        zoom,
        pan_x,
        pan_y,
        view_width,
        view_height,
        TILE_MARGIN,
    )
}

/// Viewport with the live-gesture tile margin.
#[must_use]
pub fn viewport_for_live(
    latitude: f64,
    longitude: f64,
    zoom: f64,
    pan_x: f64,
    pan_y: f64,
    view_width: u32,
    view_height: u32,
) -> (MapViewport, f64) {
    viewport_for_margin(
        latitude,
        longitude,
        zoom,
        pan_x,
        pan_y,
        view_width,
        view_height,
        LIVE_TILE_MARGIN,
    )
}

#[allow(clippy::too_many_arguments)]
fn viewport_for_margin(
    latitude: f64,
    longitude: f64,
    zoom: f64,
    pan_x: f64,
    pan_y: f64,
    view_width: u32,
    view_height: u32,
    margin: u32,
) -> (MapViewport, f64) {
    let tile = tile_camera(zoom, pan_x, pan_y, view_width, view_height);
    let viewport = map_viewport(MapCamera {
        latitude,
        longitude,
        zoom: tile.zoom,
        pan_x: tile.pan_x,
        pan_y: tile.pan_y,
        view_width: tile.view_width,
        view_height: tile.view_height,
        margin,
    });
    (viewport, tile.scale)
}

/// Place, camera, and frame needed to fill and compose a map.
pub struct MapRequest {
    pub latitude: f64,
    pub longitude: f64,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub view_width: u32,
    pub view_height: u32,
    /// Device pixels per logical pixel, capped at 2 by the caller.
    pub pixel_ratio: f64,
    pub offset_minutes: u32,
}

/// Present-time scale from an integer tile viewport to the logical map size.
#[derive(Clone, Copy, Debug)]
pub struct PresentScale {
    pub frac_scale: f64,
    pub view_width: u32,
    pub view_height: u32,
    pub pixel_ratio: f64,
}

/// Fetch any tiles missing from the cache for the current viewport and frame,
/// then compose the visible raster. Failed fetches stay absent so the next
/// settle can retry; holes paint as transparent / pale background.
pub async fn ensure_map_frame(
    client: &HttpClient,
    cache: &mut TileCache,
    kind: &BasemapKind,
    request: &MapRequest,
    frozen_frames: &[RadarFrame],
) -> Result<LoadedFrame, Error> {
    ensure_map_frames(client, cache, kind, request, &[], frozen_frames).await
}

/// Fetch tiles for `request` plus any extra radar offsets at the same camera,
/// then compose the shown frame. Extra offsets fill the cache for playback
/// after pan/zoom without restarting the whole load pipeline.
///
/// `frozen_frames` pins IEM layer stamps to the playback list built at lookback
/// change time so a late fetch does not roll onto a newer even minute.
pub async fn ensure_map_frames(
    client: &HttpClient,
    cache: &mut TileCache,
    kind: &BasemapKind,
    request: &MapRequest,
    _extra_offsets: &[u32],
    frozen_frames: &[RadarFrame],
) -> Result<LoadedFrame, Error> {
    let (viewport, scale) = viewport_for(
        request.latitude,
        request.longitude,
        request.zoom,
        request.pan_x,
        request.pan_y,
        request.view_width,
        request.view_height,
    );
    let primary = resolve_frame(request.offset_minutes, frozen_frames);
    fill_viewport_tiles(client, cache, kind, &viewport, &primary).await;
    let frame = compose_cached(
        cache,
        kind,
        &viewport,
        PresentScale {
            frac_scale: scale,
            view_width: request.view_width,
            view_height: request.view_height,
            pixel_ratio: request.pixel_ratio,
        },
        request.offset_minutes,
    )?;
    Ok(frame)
}

/// Offsets from a lookback batch that already have radar tiles at this viewport.
#[must_use]
pub fn lookback_ready_offsets(
    cache: &TileCache,
    _kind: &BasemapKind,
    viewport: &MapViewport,
    _present: PresentScale,
    attempted: &[u32],
) -> Vec<u32> {
    let mut newly_ready = Vec::new();
    for offset in attempted {
        if cache.viewport_offset_radar_ready(viewport, *offset) {
            newly_ready.push(*offset);
        }
    }
    newly_ready
}

/// Fill tiles for extra radar offsets at the current camera. Does not composite.
pub async fn backfill_viewport_offsets(
    client: &HttpClient,
    cache: &mut TileCache,
    kind: &BasemapKind,
    request: &MapRequest,
    extra_offsets: &[u32],
    frozen_frames: &[RadarFrame],
) {
    if extra_offsets.is_empty() {
        return;
    }
    let (viewport, _) = viewport_for(
        request.latitude,
        request.longitude,
        request.zoom,
        request.pan_x,
        request.pan_y,
        request.view_width,
        request.view_height,
    );
    for offset in extra_offsets {
        if *offset == request.offset_minutes {
            continue;
        }
        let frame = resolve_frame(*offset, frozen_frames);
        fill_viewport_tiles(client, cache, kind, &viewport, &frame).await;
    }
}

/// Warm tiles for neighbor integer zooms and an optional next radar offset.
///
/// Does not composite. Used after a successful settle so the next pan/zoom
/// already has edge tiles.
pub async fn prefetch_around(
    client: &HttpClient,
    cache: &mut TileCache,
    kind: &BasemapKind,
    request: &MapRequest,
    frozen_frames: &[RadarFrame],
    next_offset: Option<u32>,
) {
    let floor = request.zoom.floor() as u32;
    let warm = |zoom: f64, offset: u32| {
        let (viewport, _) = viewport_for(
            request.latitude,
            request.longitude,
            zoom,
            request.pan_x,
            request.pan_y,
            request.view_width,
            request.view_height,
        );
        (viewport, resolve_frame(offset, frozen_frames))
    };
    if floor > coldfront_core::APPLET_ZOOM_MIN {
        let (viewport, frame) = warm(f64::from(floor - 1), request.offset_minutes);
        fill_viewport_tiles(client, cache, kind, &viewport, &frame).await;
    }
    if floor < coldfront_core::APPLET_ZOOM_MAX {
        let (viewport, frame) = warm(f64::from(floor + 1), request.offset_minutes);
        fill_viewport_tiles(client, cache, kind, &viewport, &frame).await;
    }
    if let Some(offset) = next_offset
        && offset != request.offset_minutes
    {
        let (viewport, frame) = warm(request.zoom, offset);
        fill_viewport_tiles(client, cache, kind, &viewport, &frame).await;
    }
}

fn resolve_frame(offset_minutes: u32, frozen_frames: &[RadarFrame]) -> RadarFrame {
    frozen_frames
        .iter()
        .find(|frame| frame.offset_minutes == offset_minutes)
        .cloned()
        .unwrap_or_else(|| radar_frame_at(offset_minutes))
}

/// Recompose from cache for the current camera.
///
/// Missing tiles paint as holes (pale basemap background / transparent radar),
/// matching the web canvas path that draws only tiles already loaded.
pub fn compose_cached(
    cache: &TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    present: PresentScale,
    offset_minutes: u32,
) -> Result<LoadedFrame, Error> {
    let basemap_layer = match kind {
        BasemapKind::MapTiler { .. } => Some(TileLayer::MapTiler),
        BasemapKind::Osm => Some(TileLayer::Osm),
        BasemapKind::None => None,
    };
    let radar_layer = TileLayer::Radar { offset_minutes };
    let coords = viewport.tile_coords();
    let mut basemap = Vec::with_capacity(coords.len());
    let mut radar = Vec::with_capacity(coords.len());
    let mut radar_tiles = 0usize;
    for &(x, y) in &coords {
        if let Some(layer) = basemap_layer {
            let key = TileKey {
                layer,
                zoom: viewport.zoom,
                x,
                y,
            };
            match cache.get(key) {
                None | Some(None) => basemap.push(None),
                Some(Some(tile)) => basemap.push(Some(Arc::clone(&tile.image))),
            }
        } else {
            basemap.push(None);
        }
        let key = TileKey {
            layer: radar_layer,
            zoom: viewport.zoom,
            x,
            y,
        };
        match cache.get(key) {
            None | Some(None) => radar.push(None),
            Some(Some(tile)) => {
                radar_tiles += 1;
                radar.push(Some(Arc::clone(&tile.image)));
            }
        }
    }
    let raster = compose_viewport(viewport, &basemap, &radar, map_background(kind.is_dark()))?;
    let out = present_raster(&raster, present);
    Ok(LoadedFrame {
        offset_minutes,
        width: out.width,
        height: out.height,
        pixels: out.pixels,
        radar_tiles,
    })
}

/// Basemap (or pale fill) plus pin, and a radar-only layer for Relief sampling.
pub fn compose_relief_layers(
    cache: &TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    present: PresentScale,
    offset_minutes: u32,
) -> Result<(Raster, Raster, usize), Error> {
    let basemap_layer = match kind {
        BasemapKind::MapTiler { .. } => Some(TileLayer::MapTiler),
        BasemapKind::Osm => Some(TileLayer::Osm),
        BasemapKind::None => None,
    };
    let radar_layer = TileLayer::Radar { offset_minutes };
    let coords = viewport.tile_coords();
    let mut basemap = Vec::with_capacity(coords.len());
    let mut radar = Vec::with_capacity(coords.len());
    let mut radar_tiles = 0usize;
    for &(x, y) in &coords {
        if let Some(layer) = basemap_layer {
            let key = TileKey {
                layer,
                zoom: viewport.zoom,
                x,
                y,
            };
            match cache.get(key) {
                None | Some(None) => basemap.push(None),
                Some(Some(tile)) => basemap.push(Some(Arc::clone(&tile.image))),
            }
        } else {
            basemap.push(None);
        }
        let key = TileKey {
            layer: radar_layer,
            zoom: viewport.zoom,
            x,
            y,
        };
        match cache.get(key) {
            None | Some(None) => radar.push(None),
            Some(Some(tile)) => {
                radar_tiles += 1;
                radar.push(Some(Arc::clone(&tile.image)));
            }
        }
    }
    let ground = compose_viewport_ground(viewport, &basemap, map_background(kind.is_dark()))?;
    let radar_layer = compose_viewport_radar_layer(viewport, &radar)?;
    let ground = present_raster(&ground, present);
    let radar_layer = present_raster(&radar_layer, present);
    Ok((ground, radar_layer, radar_tiles))
}

fn present_raster(raster: &Raster, present: PresentScale) -> Raster {
    let ratio = present.pixel_ratio.clamp(1.0, 2.0);
    let out_w = ((f64::from(present.view_width.max(1)) * ratio).round() as u32).max(1);
    let out_h = ((f64::from(present.view_height.max(1)) * ratio).round() as u32).max(1);
    // Integer fractional zoom: nearest. Fractional zoom: smooth the scaled tiles.
    if (present.frac_scale - 1.0).abs() < 0.001
        && (ratio - 1.0).abs() < 0.001
        && raster.width == out_w
        && raster.height == out_h
    {
        return raster.clone();
    }
    scale_raster(raster, out_w, out_h)
}

fn missing_for_viewport(
    cache: &TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    frame: &RadarFrame,
    inflight: Option<&HashSet<TileKey>>,
) -> Vec<(TileKey, String, bool)> {
    let mut missing: Vec<(TileKey, String, bool)> = Vec::new();
    for (x, y) in viewport.tile_coords() {
        match kind {
            BasemapKind::MapTiler { key, dark } => {
                let tile_key = TileKey {
                    layer: TileLayer::MapTiler,
                    zoom: viewport.zoom,
                    x,
                    y,
                };
                if cache.needs_fetch(tile_key)
                    && inflight.is_none_or(|set| !set.contains(&tile_key))
                {
                    missing.push((
                        tile_key,
                        maptiler_tile_url(viewport.zoom, x, y, key, *dark),
                        false,
                    ));
                }
            }
            BasemapKind::Osm => {
                let tile_key = TileKey {
                    layer: TileLayer::Osm,
                    zoom: viewport.zoom,
                    x,
                    y,
                };
                if cache.needs_fetch(tile_key)
                    && inflight.is_none_or(|set| !set.contains(&tile_key))
                {
                    missing.push((tile_key, osm_tile_url(viewport.zoom, x, y), false));
                }
            }
            BasemapKind::None => {}
        }
        let radar_key = TileKey {
            layer: TileLayer::Radar {
                offset_minutes: frame.offset_minutes,
            },
            zoom: viewport.zoom,
            x,
            y,
        };
        if cache.needs_fetch(radar_key) && inflight.is_none_or(|set| !set.contains(&radar_key)) {
            missing.push((
                radar_key,
                iem_tile_url(&frame.layer, viewport.zoom, x, y),
                true,
            ));
        }
    }
    missing
}

async fn fill_viewport_tiles(
    client: &HttpClient,
    cache: &mut TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    frame: &RadarFrame,
) {
    let missing = missing_for_viewport(cache, kind, viewport, frame, None);
    if missing.is_empty() {
        return;
    }
    let downloads = missing.into_iter().map(|(key, url, denoise)| {
        let client = client.clone();
        async move { (key, client.get_bytes(&url).await.ok(), denoise) }
    });
    for (key, bytes, denoise) in futures::future::join_all(downloads).await {
        // Leave failures absent so the next settle can retry.
        let Some(bytes) = bytes else {
            continue;
        };
        cache.store_fetched(key, bytes, denoise);
    }
}

/// Keys and URLs for a live-fetch batch at the gesture camera.
#[must_use]
pub fn live_fetch_jobs(
    cache: &TileCache,
    kind: &BasemapKind,
    request: &MapRequest,
    frozen_frames: &[RadarFrame],
    inflight: &HashSet<TileKey>,
) -> Vec<(TileKey, String, bool)> {
    let (viewport, _) = viewport_for_live(
        request.latitude,
        request.longitude,
        request.zoom,
        request.pan_x,
        request.pan_y,
        request.view_width,
        request.view_height,
    );
    let frame = resolve_frame(request.offset_minutes, frozen_frames);
    let mut missing = missing_for_viewport(cache, kind, &viewport, &frame, Some(inflight));
    // Prefer tiles inside the core view (no margin) by sorting margin tiles later.
    let (core, _) = viewport_for(
        request.latitude,
        request.longitude,
        request.zoom,
        request.pan_x,
        request.pan_y,
        request.view_width,
        request.view_height,
    );
    let core_set: HashSet<(u32, u32)> = core.tile_coords().into_iter().collect();
    missing.sort_by_key(|(key, _, _)| !core_set.contains(&(key.x, key.y)));
    missing.truncate(LIVE_FETCH_BATCH);
    missing
}

/// Fetch a prepared live batch into `cache`.
pub async fn fetch_tile_jobs(
    client: &HttpClient,
    cache: &mut TileCache,
    jobs: Vec<(TileKey, String, bool)>,
) {
    if jobs.is_empty() {
        return;
    }
    let downloads = jobs.into_iter().map(|(key, url, denoise)| {
        let client = client.clone();
        async move { (key, client.get_bytes(&url).await.ok(), denoise) }
    });
    for (key, bytes, denoise) in futures::future::join_all(downloads).await {
        let Some(bytes) = bytes else {
            continue;
        };
        cache.store_fetched(key, bytes, denoise);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn basemap_key(x: u32) -> TileKey {
        TileKey {
            layer: TileLayer::MapTiler,
            zoom: 7,
            x,
            y: 0,
        }
    }

    fn radar_key(offset_minutes: u32, x: u32) -> TileKey {
        TileKey {
            layer: TileLayer::Radar { offset_minutes },
            zoom: 7,
            x,
            y: 0,
        }
    }

    #[test]
    fn basemap_cache_evicts_at_cap() {
        let mut cache = TileCache::default();
        for x in 0..BASEMAP_CAP + 4 {
            cache.insert_ok(
                basemap_key(x as u32),
                Arc::new(image::RgbaImage::from_pixel(
                    256,
                    256,
                    image::Rgba([x as u8; 4]),
                )),
            );
        }
        assert!(cache.lookup(basemap_key(0)).is_none());
        assert!(cache.lookup(basemap_key(3)).is_none());
        assert!(cache.lookup(basemap_key(4)).is_some());
        assert!(
            cache
                .lookup(basemap_key((BASEMAP_CAP + 3) as u32))
                .is_some()
        );
    }

    #[test]
    fn lookback_batch_offsets_ready_when_radar_tiles_cached() {
        let viewport = map_viewport(MapCamera {
            latitude: 41.6,
            longitude: -93.6,
            zoom: 7,
            pan_x: 0.0,
            pan_y: 0.0,
            view_width: MAP_VIEW_WIDTH,
            view_height: MAP_VIEW_HEIGHT,
            margin: TILE_MARGIN,
        });
        let present = PresentScale {
            frac_scale: 1.0,
            view_width: MAP_VIEW_WIDTH,
            view_height: MAP_VIEW_HEIGHT,
            pixel_ratio: 1.0,
        };
        let mut cache = TileCache::default();
        let tile = Arc::new(image::RgbaImage::from_pixel(
            256,
            256,
            image::Rgba([40, 120, 200, 255]),
        ));
        for &(x, y) in &viewport.tile_coords() {
            for offset in [120_u32, 110] {
                cache.insert_ok(
                    TileKey {
                        layer: TileLayer::Radar {
                            offset_minutes: offset,
                        },
                        zoom: viewport.zoom,
                        x,
                        y,
                    },
                    Arc::clone(&tile),
                );
            }
        }
        let attempted = vec![120, 110];
        let ready =
            lookback_ready_offsets(&cache, &BasemapKind::None, &viewport, present, &attempted);
        assert_eq!(ready, attempted);
        let missing =
            lookback_ready_offsets(&cache, &BasemapKind::None, &viewport, present, &[100]);
        assert!(missing.is_empty());
    }

    #[test]
    fn lookback_batch_waits_for_full_viewport_radar() {
        let viewport = map_viewport(MapCamera {
            latitude: 41.6,
            longitude: -93.6,
            zoom: 7,
            pan_x: 0.0,
            pan_y: 0.0,
            view_width: MAP_VIEW_WIDTH,
            view_height: MAP_VIEW_HEIGHT,
            margin: TILE_MARGIN,
        });
        let present = PresentScale {
            frac_scale: 1.0,
            view_width: MAP_VIEW_WIDTH,
            view_height: MAP_VIEW_HEIGHT,
            pixel_ratio: 1.0,
        };
        let mut cache = TileCache::default();
        let tile = Arc::new(image::RgbaImage::from_pixel(
            256,
            256,
            image::Rgba([40, 120, 200, 255]),
        ));
        let coords = viewport.tile_coords();
        assert!(coords.len() > 1);
        let &(x, y) = &coords[0];
        cache.insert_ok(
            TileKey {
                layer: TileLayer::Radar { offset_minutes: 50 },
                zoom: viewport.zoom,
                x,
                y,
            },
            Arc::clone(&tile),
        );
        let ready = lookback_ready_offsets(&cache, &BasemapKind::None, &viewport, present, &[50]);
        assert!(ready.is_empty());
        for &(tx, ty) in &coords {
            cache.insert_ok(
                TileKey {
                    layer: TileLayer::Radar { offset_minutes: 50 },
                    zoom: viewport.zoom,
                    x: tx,
                    y: ty,
                },
                Arc::clone(&tile),
            );
        }
        let ready = lookback_ready_offsets(&cache, &BasemapKind::None, &viewport, present, &[50]);
        assert_eq!(ready, vec![50]);
    }

    #[test]
    fn denoise_failure_does_not_cache_radar_tile() {
        let mut cache = TileCache::default();
        let key = radar_key(0, 1);
        cache.store_fetched(key, b"not-a-png".to_vec(), true);
        assert!(cache.lookup(key).is_none());
    }

    #[test]
    fn radar_and_basemap_lru_are_independent() {
        let mut cache = TileCache::default();
        cache.insert_ok(
            basemap_key(0),
            Arc::new(image::RgbaImage::from_pixel(256, 256, image::Rgba([1; 4]))),
        );
        cache.insert_ok(
            radar_key(0, 0),
            Arc::new(image::RgbaImage::from_pixel(256, 256, image::Rgba([2; 4]))),
        );
        assert_eq!(cache.tiles.len(), 2);
    }

    #[test]
    fn clear_radar_keeps_basemap_tiles() {
        let mut cache = TileCache::default();
        cache.insert_ok(
            basemap_key(0),
            Arc::new(image::RgbaImage::from_pixel(256, 256, image::Rgba([1; 4]))),
        );
        cache.insert_ok(
            radar_key(0, 0),
            Arc::new(image::RgbaImage::from_pixel(256, 256, image::Rgba([2; 4]))),
        );
        cache.clear_radar();
        assert!(cache.lookup(basemap_key(0)).is_some());
        assert!(cache.lookup(radar_key(0, 0)).is_none());
    }
}
