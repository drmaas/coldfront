# Architecture

Design record for Coldfront. If this file and the code disagree, fix the code or update this file in the same change. Setup and release live in [CONTRIBUTING.md](../CONTRIBUTING.md). Dense tables (Open-Meteo fields, WMO codes, Worker routes, radar frames) live in [reference.md](reference.md).

Coldfront is two clients and no shared backend. A person enters a US ZIP code or city name. Five digits still resolve through Zippopotam. Anything else runs an Open-Meteo geocoding search limited to the US. Each client then loads a forecast and active alerts, and draws MRMS radar. Neither client has accounts, stores a forecast on a server, or calls the other client.

```mermaid
flowchart LR
  subgraph clients [Clients]
    Web["coldfront-web<br/>Vite + React"]
    Applet["cosmic-coldfront<br/>COSMIC applet"]
  end

  Core["coldfront-core<br/>Rust domain"]
  DomainTS["domain.ts<br/>TypeScript copy"]
  Contract["fixtures/contract.json"]

  Worker["Cloudflare Worker<br/>/api/*"]

  Zip["Zippopotam"]
  Geo["Open-Meteo geocoding"]
  OM["Open-Meteo"]
  NWS["api.weather.gov"]
  MT["MapTiler"]
  ATM["Atmospore"]
  AN["AirNow"]
  IEM["IEM MRMS radar tiles"]

  Web --> DomainTS
  Applet --> Core
  DomainTS -.-> Contract
  Core -.-> Contract

  Web --> Worker
  Worker --> Zip
  Worker --> Geo
  Worker --> OM
  Worker --> NWS
  Worker --> MT
  Worker --> ATM
  Worker --> AN

  Applet --> Zip
  Applet --> Geo
  Applet --> OM
  Applet --> NWS
  Applet --> MT
  Applet --> ATM
  Applet --> AN
  Applet --> IEM

  Web --> IEM
```

## Two clients

| Piece | Role |
| --- | --- |
| `apps/coldfront-web` | Vite/React SPA. Cloudflare Workers static assets serve the build. Worker handles `/api/*` first (`runWorkerFirst`). Not Pages, not Workers Sites. |
| `apps/cosmic-coldfront` | COSMIC panel applet. Links `coldfront-core`, talks to upstream hosts itself. Flat radar draws each cached tile on an iced canvas; Relief still rasterizes one board in `coldfront-core`. |
| `crates/coldfront-core` | Rust domain crate. Web does not call it. `lib/domain.ts` is the parallel copy. |

Web page: a Weather / Air quality switcher at the top swaps the main column between current conditions, the next 24 hours, the 10-day list, alerts, and air-quality detail. Weather shows the radar map beside the forecast. Air quality shows an AirNow GRIB2 AQI heatmap (about 10 km cells from the 2.5 km national grid) on the same basemap, with small ring markers for AirNow's monitor stations (a popover names the site, AQI, pollutant, and observed time) when a key is set, an hour timeline for the hours Coldfront archived itself (with Play/Pause and 1× / 2× / 4× speed that loop those archived hours once two or more exist), a Now / Today / Tomorrow / Daily max grid control that also follows a day picked in the daily-peak list, and prefers AirNow current observations for the headline AQI when a monitor answers, in a source-labeled AirNow card. A second Open-Meteo card shows the model current, all pollutants, hourly values, and daily peaks. Hourly and daily air peaks stay on the Open-Meteo model. Up to three alerts show, or "No active alerts" when the list is empty. Each alert shows its event, severity and urgency, and headline. A "Full details" control, named with its event, expands the description, instruction, start time (when the headline does not already give it), end time, and issuing office. The applet Alerts view has a "Show details for {event}" toggle for the same fields, collapsed by default, so each alert starts compact in the fixed 480×440 popup. Applet popup: tabbed Current, Radar, Hourly, and 10-day views, with Refresh, Air & allergies, Settings, and Alerts from the header. Up to three alerts show in the Alerts view. The applet also uses Open-Meteo for air quality, adds an AirNow current observation card when `AIRNOW_API_KEY` or a saved AirNow key is set, and adds an Atmospore pollen forecast under it in the Air & allergies view. Without an AirNow key or usable AirNow reading, the applet keeps the Open-Meteo model reading.

## No shared backend

The applet calls upstream hosts itself. Routing the applet's requests through the web Worker would mean pooling the deployment keys across every user, or forwarding each user's key to the Worker. Per-user keys scale with users; one deployment key is shared, and Atmospore allows 100 calls a day per key. The applet also has to keep working when coldfront.fyi is down or being deployed. A public Worker route cannot prove that a request came from the applet, because the applet source is public. Shared rules travel through `fixtures/contract.json`, so they do not need a server.

## Shared rules

Change a shared rule in Rust, TypeScript, and `fixtures/contract.json` in one change. Both contract tests load the same fixtures. See [Contract lock](reference.md#contract-lock) for the full rule table.

Shared chart helpers: `chart_points` / `chartPoints`, `range_placement` / `rangePlacement`. Shared day/night icons: `display_icon` / `displayIcon`. Shared AirNow current observation parse: `parse_air_now` / `parseAirNowObservations`. Shared relief sample and band rules: `coldfront-core` relief module and `radarRelief.ts`. Stay in Rust: `compose_radar_map`, `compose_viewport`, `render_relief`, `HttpClient`, `symbolic_icon`.

## Data flow

Both clients request the same Open-Meteo document. Units stay metric in the model; display code converts. Query shape, parsing, and units are in [Upstream data](reference.md#upstream-data).

```mermaid
sequenceDiagram
  participant Page as Browser
  participant W as Worker /api
  participant Z as Zippopotam
  participant O as Open-Meteo
  participant N as NWS

  Page->>W: GET /api/zip/{zip} + /api/config
  W->>Z: /us/{zip}
  Z-->>W: place + lat/lon
  W-->>Page: ZIP JSON + basemap flag

  Page->>W: GET /api/forecast + /api/alerts
  W->>O: forecast
  W->>N: alerts?point=
  O-->>W: forecast JSON
  N-->>W: FeatureCollection
  W-->>Page: bodies

  Note over Page: IEM radar tiles load in the browser,<br/>not through the Worker
```

```mermaid
sequenceDiagram
  participant UI as Applet
  participant H as HttpClient
  participant M as mapload
  participant Up as Upstream hosts

  UI->>UI: start weather load (bump generation)
  UI->>H: lookup_zip → forecast → alerts
  H->>Up: Zippopotam, Open-Meteo, NWS
  Up-->>H: JSON
  H-->>UI: WeatherReady (or fail)

  Note over UI: Radar tab open
  UI->>M: map_viewport zoom 5–11
  M->>Up: basemap tiles + radar offset 0
  Up-->>M: PNGs
  M-->>UI: MapReady (tiles cached; Flat stage draws them live)

  loop Older frames
    M->>Up: radar offsets 50…10
    Up-->>M: PNGs
    M-->>UI: OlderFrame (skip stale map_generation)
  end
```

### Web path (short)

Routes are `/`, `/:zip`, and `/@{lat},{lon}` via `history.pushState` (no router library). A chosen city with a known ZIP still uses `/:zip`. Otherwise the coordinate path stores the place in `localStorage` under `coldfront-place` for reloads and links. Units live in `localStorage` under `coldfront-units`; changing units re-renders and does not fetch.

`loadForecast`: ZIP + config together, then forecast + alerts together. Forecast failure rejects the page. Non-OK alerts become `[]`. Alerts JSON that fails `parseAlerts` still rejects the page. Browser never sees the MapTiler key. Worker adds the NWS-required User-Agent.

The forecast page loads `/api/pollen` for the current place as soon as the forecast is ready. The Worker caches one Atmospore point forecast per rounded coordinate and UTC day, so a place costs at most one call a day. The tab has no map: it shows the three pollen totals, five days, and every species for the day, strongest first, with its grains. Species at zero grains and a Low band are counted in one line instead of filling the list. The applet loads the same forecast directly from Atmospore after weather loads for the place, and keeps a success or a 429 in memory for the rounded coordinate and UTC day. Each success is also written to a small cache file, so a panel or applet restart on the same UTC day reuses the reading instead of spending another call; a cache read or write failure is ignored. A 429 stays in memory only, so a restart can retry a blocked place. A non-quota failure retries on the next weather refresh; a quota blocks retries for that place and UTC day. Because Atmospore days start at 00:00 UTC, the applet labels each pollen day by the place's local weather date, so an evening US reading is not called Today. Its Air & allergies view shows the pollen totals, five days, and every species for the day, strongest first, with its grains, under the air-quality block. Species at zero grains and a Low band are counted in one line instead of filling the list. Both clients keep the visible link to `atmospore.com` and neither one lets a pollen failure hide weather or air quality.

Worker details, cache headers, and validation: [Worker API](reference.md#worker-api).

### Applet path (short)

App id `io.github.drmaas.CosmicColdfront`. `init` reads cosmic-config and does not fetch. After startup, a valid saved ZIP loads place, forecast, and alerts so the panel icon and temperature match. Closing the popup keeps memory; reopening does not refetch weather when `forecast` is set. Radar tiles load when the Radar tab opens.

Popup tabs are Current, Radar, Hourly, and 10-day. Refresh, Air & allergies, Settings, and Alerts open from the header (not tab-bar segments). Each weather load resolves the saved ZIP once, then shares the place coordinates across forecast, alerts, Open-Meteo air quality, and AirNow. AirNow current observations load with each weather load when an AirNow key is present, using environment `AIRNOW_API_KEY` or the saved key. Pollen loads after a weather load for the current place, using the environment key or the saved key. The first load after startup reuses a cached success for the same rounded place and UTC day before it requests. Every tab uses a fixed 480×440 popup. The popup fill is opaque. The panel button window stays transparent. Radar Full screen asks the Wayland popup to grow toward the monitor (`set_size` on the popup, not a toplevel resize) and Restore returns it to 480×440 beside the panel. Invalid ZIP bumps `generation`, clears place and forecast, and returns with no network. Alert HTTP failure becomes an empty list. A failed same-ZIP refresh keeps the last forecast. A weather load that reloads the map drops cached radar tiles first, because radar tile keys carry an offset and not the scan instant; the basemap cache stays. A 30-minute timer and the Refresh button both go through that path. Stale `generation` / `map_generation` results are ignored.

Config version 3: `zip`, saved city coordinates (`city`, `state_abbreviation`, `latitude`, `longitude`), `fahrenheit` (default true), `maptiler_api_key`, `allow_osm_basemap` (default false), `atmospore_api_key`, and `airnow_api_key`. Version 1 and 2 configs still load through cosmic-config's previous-version read (version 1 through the version 2 context). ZIP-only configs still load. Unit changes save without reload. Location changes refetch weather. The MapTiler key and OSM toggle reload the map after the Radar tab has been opened. The Atmospore key clears the pollen request and loads it again when weather is present. The AirNow key reloads the AirNow observation for the current place, or clears it when no key remains.

## Radar and basemap

Both clients draw IEM MRMS hybrid-scan reflectivity tiles (`q2-hsr` / `mrms::lcref`). Web uses a 2D canvas by default (zoom 5–11). Default loop is twelve frames at 750 ms (1h lookback). The timeline row cycles lookback 1h / 2h / 3h on the left and speed 1× / 2× / 4× next to Play; reload resets both. Radar playback starts paused; the user presses Play. Reduced motion (web) or disabled GNOME `enable-animations` (applet, Settings portal) also pauses and never auto-starts; Play still works.

Flat radar draws each cached 256 px tile at the live camera every frame (web canvas `drawImage`; applet iced `TileStage`). When a tile is missing, `tile_fallbacks` / `tileFallbacks` picks a parent at z−1 or z−2, then children at z+1, so zoom resolution fills in during the gesture. A throttled live fetch (about 120 ms, two-tile margin, batch-capped) loads newly exposed tiles during pan and zoom. Denoise pauses while gesturing and resumes on settle. After 50 ms without input, settle tops up holes and prefetches zoom ±1 plus the next playback frame. Settle does not gate Flat paint. Playback defers frame steps while a gesture is active and applies them on settle; Flat then redraws from cache without a full-map composite.

Map tile caches decode PNG once (`Arc` plus an iced handle in the applet; LRU canvases on the web with at most four concurrent denoise jobs, shown layer first). Caps are about 512 basemap and 1024 radar tiles. MapTiler is requested at explicit `256/` size so XYZ indices match IEM; the applet still resizes any non-256 decode, and the web scales source rects by the real bitmap size so a cached 512 tile cannot paint as a cropped quadrant. When WebGL2 is available, a Relief toggle rebuilds those same frames as a heightfield on a basemap (or plain) board with the same pan, zoom, and fullscreen as Flat; Shift-drag or right-drag orbits. Relief rebuilds on a throttle during gestures (web on the main thread with an overscanned ground; applet on a background task) and keeps a board affine only between rebuilds. The Flat radar picture is not drawn under the mesh. Missing WebGL2 leaves the toggle off.

Applet Radar tab is about 416×220 when compact (larger when expanded), zoom 5–11, with a pan/zoom hint chip until the first gesture (drag to pan, Ctrl + scroll to zoom, right-drag orbit). Default offsets are 50…0 at 800 ms while the Radar tab is open, playback off until Play. Lookback and speed sit on an on-map timeline with the scrubber and Play in both compact and expanded views; applet restart resets them. A session-only 2D / 3D control switches the same tiles into a CPU-rasterized relief heightfield in `coldfront-core` (shared sample and band rules with the web). Shift-drag or right-drag orbits; recenter restores the locked camera. Zoom, mode, and expand controls overlay the map at top-right; the timeline overlays the bottom. `compose_radar_map` (400×260) and `compose_viewport` remain for contract tests and Relief layer builds. Frame lists and layer names: [Radar](reference.md#radar).

Radar and air-quality overlay colors do not follow the theme in either client.
Both overlays are translucent, so they resolve their own pixels against the
light stage fill before they cover the map: the applet does it in
`compose_viewport` (`flatten_overlay_tile`), the web does it at paint time
(`flattenOverlayPixels` in `radarTiles.ts`, `FRAME_BASE` in `AirQualityMap.tsx`).
Wet or gridded pixels become opaque; clear pixels stay transparent, so the
basemap still shows through. Relief samples the raw radar tiles, so its band
colors stay unchanged. Only the basemap style and the stage fill follow the
theme.

The applet map follows the COSMIC appearance. Dark appearance requests MapTiler
`basic-v2-dark` tiles, the stage behind missing tiles uses the theme surface
instead of the pale `#d5e3ec`, and Relief's ground clear is dark too. After the
Radar tab has been opened, an appearance change refetches the map so light tiles
are not kept. The web map follows the page theme the same way: dark mode requests
`/api/map/...png?v=2&dark=1` (Worker fetches `dataviz-v4-dark`) and fills the stage
with `#18191c`. The web moved off the deprecated `basic-v2` styles; the applet's
`maptiler_style` still names `basic-v2`. The `v=2` token rotates the 86400 s tile
cache so old and new cartography cannot mix.

```mermaid
flowchart TD
  Start[Need basemap]
  Start --> WebOrApplet{Client?}

  WebOrApplet -->|Web| Cfg{/api/config<br/>basemap maptiler?}
  Cfg -->|yes| WMT[MapTiler via /api/map]
  Cfg -->|no| WNone[Plain background + radar + pin]
  WNone --> NoOSM[Web never uses OSM]

  WebOrApplet -->|Applet| Env{MAPTILER_API_KEY<br/>in environment?}
  Env -->|yes| AMT[MapTiler]
  Env -->|no| CfgKey{Key in cosmic-config?}
  CfgKey -->|yes| AMT
  CfgKey -->|no| Osm{allow_osm_basemap?}
  Osm -->|yes| OSM[OSM raster tiles]
  Osm -->|no| ANone[Plain background + radar + pin]
```

> [!WARNING]
> OpenStreetMap public tile servers are not a fallback for a missing MapTiler key. The [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/) asks apps not to use those tiles heavily or from distributed installs. The toggle defaults to off. Turn it on only for a personal machine. Coldfront still sends its User-Agent when the toggle is on.

## Failures

| Case | Web | Applet |
| --- | --- | --- |
| ZIP is not five digits | Inline error, no request | `Error::InvalidZip`, no request |
| Zippopotam 404 | "No place found for that ZIP code." | "no place found for that ZIP code" |
| Forecast HTTP or parse failure | Page error, no conditions | `map_error`, no new forecast |
| Alerts HTTP failure | Empty alert list, forecast still shows | Empty alert list, forecast still shows |
| Alerts body fails to parse | Page error | Empty alert list |
| MapTiler key missing | Radar on plain background | Next choice in basemap order |
| Radar tiles missing | "Radar tiles unavailable" | Caption that radar is missing |
| AirNow key missing | Heatmap still draws (the grid is public); Open-Meteo current stays | Open-Meteo model stays; no AirNow card |
| AirNow observation empty or failed | Open-Meteo current stays | Open-Meteo model stays; any prior AirNow reading stays on a same-place refresh |
| AirNow GRIB2 frame failed, oversized, or unsupported packing | Basemap and pin stay; map says unavailable | (web only) |
| AirNow station request failed or key missing | Heatmap stays; markers keep the last set, or stay hidden without a key | (web only) |
| Archived hour missing (`/api/air-frame?hour=` 404) | Last frame stays; caption note says that hour is not archived | (web only) |
| Forecast or daily-max grid not published (`grid not published` 404) | Last frame stays; note names the missing grid | (web only) |
| Archive bucket missing or failing | Live frame still loads from AirNow; timeline stays hidden or shows no hours | (web only) |
| Atmospore key missing, quota 429, or upstream failure | Allergies tab says pollen is unavailable; weather and air stay | Pollen block names the missing key, quota, or failure; weather and air stay and a prior reading is kept on refresh failure |
| Worker same-site rate limit on air-frame | Basemap and pin stay; map says unavailable | (web only) |
| Stale in-flight load | AbortController on ZIP change | Drop messages with an old `generation` |

AirNow observations and the national AQI grid update about once per hour, and the grid lags the wall clock by roughly one hour (at 15:29Z the file holds 14:00Z data). The Worker Cache API stores successful `/api/air-now` bodies for up to 3600s, successful `/api/air-quality` bodies for 1800s, and one `/api/air-frame` slot per grid kind, valid date, and data hour. A ten-minute cron archives the combined grid to the `AIR_FRAMES` R2 bucket as one immutable object per data hour (`frames/combined/YYYYMMDDHH`), keeps seven days, and prunes older hours in the same run; the live route serves the archived newest hour before it pulls the 3 MB grid again. Browser `Cache-Control` max-age is the remaining seconds in the current UTC hour (at least 60). Failed AirNow responses are `no-store`. A requested frame slot is served at once; when only the previous slot is cached it is served at once while `ctx.waitUntil` refreshes the slot, and a slot is never overwritten by an older hour. The decoder supports data representation template 0 (simple packing) only and keeps the hottest cell of each 4×4 block, so no request builds a full-grid float array.

## What stays separate

- No database, accounts, or shared session.
- Web state is the URL, `localStorage` units, and memory. Applet settings are cosmic-config. Forecasts are memory only in both.
- Worker is the only web credential boundary. The applet holds optional MapTiler, AirNow, and Atmospore keys in the environment or cosmic-config.
- CI runs tests and builds. On a push to `main`, the same workflow deploys the Worker after those jobs pass. Arch package builds only on a `v*` tag.
- Release version equality is the git tag, `apps/cosmic-coldfront` `version`, and `arch/PKGBUILD` `pkgver`. Core and web package versions are independent.
- Crates are `publish = false`. License is GPL-3.0-only, matching libcosmic.

## Further reading

- [reference.md](reference.md) — contract table, Open-Meteo fields, units, WMO codes, Worker routes, radar frames
- [AGENTS.md](../AGENTS.md) — change rules for agents
- Package AGENTS: [web](../apps/coldfront-web/AGENTS.md), [applet](../apps/cosmic-coldfront/AGENTS.md), [core](../crates/coldfront-core/AGENTS.md)
