# AGENTS.md

Rules for `apps/cosmic-coldfront`. Also follow the repository [AGENTS.md](../../AGENTS.md) and [docs/architecture.md](../../docs/architecture.md).

## When to use

Use this file when you edit the panel applet, its Fluent strings, or its installed desktop files.

## When not to use

Do not put shared parsers or tile math in this crate. Put them in `coldfront-core`, and mirror them in `apps/coldfront-web/lib/domain.ts` when the contract covers them.

Do not call the web Worker from the applet.

## Rules

- Popup tabs are Current, Radar, Hourly, and 10-day. Refresh, Air & allergies, Settings, and Alerts open from the header (not tab-bar segments). Radar is a tab, not stacked above the facts.
- Keep the popup at 480×440 for every tab. Radar may expand toward the monitor and restore to that size; leaving Radar or closing the popup clears expand.
- Popup panel fill comes only from libcosmic's `app_popup` surface path and `popup_container` (`theme.transparent` / `frosted_applets`). Do not paint a second full-window background under the tabs. On-map chips, the radar timeline bar, and forecast day-detail cards may use `popup_plate_fill`. The panel button window stays transparent.
- Hourly draws a 24-hour temperature strip with `chart_points`. The 10-day tab draws high/low range bars with `range_placement`. Forecast icons in the popup can be inline SVGs; the panel icon stays `symbolic_icon`.
- `init` must not fetch. After startup, a valid saved ZIP loads place, forecast, and alerts so the panel icon matches. Radar tiles load only when the Radar tab is open (or was opened and needs a reload).
- Call `HttpClient` for ZIP, forecast, alerts, air quality, AirNow observations, and pollen. Call `mapload` for tiles. Call `compose_viewport` for Flat Radar and `compose_relief_layers` plus `render_relief` for the session 3D toggle. Map view size follows the image widget (compact or expanded).
- Load the latest radar frame (offset 0) before older frames. Default offsets are 50, 40, 30, 20, 10, 0. Timeline lookback (1h / 2h / 3h) and speed next to Play (1× / 2× / 4× of 800 ms) are session-only; applet restart resets them. Freeze the frame list (and scan instants) when lookback changes or the map reloads. Growing lookback batch-fetches missing offsets; playback waits on pending frames and skips zero-tile offsets. Keep lookback and speed on one on-map timeline row so the 480×440 popup still fits. Interactive zoom is 5–11. Playback runs while the popup is open on the Radar tab with at least two ready frames. The map clock follows the shown frame’s even-minute instant. Keep the pan/zoom hint chip (`radar-hint` / `radar-hint-relief`) on the Radar stage until the first map gesture clears it; it sits under the on-map clock so it costs no column height.
- Radar playback starts paused (`initial_radar_playing`); GNOME `enable-animations` false (Settings portal while Radar is open) pauses via `playing_after_motion_change` and never auto-starts; Play still works. During pan/zoom, update only the camera; `RadarStage` draws `board_transform` until a 50 ms settle recomposites. Relief pan/zoom uses the same affine; rebuild the heightfield on settle and frame change. Ctrl plus scroll zoom uses the same path as pan — never compose per scroll event. After a quiet settle, fetch the shown offset first, present once at the display pixel ratio, then backfill other offsets; do not overwrite a good snapshot with pale holes or when the camera moved. Tile cache stores decoded `Arc` tiles (decode once in `store_fetched`); `blit_tiles` borrows them. Prefetch neighbor zooms and the next frame after a successful present.
- Ignore applying `WeatherReady`, `MapReady`, `OlderFrame`, and `FrameSkipped` when `generation` / `map_generation` does not match. `MapReady`, `OlderFrame`, `LookbackBatch`, and `PrefetchDone` merge tiles only when `cache_epoch` matches `tile_cache_epoch` (a `clear()` or map reload that clears the cache bumps the epoch and drops stale absorbs).
- A failed alert request becomes an empty list. Do not fail the forecast for that. A failed weather refresh keeps the last forecast and sets `refresh_failed`. A failed air-quality request sets `air_unavailable` and leaves the forecast and any prior air reading on a same-place refresh; a place change clears air immediately. AirNow loads with each weather load when a key is set (environment `AIRNOW_API_KEY`, then cosmic-config). A missing key skips the request. An empty or failed AirNow response never hides the Open-Meteo model; keep the last AirNow reading on a same-place refresh failure, and clear it on a place change or key change with no key. Stale `airnow_generation` results are ignored.
- Pollen loads after weather for the current place. Key order is environment `ATMOSPORE_API_KEY`, then cosmic-config. A success or a 429 is cached per rounded place and UTC day. The last success also goes to the pollen cache file (`pollen_cache`), which the first load after startup reuses for the same place and UTC day; a cache failure is ignored and a 429 is not persisted. An unchanged Save is a no-op, a quota blocks that place for the rest of the UTC day, and other failures retry on the next weather refresh. A unit change never refetches. A failed pollen request sets the pollen request state only, keeps any prior forecast, and never hides weather or air. Label pollen days by the local weather date, not always as Today. The Air & allergies view keeps the `atmospore.com` link.
- Do not refetch when the user switches °F and °C.
- Refetch weather when the saved ZIP changes. Reload the map when the MapTiler key or OSM toggle changes after the Radar tab has been opened.
- A weather load that reloads the map drops cached radar tiles first, so the newest IEM scans load. Radar tile keys carry an offset only, not the scan instant, so a same-place refresh would keep an old scan. The basemap cache stays.
- Basemap order is environment `MAPTILER_API_KEY`, then the saved key, then OSM if `allow_osm_basemap` is true, otherwise none.
- AirNow key order is environment `AIRNOW_API_KEY`, then the saved key. Never log the AirNow URL; `HttpClient` errors omit it.
- The COSMIC appearance may change only the basemap style (`BasemapKind::MapTiler` `dark`), the stage fill, and the Relief ground. Radar tile pixels stay the same in light and dark appearance: `compose_viewport` blends them onto the light fill with `flatten_overlay_tile`. Do not pass the theme into radar pixels, and do not flatten the radar layer that `compose_viewport_radar_layer` builds for Relief.
- Do not turn OSM on by default. Do not log tile URLs.
- `Config` is cosmic-config version 3. A new field or a new meaning requires a new `#[version]`. Keep version 1 and 2 configs loading.
- User-facing sentences go in `i18n/en/cosmic_coldfront.ftl` and through `fl!`.
- Panel icons come from `symbolic_icon`. Do not ship a custom weather icon set for the panel.
- Desktop file, metainfo, and SVG stay static under `resources/`. Do not generate them in `just install`.
- A release tag must match this crate's `version` and `arch/PKGBUILD` `pkgver`. Do not push a `v*` tag to test that.

## Commands

From the repository root:

```bash
just applet check
just applet test
just applet build-release
cargo test -p coldfront-core -p cosmic-coldfront --locked
```

Local install and uninstall write under `/usr`. Build first, then skip the cargo dependency:

```bash
sudo just --justfile apps/cosmic-coldfront/justfile --no-deps install
sudo just --justfile apps/cosmic-coldfront/justfile --no-deps uninstall
```

`--no-deps` skips `build-release`. Root does not have `cargo` on `PATH`.

## Failures

- Invalid ZIP: set `map_error` from `Error::InvalidZip` and do not call the network.
- ZIP or forecast failure with no prior forecast: `WeatherFailed` with that generation. Leave the previous frames cleared when the ZIP changed.
- Older-frame failure: `FrameSkipped`, then load the next offset.
- `HttpClient` errors must keep omitting the request URL.

## Example

Good: add a settings field on `Config`, bump `#[version]`, and reload only if the new field changes the map or the pollen request.

Bad: fetch OpenStreetMap tiles whenever the MapTiler key is empty.
