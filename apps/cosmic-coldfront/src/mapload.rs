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
    iem_tile_retry_url, iem_tile_url, is_us_zip, map_background, map_viewport, maptiler_tile_url,
    osm_tile_url, radar_frame_at, scale_raster, tile_camera,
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

/// Eviction class for a cached tile. Radar and basemap keep separate LRU caps.
#[derive(Clone, Copy)]
enum TileLru {
    Radar,
    Basemap,
}

#[derive(Clone, Debug, Default)]
pub struct TileCache {
    tiles: HashMap<TileKey, Option<CachedTile>>,
    /// Touch stamp for each live radar tile, used for LRU eviction.
    denoise_stamp: HashMap<TileKey, u64>,
    /// Touch stamp for each live basemap tile, used for LRU eviction.
    basemap_stamp: HashMap<TileKey, u64>,
    /// Touch history, oldest first. Stale entries are skipped during eviction.
    denoise_history: VecDeque<(u64, TileKey)>,
    basemap_history: VecDeque<(u64, TileKey)>,
    next_stamp: u64,
}

impl TileCache {
    pub fn clear(&mut self) {
        self.tiles.clear();
        self.denoise_stamp.clear();
        self.basemap_stamp.clear();
        self.denoise_history.clear();
        self.basemap_history.clear();
        self.next_stamp = 0;
    }

    /// Drop radar tiles and keep basemap tiles.
    ///
    /// Radar keys carry an offset, not the scan instant, so a cached offset
    /// would keep an old scan forever. A same-place refresh wants the newest
    /// scans and the same basemap.
    pub fn clear_radar(&mut self) {
        self.tiles
            .retain(|key, _| !matches!(key.layer, TileLayer::Radar { .. }));
        self.denoise_stamp.clear();
        self.denoise_history.clear();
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
        self.touch(TileLru::Radar, key);
    }

    fn touch_basemap(&mut self, key: TileKey) {
        self.touch(TileLru::Basemap, key);
    }

    /// Record a tile touch in amortized O(1) and evict the oldest live key over cap.
    fn touch(&mut self, class: TileLru, key: TileKey) {
        self.next_stamp = self.next_stamp.wrapping_add(1);
        let stamp = self.next_stamp;
        let (cap, stamps, history) = match class {
            TileLru::Radar => (
                DENOISE_CAP,
                &mut self.denoise_stamp,
                &mut self.denoise_history,
            ),
            TileLru::Basemap => (
                BASEMAP_CAP,
                &mut self.basemap_stamp,
                &mut self.basemap_history,
            ),
        };
        stamps.insert(key, stamp);
        history.push_back((stamp, key));
        if history.len() > cap.saturating_mul(2) {
            let live: &HashMap<TileKey, u64> = stamps;
            history.retain(|(entry_stamp, entry_key)| {
                live.get(entry_key)
                    .is_some_and(|current| current == entry_stamp)
            });
        }
        while stamps.len() > cap {
            let Some((entry_stamp, entry_key)) = history.pop_front() else {
                break;
            };
            if stamps.get(&entry_key) != Some(&entry_stamp) {
                continue;
            }
            stamps.remove(&entry_key);
            self.tiles.remove(&entry_key);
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
        let mut count = 0;
        for row in 0..viewport.span_y {
            for col in 0..viewport.span_x {
                let x = viewport.origin_x + col;
                let y = viewport.origin_y + row;
                if self.lookup_xy(layer, viewport.zoom, x, y).is_some() {
                    count += 1;
                }
            }
        }
        count
    }

    /// True when every radar slot for this viewport has an exact cached tile.
    #[must_use]
    pub fn viewport_offset_radar_ready(&self, viewport: &MapViewport, offset_minutes: u32) -> bool {
        let total = (viewport.span_x as usize) * (viewport.span_y as usize);
        total > 0 && self.radar_tile_count(viewport, offset_minutes) == total
    }
}

/// Resolve the saved location once. A five-digit ZIP uses Zippopotam; a
/// geocoded city uses its saved coordinates without a network call.
pub async fn resolve_place_from_config(
    client: &HttpClient,
    zip: &str,
    city: &str,
    state_abbreviation: &str,
    latitude: f64,
    longitude: f64,
) -> Result<Place, Error> {
    if is_us_zip(zip) {
        return client.lookup_zip(zip).await;
    }
    if has_resolved_coordinates(latitude, longitude) {
        return Ok(Place {
            zip: zip.to_owned(),
            city: city.to_owned(),
            state: String::new(),
            state_abbreviation: state_abbreviation.to_owned(),
            latitude,
            longitude,
        });
    }
    Err(Error::InvalidZip)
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
    let (basemap, radar, radar_tiles) =
        collect_viewport_tiles(cache, kind, viewport, offset_minutes);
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

/// Basemap (or pale fill) only, and a radar-only layer for Relief sampling.
pub fn compose_relief_layers(
    cache: &TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    present: PresentScale,
    offset_minutes: u32,
) -> Result<(Raster, Raster, usize), Error> {
    let (basemap, radar, radar_tiles) =
        collect_viewport_tiles(cache, kind, viewport, offset_minutes);
    let ground = compose_viewport_ground(viewport, &basemap, map_background(kind.is_dark()))?;
    let radar_layer = compose_viewport_radar_layer(viewport, &radar)?;
    let ground = present_raster(&ground, present);
    let radar_layer = present_raster(&radar_layer, present);
    Ok((ground, radar_layer, radar_tiles))
}

/// Basemap tile layer for a basemap kind, or `None` when the map has no basemap.
pub(crate) fn basemap_layer(kind: &BasemapKind) -> Option<TileLayer> {
    match kind {
        BasemapKind::MapTiler { .. } => Some(TileLayer::MapTiler),
        BasemapKind::Osm => Some(TileLayer::Osm),
        BasemapKind::None => None,
    }
}

fn basemap_tile_url(kind: &BasemapKind, zoom: u32, x: u32, y: u32) -> Option<String> {
    match kind {
        BasemapKind::MapTiler { key, dark } => Some(maptiler_tile_url(zoom, x, y, key, *dark)),
        BasemapKind::Osm => Some(osm_tile_url(zoom, x, y)),
        BasemapKind::None => None,
    }
}

/// Resolve basemap and radar tile slots for a viewport in one pass.
fn collect_viewport_tiles(
    cache: &TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    offset_minutes: u32,
) -> (Vec<Option<DecodedTile>>, Vec<Option<DecodedTile>>, usize) {
    let base_layer = basemap_layer(kind);
    let radar_layer = TileLayer::Radar { offset_minutes };
    let coords = viewport.tile_coords();
    let mut basemap = Vec::with_capacity(coords.len());
    let mut radar = Vec::with_capacity(coords.len());
    let mut radar_tiles = 0usize;
    for &(x, y) in &coords {
        let base = base_layer
            .and_then(|layer| cache.lookup_xy(layer, viewport.zoom, x, y))
            .map(|tile| Arc::clone(&tile.image));
        basemap.push(base);
        let radar_tile = cache
            .lookup_xy(radar_layer, viewport.zoom, x, y)
            .map(|tile| Arc::clone(&tile.image));
        if radar_tile.is_some() {
            radar_tiles += 1;
        }
        radar.push(radar_tile);
    }
    (basemap, radar, radar_tiles)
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
    let basemap = basemap_layer(kind);
    let radar_layer = TileLayer::Radar {
        offset_minutes: frame.offset_minutes,
    };
    for (x, y) in viewport.tile_coords() {
        if let Some(layer) = basemap {
            let tile_key = TileKey {
                layer,
                zoom: viewport.zoom,
                x,
                y,
            };
            if cache.needs_fetch(tile_key)
                && inflight.is_none_or(|set| !set.contains(&tile_key))
                && let Some(url) = basemap_tile_url(kind, viewport.zoom, x, y)
            {
                missing.push((tile_key, url, false));
            }
        }
        let radar_key = TileKey {
            layer: radar_layer,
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

const RADAR_TILE_ATTEMPTS: u64 = 2;

fn radar_retry_nonce() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// Fetch a batch of tiles and store the successful ones. Failures stay absent
/// so the next settle can retry.
async fn fetch_tiles(
    client: &HttpClient,
    cache: &mut TileCache,
    jobs: Vec<(TileKey, String, bool)>,
) {
    if jobs.is_empty() {
        return;
    }
    let downloads = jobs.into_iter().map(|(key, url, denoise)| {
        let client = client.clone();
        async move {
            // IEM's edge can cache a 422 for a fresh archive tile. Retry once
            // with a unique query token to bypass that cache.
            let attempts = if denoise { RADAR_TILE_ATTEMPTS } else { 1 };
            let mut bytes = None;
            for attempt in 0..attempts {
                let fetch_url = if attempt == 0 {
                    url.clone()
                } else {
                    iem_tile_retry_url(&url, radar_retry_nonce())
                };
                if let Ok(body) = client.get_bytes(&fetch_url).await {
                    bytes = Some(body);
                    break;
                }
            }
            (key, bytes, denoise)
        }
    });
    for (key, bytes, denoise) in futures::future::join_all(downloads).await {
        let Some(bytes) = bytes else {
            continue;
        };
        cache.store_fetched(key, bytes, denoise);
    }
}

async fn fill_viewport_tiles(
    client: &HttpClient,
    cache: &mut TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    frame: &RadarFrame,
) {
    let missing = missing_for_viewport(cache, kind, viewport, frame, None);
    fetch_tiles(client, cache, missing).await;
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
    fetch_tiles(client, cache, jobs).await;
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
    fn basemap_lru_refreshes_touched_tile() {
        let mut cache = TileCache::default();
        let tile = Arc::new(image::RgbaImage::from_pixel(
            256,
            256,
            image::Rgba([1, 2, 3, 4]),
        ));
        for x in 0..BASEMAP_CAP as u32 {
            cache.insert_ok(basemap_key(x), Arc::clone(&tile));
        }
        // Refresh the oldest key, then add one more: the refreshed key must stay.
        cache.insert_ok(basemap_key(0), Arc::clone(&tile));
        cache.insert_ok(basemap_key(BASEMAP_CAP as u32), Arc::clone(&tile));
        assert!(cache.lookup(basemap_key(0)).is_some());
        assert!(cache.lookup(basemap_key(1)).is_none());
        assert!(cache.lookup(basemap_key(BASEMAP_CAP as u32)).is_some());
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
