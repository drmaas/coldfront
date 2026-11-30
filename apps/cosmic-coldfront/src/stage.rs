// SPDX-License-Identifier: GPL-3.0-only

//! Plan per-tile draws for the Flat radar canvas at the live camera.

use coldfront_core::{
    GestureCamera, Place, TILE_SIZE, tile_camera, tile_fallbacks, world_to_screen,
};
use cosmic::iced::widget::image::Handle;
use cosmic::iced::{Point, Rectangle, Size};

use crate::mapload::{BasemapKind, TileCache, TileLayer};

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
    let gesture = GestureCamera {
        zoom: camera.zoom,
        pan_x: camera.pan_x,
        pan_y: camera.pan_y,
    };
    let tiles = 1u32 << tile.zoom;
    let screen_tile = f64::from(TILE_SIZE) * tile.scale;

    let mut basemap = Vec::new();
    let mut radar = Vec::new();
    let mut radar_tiles = 0usize;

    // Visible integer tiles (no margin) — draw what covers the stage.
    let (left, top) = {
        let (mx0, my0) = screen_to_tile_xy(place, gesture, width, height, 0.0, 0.0, tile.zoom);
        (mx0.floor() as i32, my0.floor() as i32)
    };
    let (right, bottom) = {
        let (mx1, my1) = screen_to_tile_xy(place, gesture, width, height, width, height, tile.zoom);
        (mx1.floor() as i32, my1.floor() as i32)
    };

    let basemap_layer = match kind {
        BasemapKind::MapTiler { .. } => Some(TileLayer::MapTiler),
        BasemapKind::Osm => Some(TileLayer::Osm),
        BasemapKind::None => None,
    };
    let radar_layer = TileLayer::Radar { offset_minutes };

    for ty in top..=bottom {
        for tx in left..=right {
            if tx < 0 || ty < 0 || tx as u32 >= tiles || ty as u32 >= tiles {
                continue;
            }
            let x = tx as u32;
            let y = ty as u32;
            let dest = tile_dest(place, gesture, width, height, tile.zoom, x, y, screen_tile);
            if let Some(layer) = basemap_layer {
                basemap.extend(resolve_draws(
                    cache,
                    layer,
                    tile.zoom,
                    x,
                    y,
                    dest,
                    screen_tile,
                    true,
                ));
            }
            let before = radar.len();
            radar.extend(resolve_draws(
                cache,
                radar_layer,
                tile.zoom,
                x,
                y,
                dest,
                screen_tile,
                radar_fallbacks,
            ));
            if radar.len() > before {
                // Count exact radar hits only for readiness.
                if cache.lookup_xy(radar_layer, tile.zoom, x, y).is_some() {
                    radar_tiles += 1;
                }
            }
        }
    }

    let (pmx, pmy) = coldfront_core::pin_mercator(place.latitude, place.longitude);
    let (pin_x, pin_y) = world_to_screen(
        place.latitude,
        place.longitude,
        gesture,
        width,
        height,
        pmx,
        pmy,
    );

    StagePlan {
        basemap,
        radar,
        pin: Point::new(pin_x as f32, pin_y as f32),
        radar_tiles,
    }
}

fn screen_to_tile_xy(
    place: &Place,
    camera: GestureCamera,
    width: f64,
    height: f64,
    sx: f64,
    sy: f64,
    tile_zoom: u32,
) -> (f64, f64) {
    let (pin_x, pin_y) = coldfront_core::pin_mercator(place.latitude, place.longitude);
    let tiles = 2f64.powf(camera.zoom);
    let mx = pin_x + (sx - width / 2.0 - camera.pan_x) / (f64::from(TILE_SIZE) * tiles);
    let my = pin_y + (sy - height / 2.0 - camera.pan_y) / (f64::from(TILE_SIZE) * tiles);
    let scale = 2f64.powf(f64::from(tile_zoom));
    (mx * scale, my * scale)
}

#[allow(clippy::too_many_arguments)]
fn tile_dest(
    place: &Place,
    camera: GestureCamera,
    width: f64,
    height: f64,
    tile_zoom: u32,
    x: u32,
    y: u32,
    screen_tile: f64,
) -> Rectangle {
    let scale = 2f64.powf(f64::from(tile_zoom));
    let mx = f64::from(x) / scale;
    let my = f64::from(y) / scale;
    let (dx, dy) = world_to_screen(
        place.latitude,
        place.longitude,
        camera,
        width,
        height,
        mx,
        my,
    );
    Rectangle::new(
        Point::new(dx as f32, dy as f32),
        Size::new(screen_tile as f32, screen_tile as f32),
    )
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
) -> Vec<DrawTile> {
    if let Some(tile) = cache.lookup_xy(layer, zoom, x, y) {
        return vec![DrawTile {
            handle: tile.handle.clone(),
            dest,
            clip: None,
            smooth: (screen_tile - f64::from(TILE_SIZE)).abs() > 0.5,
        }];
    }
    if !allow_fallbacks {
        return Vec::new();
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
        return vec![DrawTile {
            handle: tile.handle.clone(),
            dest: Rectangle::new(
                Point::new(parent_dx as f32, parent_dy as f32),
                Size::new(parent_screen as f32, parent_screen as f32),
            ),
            clip: Some(dest),
            smooth: true,
        }];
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
    children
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
