// SPDX-License-Identifier: GPL-3.0-only

//! Fetch basemap and MRMS radar tiles and composite them into one image.
//!
//! Tiles are cached by source, zoom, and coordinates so pan/zoom can recompose
//! without refetching. Radar frames load only when the Radar tab needs them.
//! Each IEM radar tile is denoised once at 256×256 and stored in the cache.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::sync::{Arc, Mutex};

use coldfront_core::{
    Alert, Error, Forecast, HttpClient, MapCamera, MapViewport, Place, RadarFrame, Raster,
    compose_viewport_decoded, compose_viewport_ground_decoded,
    compose_viewport_radar_layer_decoded, decode_tile_bytes, denoise_radar_png,
    has_resolved_coordinates, iem_tile_url, is_us_zip, map_viewport, maptiler_tile_url,
    osm_tile_url, radar_frame_at, scale_raster, tile_camera,
};
use image::RgbaImage;

/// Compact Radar tab image. Near full popup content width so the on-map timeline
/// (lookback · slider · Now · Play · speed) fits beside the zoom plate.
pub const MAP_VIEW_WIDTH: u32 = 416;
pub const MAP_VIEW_HEIGHT: u32 = 220;
const TILE_MARGIN: u32 = 1;
const DENOISE_CAP: usize = 512;
const BASEMAP_CAP: usize = 256;

#[derive(Clone)]
pub enum BasemapKind {
    MapTiler(String),
    /// Opt-in only. The OSMF public tile servers are not a default app backend.
    Osm,
    None,
}

impl fmt::Debug for BasemapKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MapTiler(_) => write!(formatter, "MapTiler"),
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
enum TileLayer {
    MapTiler,
    Osm,
    Radar { offset_minutes: u32 },
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
struct TileKey {
    layer: TileLayer,
    zoom: u32,
    x: u32,
    y: u32,
}

#[derive(Debug, Default)]
struct TileCacheInner {
    tiles: HashMap<TileKey, Option<Vec<u8>>>,
    decoded: HashMap<TileKey, Arc<RgbaImage>>,
    denoise_order: VecDeque<TileKey>,
    basemap_order: VecDeque<TileKey>,
}

/// Shared tile cache; cheap to clone on the UI thread.
#[derive(Clone, Debug, Default)]
pub struct TileCache {
    inner: Arc<Mutex<TileCacheInner>>,
}

impl TileCache {
    fn with_mut<R>(&self, f: impl FnOnce(&mut TileCacheInner) -> R) -> R {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        f(&mut guard)
    }

    pub fn clear(&self) {
        self.with_mut(|inner| {
            inner.tiles.clear();
            inner.decoded.clear();
            inner.denoise_order.clear();
            inner.basemap_order.clear();
        });
    }

    /// Keep successful tiles from `other` without dropping entries already cached.
    ///
    /// Stale fetch tasks still contribute edge tiles when their generation no
    /// longer matches, so pan does not lose work that already finished.
    pub fn absorb(&self, other: &TileCache) {
        let other = other
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.with_mut(|self_inner| {
            for (key, value) in &other.tiles {
                if let Some(bytes) = value {
                    let is_radar = matches!(key.layer, TileLayer::Radar { .. });
                    let is_basemap = matches!(key.layer, TileLayer::MapTiler | TileLayer::Osm);
                    let already = matches!(self_inner.tiles.get(key), Some(Some(_)));
                    self_inner.tiles.insert(*key, Some(bytes.clone()));
                    if let Some(image) = other.decoded.get(key) {
                        self_inner.decoded.insert(*key, Arc::clone(image));
                    } else if let Some(image) = decode_tile_bytes(bytes) {
                        self_inner.decoded.insert(*key, Arc::new(image));
                    }
                    if is_radar && !already {
                        touch_denoise(self_inner, *key);
                    }
                    if is_basemap && !already {
                        touch_basemap(self_inner, *key);
                    }
                }
            }
        });
    }

    fn get(&self, key: TileKey) -> Option<Option<Vec<u8>>> {
        self.with_mut(|inner| inner.tiles.get(&key).cloned())
    }

    fn decoded(&self, key: TileKey) -> Option<Arc<RgbaImage>> {
        self.with_mut(|inner| {
            if let Some(hit) = inner.decoded.get(&key) {
                return Some(Arc::clone(hit));
            }
            let bytes = inner.tiles.get(&key).and_then(|v| v.as_ref())?;
            let image = Arc::new(decode_tile_bytes(bytes)?);
            inner.decoded.insert(key, Arc::clone(&image));
            Some(image)
        })
    }

    fn insert_ok(&self, key: TileKey, bytes: Vec<u8>) {
        self.with_mut(|inner| {
            let is_radar = matches!(key.layer, TileLayer::Radar { .. });
            let is_basemap = matches!(key.layer, TileLayer::MapTiler | TileLayer::Osm);
            inner.tiles.insert(key, Some(bytes.clone()));
            if let Some(image) = decode_tile_bytes(&bytes) {
                inner.decoded.insert(key, Arc::new(image));
            }
            if is_radar {
                touch_denoise(inner, key);
            }
            if is_basemap {
                touch_basemap(inner, key);
            }
        });
    }

    /// Store fetched tile bytes, denoising radar tiles once. Denoise failure leaves
    /// the key absent so the next settle retries.
    fn store_fetched(&self, key: TileKey, bytes: Vec<u8>, denoise: bool) {
        if denoise {
            let Some(stored) = denoise_radar_png(&bytes) else {
                return;
            };
            self.insert_ok(key, stored);
            return;
        }
        self.insert_ok(key, bytes);
    }

    /// True when the cache has no successful tile yet (absent or prior miss).
    fn needs_fetch(&self, key: TileKey) -> bool {
        !matches!(self.get(key), Some(Some(_)))
    }

    #[cfg(test)]
    fn tile_count(&self) -> usize {
        self.with_mut(|inner| inner.tiles.len())
    }
}

fn touch_denoise(inner: &mut TileCacheInner, key: TileKey) {
    inner.denoise_order.retain(|item| *item != key);
    inner.denoise_order.push_back(key);
    while inner.denoise_order.len() > DENOISE_CAP {
        let Some(oldest) = inner.denoise_order.pop_front() else {
            break;
        };
        inner.tiles.remove(&oldest);
        inner.decoded.remove(&oldest);
    }
}

fn touch_basemap(inner: &mut TileCacheInner, key: TileKey) {
    inner.basemap_order.retain(|item| *item != key);
    inner.basemap_order.push_back(key);
    while inner.basemap_order.len() > BASEMAP_CAP {
        let Some(oldest) = inner.basemap_order.pop_front() else {
            break;
        };
        inner.tiles.remove(&oldest);
        inner.decoded.remove(&oldest);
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
    let tile = tile_camera(zoom, pan_x, pan_y, view_width, view_height);
    let viewport = map_viewport(MapCamera {
        latitude,
        longitude,
        zoom: tile.zoom,
        pan_x: tile.pan_x,
        pan_y: tile.pan_y,
        view_width: tile.view_width,
        view_height: tile.view_height,
        margin: TILE_MARGIN,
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
    cache: &TileCache,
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
    cache: &TileCache,
    kind: &BasemapKind,
    request: &MapRequest,
    extra_offsets: &[u32],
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
    let composed = compose_cached(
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
    for offset in extra_offsets {
        if *offset == request.offset_minutes {
            continue;
        }
        let frame = resolve_frame(*offset, frozen_frames);
        fill_viewport_tiles(client, cache, kind, &viewport, &frame).await;
    }
    Ok(composed)
}

/// Warm tiles for neighbor integer zooms and an optional next radar offset.
///
/// Does not composite. Used after a successful settle so the next pan/zoom
/// already has edge tiles.
pub async fn prefetch_around(
    client: &HttpClient,
    cache: &TileCache,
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
        BasemapKind::MapTiler(_) => Some(TileLayer::MapTiler),
        BasemapKind::Osm => Some(TileLayer::Osm),
        BasemapKind::None => None,
    };
    let radar_layer = TileLayer::Radar { offset_minutes };
    let coords = viewport.tile_coords();
    let mut basemap: Vec<Option<Arc<RgbaImage>>> = Vec::with_capacity(coords.len());
    let mut radar: Vec<Option<Arc<RgbaImage>>> = Vec::with_capacity(coords.len());
    let mut radar_tiles = 0usize;
    let mut basemap_refs: Vec<Option<&RgbaImage>> = Vec::with_capacity(coords.len());
    let mut radar_refs: Vec<Option<&RgbaImage>> = Vec::with_capacity(coords.len());
    for &(x, y) in &coords {
        if let Some(layer) = basemap_layer {
            let key = TileKey {
                layer,
                zoom: viewport.zoom,
                x,
                y,
            };
            match cache.decoded(key) {
                Some(image) => basemap.push(Some(image)),
                None => basemap.push(None),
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
        match cache.decoded(key) {
            Some(image) => {
                radar_tiles += 1;
                radar.push(Some(image));
            }
            None => radar.push(None),
        }
    }
    for item in &basemap {
        basemap_refs.push(item.as_deref());
    }
    for item in &radar {
        radar_refs.push(item.as_deref());
    }
    let raster = compose_viewport_decoded(viewport, &basemap_refs, &radar_refs)?;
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
        BasemapKind::MapTiler(_) => Some(TileLayer::MapTiler),
        BasemapKind::Osm => Some(TileLayer::Osm),
        BasemapKind::None => None,
    };
    let radar_layer = TileLayer::Radar { offset_minutes };
    let coords = viewport.tile_coords();
    let mut basemap: Vec<Option<Arc<RgbaImage>>> = Vec::with_capacity(coords.len());
    let mut radar: Vec<Option<Arc<RgbaImage>>> = Vec::with_capacity(coords.len());
    let mut radar_tiles = 0usize;
    let mut basemap_refs: Vec<Option<&RgbaImage>> = Vec::with_capacity(coords.len());
    let mut radar_refs: Vec<Option<&RgbaImage>> = Vec::with_capacity(coords.len());
    for &(x, y) in &coords {
        if let Some(layer) = basemap_layer {
            let key = TileKey {
                layer,
                zoom: viewport.zoom,
                x,
                y,
            };
            match cache.decoded(key) {
                Some(image) => basemap.push(Some(image)),
                None => basemap.push(None),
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
        match cache.decoded(key) {
            Some(image) => {
                radar_tiles += 1;
                radar.push(Some(image));
            }
            None => radar.push(None),
        }
    }
    for item in &basemap {
        basemap_refs.push(item.as_deref());
    }
    for item in &radar {
        radar_refs.push(item.as_deref());
    }
    let ground = compose_viewport_ground_decoded(viewport, &basemap_refs)?;
    let radar_layer = compose_viewport_radar_layer_decoded(viewport, &radar_refs)?;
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

async fn fill_viewport_tiles(
    client: &HttpClient,
    cache: &TileCache,
    kind: &BasemapKind,
    viewport: &MapViewport,
    frame: &RadarFrame,
) {
    let mut missing: Vec<(TileKey, String, bool)> = Vec::new();
    for (x, y) in viewport.tile_coords() {
        match kind {
            BasemapKind::MapTiler(key) => {
                let tile_key = TileKey {
                    layer: TileLayer::MapTiler,
                    zoom: viewport.zoom,
                    x,
                    y,
                };
                if cache.needs_fetch(tile_key) {
                    missing.push((tile_key, maptiler_tile_url(viewport.zoom, x, y, key), false));
                }
            }
            BasemapKind::Osm => {
                let tile_key = TileKey {
                    layer: TileLayer::Osm,
                    zoom: viewport.zoom,
                    x,
                    y,
                };
                if cache.needs_fetch(tile_key) {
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
        if cache.needs_fetch(radar_key) {
            missing.push((
                radar_key,
                iem_tile_url(&frame.layer, viewport.zoom, x, y),
                true,
            ));
        }
    }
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

    fn radar_key(x: u32) -> TileKey {
        TileKey {
            layer: TileLayer::Radar { offset_minutes: 0 },
            zoom: 7,
            x,
            y: 0,
        }
    }

    #[test]
    fn basemap_cache_evicts_at_cap() {
        let cache = TileCache::default();
        for x in 0..BASEMAP_CAP + 4 {
            cache.insert_ok(basemap_key(x as u32), vec![x as u8]);
        }
        assert!(cache.get(basemap_key(0)).is_none());
        assert!(cache.get(basemap_key(3)).is_none());
        assert!(cache.get(basemap_key(4)).is_some());
        assert!(cache.get(basemap_key((BASEMAP_CAP + 3) as u32)).is_some());
    }

    #[test]
    fn denoise_failure_does_not_cache_radar_tile() {
        let cache = TileCache::default();
        let key = radar_key(1);
        cache.store_fetched(key, b"not-a-png".to_vec(), true);
        assert!(!matches!(cache.get(key), Some(Some(_))));
    }

    #[test]
    fn radar_and_basemap_lru_are_independent() {
        let cache = TileCache::default();
        cache.insert_ok(basemap_key(0), vec![1]);
        cache.insert_ok(radar_key(0), vec![2]);
        assert_eq!(cache.tile_count(), 2);
    }
}
