// SPDX-License-Identifier: GPL-3.0-only

//! Plan per-tile draws for the Flat radar canvas at the live camera.

use coldfront_core::{GestureCamera, Place, TILE_SIZE, pin_mercator, tile_camera, tile_fallbacks};
use cosmic::iced::widget::image::Handle;
use cosmic::iced::{Point, Rectangle, Size};

use crate::mapload::{BasemapKind, TileCache, TileLayer, basemap_layer};

/// One image draw for the tile stage.
#[derive(Clone, Debug)]
pub struct DrawTile {
    pub handle: Handle,
    /// Destination rect in stage CSS pixels.
    pub dest: Rectangle,
    /// When set, clip drawing to this rect (ancestor fallbacks).
    pub clip: Option<Rectangle>,
    /// Use linear filtering when the image is scaled.
    pub smooth: bool,
}

/// Basemap draws, then radar draws, then the ZIP pin in stage CSS pixels.
#[derive(Clone, Debug)]
pub struct StagePlan {
    pub basemap: Vec<DrawTile>,
    pub radar: Vec<DrawTile>,
    pub pin: Point,
    pub radar_tiles: usize,
}

/// Plan Flat draws from the tile cache at the live camera.
///
/// When `radar_fallbacks` is false, radar slots use exact tiles only so a pending
/// offset cannot paint parent/child zoom fill as the picture.
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn plan_tiles(
    cache: &TileCache,
    kind: &BasemapKind,
    place: &Place,
    camera: GestureCamera,
    view_width: u32,
    view_height: u32,
    offset_minutes: u32,
    radar_fallbacks: bool,
) -> StagePlan {
    let tile = tile_camera(
        camera.zoom,
        camera.pan_x,
        camera.pan_y,
        view_width,
        view_height,
    );
    let width = f64::from(view_width);
    let height = f64::from(view_height);
    let tiles = 1u32 << tile.zoom;
    let screen_tile = f64::from(TILE_SIZE) * tile.scale;

    // One mercator lookup and one linear transform for the whole plan. The pin
    // sits at the view center plus pan; tiles are spaced by `screen_tile`.
    let (pmx, pmy) = pin_mercator(place.latitude, place.longitude);
    let world_tile = f64::from(TILE_SIZE) * 2f64.powf(camera.zoom);
    let tile_scale = 2f64.powf(f64::from(tile.zoom));
    let tile_per_screen = tile_scale / world_tile;
    let start_x = pmx * tile_scale - (width / 2.0 + camera.pan_x) * tile_per_screen;
    let start_y = pmy * tile_scale - (height / 2.0 + camera.pan_y) * tile_per_screen;
    let right = (start_x + width * tile_per_screen).floor() as i32;
    let bottom = (start_y + height * tile_per_screen).floor() as i32;
    let left = start_x.floor() as i32;
    let top = start_y.floor() as i32;
    let origin_x = width / 2.0 + camera.pan_x - pmx * world_tile;
    let origin_y = height / 2.0 + camera.pan_y - pmy * world_tile;
    let dest_tile = world_tile / tile_scale;

    let visible = ((right - left + 1).max(1) as usize) * ((bottom - top + 1).max(1) as usize);
    let mut basemap = Vec::with_capacity(visible);
    let mut radar = Vec::with_capacity(visible);
    let mut radar_tiles = 0usize;

    let base_layer = basemap_layer(kind);
    let radar_layer = TileLayer::Radar { offset_minutes };

    for ty in top..=bottom {
        for tx in left..=right {
            if tx < 0 || ty < 0 || tx as u32 >= tiles || ty as u32 >= tiles {
                continue;
            }
            let x = tx as u32;
            let y = ty as u32;
            let dest = Rectangle::new(
                Point::new(
                    (origin_x + f64::from(x) * dest_tile) as f32,
                    (origin_y + f64::from(y) * dest_tile) as f32,
                ),
                Size::new(screen_tile as f32, screen_tile as f32),
            );
            if let Some(layer) = base_layer {
                let (draws, _) =
                    resolve_draws(cache, layer, tile.zoom, x, y, dest, screen_tile, true);
                basemap.extend(draws);
            }
            let (draws, exact_radar) = resolve_draws(
                cache,
                radar_layer,
                tile.zoom,
                x,
                y,
                dest,
                screen_tile,
                radar_fallbacks,
            );
            if exact_radar {
                radar_tiles += 1;
            }
            radar.extend(draws);
        }
    }

    let pin_x = width / 2.0 + camera.pan_x;
    let pin_y = height / 2.0 + camera.pan_y;

    StagePlan {
        basemap,
        radar,
        pin: Point::new(pin_x as f32, pin_y as f32),
        radar_tiles,
    }
}

#[allow(clippy::too_many_arguments)]
fn resolve_draws(
    cache: &TileCache,
    layer: TileLayer,
    zoom: u32,
    x: u32,
    y: u32,
    dest: Rectangle,
    screen_tile: f64,
    allow_fallbacks: bool,
) -> (Vec<DrawTile>, bool) {
    if let Some(tile) = cache.lookup_xy(layer, zoom, x, y) {
        return (
            vec![DrawTile {
                handle: tile.handle.clone(),
                dest,
                clip: None,
                smooth: (screen_tile - f64::from(TILE_SIZE)).abs() > 0.5,
            }],
            true,
        );
    }
    if !allow_fallbacks {
        return (Vec::new(), false);
    }
    let fallbacks = tile_fallbacks(zoom, x, y);
    for fb in &fallbacks {
        if fb.zoom >= zoom {
            continue;
        }
        let Some(tile) = cache.lookup_xy(layer, fb.zoom, fb.x, fb.y) else {
            continue;
        };
        let parent_screen = screen_tile * (f64::from(TILE_SIZE) / f64::from(fb.src_w.max(1)));
        let parent_dx =
            f64::from(dest.x) - f64::from(fb.src_x) / f64::from(TILE_SIZE) * parent_screen;
        let parent_dy =
            f64::from(dest.y) - f64::from(fb.src_y) / f64::from(TILE_SIZE) * parent_screen;
        return (
            vec![DrawTile {
                handle: tile.handle.clone(),
                dest: Rectangle::new(
                    Point::new(parent_dx as f32, parent_dy as f32),
                    Size::new(parent_screen as f32, parent_screen as f32),
                ),
                clip: Some(dest),
                smooth: true,
            }],
            false,
        );
    }
    let mut children = Vec::new();
    for fb in &fallbacks {
        if fb.zoom <= zoom {
            continue;
        }
        let Some(tile) = cache.lookup_xy(layer, fb.zoom, fb.x, fb.y) else {
            continue;
        };
        let scale = screen_tile / f64::from(TILE_SIZE);
        let child = Rectangle::new(
            Point::new(
                dest.x + fb.dest_x as f32 * scale as f32,
                dest.y + fb.dest_y as f32 * scale as f32,
            ),
            Size::new(
                fb.dest_w as f32 * scale as f32,
                fb.dest_h as f32 * scale as f32,
            ),
        );
        children.push(DrawTile {
            handle: tile.handle.clone(),
            dest: child,
            clip: None,
            smooth: true,
        });
    }
    (children, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mapload::TileKey;
    use coldfront_core::Place;
    use std::sync::Arc;

    fn place() -> Place {
        Place {
            zip: "50309".into(),
            city: "Des Moines".into(),
            state: "Iowa".into(),
            state_abbreviation: "IA".into(),
            latitude: 41.6,
            longitude: -93.6,
        }
    }

    #[test]
    fn plan_tiles_empty_cache_has_no_draws() {
        let cache = TileCache::default();
        let plan = plan_tiles(
            &cache,
            &BasemapKind::None,
            &place(),
            GestureCamera {
                zoom: 7.0,
                pan_x: 0.0,
                pan_y: 0.0,
            },
            416,
            220,
            0,
            true,
        );
        assert!(plan.basemap.is_empty());
        assert!(plan.radar.is_empty());
        assert_eq!(plan.radar_tiles, 0);
    }

    #[test]
    fn plan_tiles_places_exact_radar_at_integer_zoom() {
        let mut cache = TileCache::default();
        let image = Arc::new(image::RgbaImage::from_pixel(
            256,
            256,
            image::Rgba([10, 20, 30, 255]),
        ));
        // Seed a wide window of tiles around Des Moines at z7.
        for x in 28..36 {
            for y in 44..52 {
                cache.insert_ok(
                    TileKey {
                        layer: TileLayer::Radar { offset_minutes: 0 },
                        zoom: 7,
                        x,
                        y,
                    },
                    Arc::clone(&image),
                );
            }
        }
        let plan = plan_tiles(
            &cache,
            &BasemapKind::None,
            &place(),
            GestureCamera {
                zoom: 7.0,
                pan_x: 0.0,
                pan_y: 0.0,
            },
            416,
            220,
            0,
            true,
        );
        assert!(!plan.radar.is_empty());
        assert!(plan.radar_tiles > 0);
        assert!(plan.radar.iter().all(|tile| tile.clip.is_none()));
        for tile in &plan.radar {
            assert!((tile.dest.width - 256.0).abs() < 0.5);
            assert!((tile.dest.height - 256.0).abs() < 0.5);
        }
    }

    #[test]
    fn plan_tiles_dest_matches_world_to_screen_at_fractional_zoom_and_pan() {
        let mut cache = TileCache::default();
        let image = Arc::new(image::RgbaImage::from_pixel(
            256,
            256,
            image::Rgba([10, 20, 30, 255]),
        ));
        for x in 24..40 {
            for y in 40..56 {
                cache.insert_ok(
                    TileKey {
                        layer: TileLayer::Radar { offset_minutes: 0 },
                        zoom: 7,
                        x,
                        y,
                    },
                    Arc::clone(&image),
                );
            }
        }
        let place = place();
        let camera = GestureCamera {
            zoom: 7.35,
            pan_x: 37.5,
            pan_y: -21.25,
        };
        let plan = plan_tiles(
            &cache,
            &BasemapKind::None,
            &place,
            camera,
            416,
            220,
            0,
            true,
        );
        assert!(!plan.radar.is_empty());
        let (pmx, pmy) = coldfront_core::pin_mercator(place.latitude, place.longitude);
        for tile in &plan.radar {
            // Recover the tile index from its exact destination position.
            let world_tile = f64::from(TILE_SIZE) * 2f64.powf(camera.zoom);
            let tile_scale = 2f64.powf(7.0);
            let origin_x = 416.0 / 2.0 + camera.pan_x - pmx * world_tile;
            let origin_y = 220.0 / 2.0 + camera.pan_y - pmy * world_tile;
            let dest_tile = world_tile / tile_scale;
            let x = ((f64::from(tile.dest.x) - origin_x) / dest_tile).round();
            let y = ((f64::from(tile.dest.y) - origin_y) / dest_tile).round();
            assert!(x >= 0.0 && y >= 0.0);
            let (dx, dy) = coldfront_core::world_to_screen(
                place.latitude,
                place.longitude,
                camera,
                416.0,
                220.0,
                x / tile_scale,
                y / tile_scale,
            );
            assert!((f64::from(tile.dest.x) - dx).abs() < 0.01);
            assert!((f64::from(tile.dest.y) - dy).abs() < 0.01);
        }
        assert!((plan.pin.x - (416.0 / 2.0 + camera.pan_x) as f32).abs() < 0.01);
        assert!((plan.pin.y - (220.0 / 2.0 + camera.pan_y) as f32).abs() < 0.01);
    }

    #[test]
    fn plan_tiles_without_fallbacks_skips_parent_radar() {
        let mut cache = TileCache::default();
        let image = Arc::new(image::RgbaImage::from_pixel(
            256,
            256,
            image::Rgba([10, 20, 30, 255]),
        ));
        // Parent zoom only — exact z7 slots stay empty.
        cache.insert_ok(
            TileKey {
                layer: TileLayer::Radar { offset_minutes: 0 },
                zoom: 6,
                x: 15,
                y: 23,
            },
            image,
        );
        let with_fallbacks = plan_tiles(
            &cache,
            &BasemapKind::None,
            &place(),
            GestureCamera {
                zoom: 7.0,
                pan_x: 0.0,
                pan_y: 0.0,
            },
            416,
            220,
            0,
            true,
        );
        let exact_only = plan_tiles(
            &cache,
            &BasemapKind::None,
            &place(),
            GestureCamera {
                zoom: 7.0,
                pan_x: 0.0,
                pan_y: 0.0,
            },
            416,
            220,
            0,
            false,
        );
        assert!(
            !with_fallbacks.radar.is_empty(),
            "parent fallback should paint when allowed"
        );
        assert!(
            exact_only.radar.is_empty(),
            "pending offset must not paint zoom fallbacks"
        );
        assert_eq!(exact_only.radar_tiles, 0);
    }
}
