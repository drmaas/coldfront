# Reference

Tables and field lists that support [architecture.md](architecture.md). Prefer the architecture file for design intent and diagrams.

## Contract lock

Change a shared rule in Rust, in TypeScript, and in `fixtures/contract.json` in one change.

| Rule | Where it lives | Locked by the contract |
| --- | --- | --- |
| Five-digit ZIP, leading zeros kept | `is_us_zip` / `isUsZip` | yes |
| Zippopotam parse | `parse_zippopotam` / `parseZippopotam` | yes |
| Open-Meteo parse | `parse_open_meteo` / `parseOpenMeteo` | yes |
| NWS alert parse | `parse_alerts` / `parseAlerts` | yes |
| Half-away-from-zero rounding | `round_half_away_from_zero` / `roundHalfAwayFromZero` | yes |
| Temperature and wind display | `display_temperature`, `display_wind_mph` and the TypeScript twins | yes |
| "As of", hour labels, day labels | `format_as_of`, `hour_label`, `day_label` and the TypeScript twins | yes |
| WMO code to label and icon id | `describe` | sample codes |
| Day/night display icon id | `display_icon` / `displayIcon` | yes |
| Web Mercator tile math | `lat_lon_to_tile`, `tile_window` | yes |
| IEM tile URL and radar frame lists | `iem_tile_url`, `web_radar_frames`, `applet_radar_frames`, lookback lists, interval helpers, `format_radar_clock` | yes |
| Open-Meteo forecast query | `forecast_url` and `OPEN_METEO` | yes |
| Other HTTP to upstream hosts | `HttpClient` or the Worker | no |
| Painted map | `compose_radar_map`, `compose_viewport`, or `RadarMap.tsx` | no |
| Relief echo bands and ortho fit | `band_height` / `bandHeight`, `fit_ortho_half_extents` / `fitOrthoHalfExtents` | yes |
| Hourly chart and daily range bar | `chart_points` / `chartPoints`, `range_placement` / `rangePlacement` | yes |
| Pollen bands, advice, parse, and species order | `pollen_band`, `pollen_worst_band`, `parse_pollen`, `pollen_species_has_signal` and the TypeScript twins | yes |
| AirNow current observation parse | `parse_air_now` / `parseAirNowObservations` | yes |
| Panel icon names | `symbolic_icon` | no |

Both contract tests load `fixtures/contract.json`, `zippopotam-55115.json`, `open-meteo-55115.json`, `airnow-55115.json`, and the NWS alert fixtures. Rust: `crates/coldfront-core/tests/contract.rs`. Web: `apps/coldfront-web/lib/contract.test.ts`.

## Upstream data

### Open-Meteo

Both clients request the same document. Units stay metric inside the model. Display code converts them.

Query fields:

- `current`: `temperature_2m`, `relative_humidity_2m`, `apparent_temperature`, `weather_code`, `wind_speed_10m`, `is_day`
- `hourly`: `temperature_2m`, `weather_code`, `precipitation_probability`, `is_day`
- `daily`: `weather_code`, `temperature_2m_max`, `temperature_2m_min`, `precipitation_probability_max`, `precipitation_sum`, `wind_speed_10m_max`, `relative_humidity_2m_mean`, `sunrise`, `sunset`
- `temperature_unit=celsius`
- `wind_speed_unit=kmh`
- `timezone=auto`
- `forecast_days=10`

`fixtures/contract.json` `open_meteo` holds that request as a base URL plus a canonical parameter map. Both contract tests compare their own client's forecast URL against it, so adding a field on one side only fails `pnpm test` or `cargo test -p coldfront-core`.

A parsed forecast has one `Current`, hourly rows, and daily rows. The contract sample for ZIP 55115 has 240 hourly rows and 10 daily rows. Time strings are Open-Meteo local timestamps such as `2026-11-17T16:45`.

`next_hours` starts at the last hourly row whose time is less than or equal to `current.time`, then takes the requested count. The web page asks for 24. The first label is `Now` because the page passes `isNow` for index 0. Later labels are `5p` or `12a`. `day_label` returns `Today` when the date equals the current date, otherwise a short weekday.

### Zippopotam and NWS

Zippopotam `/us/{zip}` supplies `post code`, and the first `places` entry supplies `place name`, `state`, `state abbreviation`, `latitude`, and `longitude`.

NWS `/alerts/active?point={latitude},{longitude}` is a FeatureCollection. Each feature with a non-empty `properties.event` becomes an `Alert`. Empty events are dropped. Page and popup render at most three alerts, event plus headline. An empty list shows "No active alerts" on the web page.

### Units and weather codes

Stored temperatures are Celsius. Stored wind is km/h. °F display converts with `celsius * 9 / 5 + 32` and then rounds. °C display rounds Celsius. Wind in °F mode is mph (`km/h / 1.609344`, then round). Wind in °C mode is rounded km/h.

Rounding is half away from zero. `-1.5` becomes `-2`. Non-finite values become `0`.

`describe` maps WMO codes to a label and an icon id:

| Codes | Label | Icon id |
| --- | --- | --- |
| 0 | Clear | `clear` |
| 1 | Mainly clear | `mainly-clear` |
| 2 | Partly cloudy | `partly-cloudy` |
| 3 | Overcast | `overcast` |
| 45, 48 | Fog | `fog` |
| 51, 53, 55 | Drizzle | `drizzle` |
| 56, 57 | Freezing drizzle | `freezing-drizzle` |
| 61, 63, 65 | Rain | `rain` |
| 66, 67 | Freezing rain | `freezing-rain` |
| 71, 73, 75, 77 | Snow | `snow` |
| 80 through 82 | Rain showers | `rain-showers` |
| 85, 86 | Snow showers | `snow-showers` |
| 95, 96, 99 | Thunderstorm | `thunder` |
| anything else | Unknown | `unknown` |

`display_icon` / `displayIcon` takes a `describe` icon id and Open-Meteo `is_day`. At night, `clear`, `mainly-clear`, and `partly-cloudy` become `clear-night`, `mainly-clear-night`, and `partly-cloudy-night`. Other conditions keep the day icon. Current and hourly rows carry `is_day` from the place timezone. The 10-day list stays on day icons.

Web and applet popup SVGs draw rain streaks for `drizzle`, `rain`, and `rain-showers`; a mixed sleet mark (one rain streak and one snow mark) for `freezing-drizzle` and `freezing-rain`; and snow marks for `snow` and `snow-showers`. The web precipitation-chance glyph in the hourly and 10-day rows follows that row's displayed condition icon: a snowflake for snow ids, a drop plus snowflake for freezing ids, and a raindrop otherwise. The panel maps those ids through `symbolic_icon`: rain and sleet ids use `weather-showers-symbolic`, snow ids use `weather-snow-symbolic`, and clear or cloudy ids use names such as `weather-clear-symbolic` or `weather-clear-night-symbolic`. A missing theme icon falls back inside COSMIC. The text label still shows. After startup, a valid saved ZIP loads the forecast so the panel shows the condition icon and the rounded temperature with its unit, for example `53°F`. On a horizontal panel the temperature sits to the right of the icon. On a vertical panel it sits under the icon. With no forecast loaded, the panel icon is `weather-clear-symbolic` and the temperature is hidden. Active alerts add `dialog-warning-symbolic` beside the weather icon.

## Worker API

`worker/index.ts` handles `/api/*`. Any other path returns 404 when the Worker runs. Static files are served by the assets binding because only `/api/*` is in `runWorkerFirst`. Unknown asset paths use single-page application fallback.

Only `GET` and `HEAD` are allowed. Other methods return 405.

`planApi` chooses the upstream. `proxyApi` performs it. Response headers are `content-type` and `cache-control` only. The upstream URL is not copied into the response. Thrown failures return 502 and a log line with the path and error message, not the upstream URL.

`MAPTILER_API_KEY`, `AIRNOW_API_KEY`, and `ATMOSPORE_API_KEY` are optional Worker secrets. The applet also reads `MAPTILER_API_KEY`, `AIRNOW_API_KEY`, and `ATMOSPORE_API_KEY` from its environment, then from cosmic-config. They are not declared in `cloudflare.config.ts`, so generated `Env` does not list them. The Worker reads each with a cast. An empty MapTiler key means no basemap. An empty AirNow key means `/api/air-now` returns 404 without calling AirNow; the applet skips the AirNow request and keeps the Open-Meteo model; the AQI heatmap needs no key. An empty Atmospore key means `/api/pollen` returns 404 without calling Atmospore.

| Path | Result | Cache-Control |
| --- | --- | --- |
| `/api/config` | JSON `{ "basemap": "maptiler" }` or `{ "basemap": "none" }` | `no-store` |
| `/api/zip/{five digits}` | Zippopotam `/us/{zip}` body and status | `public, max-age=86400` |
| `/api/zip` and any other `/api/zip/...` | 400, `enter a 5-digit US ZIP code` | `no-store` |
| `/api/geocode/search?name=` | Open-Meteo geocoding (`countryCode=US`) | `public, max-age=86400` |
| `/api/forecast?latitude&longitude` | Open-Meteo forecast | `public, max-age=300` |
| `/api/alerts?latitude&longitude` | `api.weather.gov` active alerts | `public, max-age=60` |
| `/api/air-quality?latitude&longitude` | Open-Meteo air quality (`air-quality-api.open-meteo.com`). Successes use Worker Cache API for 1800s (coords rounded like AirNow). | `public, max-age=1800` |
| `/api/air-frame?pollutant=` | AirNow GRIB2 grid (`files.airnowtech.org/airnow/today/current_{combined,pm25,ozone,pm10}.grib2`, no key) decoded to an AQI frame, gzipped, `application/octet-stream`. `combined` when the parameter is absent; an unknown value returns 400 `unknown air pollutant`. Cap 6 MB. One Worker Cache API slot per pollutant per data hour, served stale while a background refresh runs. Before the upstream call it serves the newest archived hour from R2, so a cold cache never pulls the 3 MB grid twice. Failures are `no-store`. See [AQI heatmap frame](#aqi-heatmap-frame). | `public, max-age=` remaining UTC hour (60–3600) |
| `/api/air-frame?pollutant=&hour=YYYYMMDDHH` | One archived hour from the `AIR_FRAMES` bucket. A malformed hour is 400 `hour must be YYYYMMDDHH`; an hour with no stored object is 404 `hour not archived`. Never calls AirNow. See [AQI frame archive](#aqi-frame-archive). | `public, max-age=31536000, immutable` |
| `/api/air-frame?kind=forecast-today\|forecast-tomorrow\|daily-max&date=YYYY-MM-DD` | AirNow forecast or daily-maximum combined grid for that valid date, decoded and gzipped like the observed frame. Defaults: today for the forecasts, yesterday for the daily max. Unknown kind is 400 `unknown air frame kind`; a bad date is 400 `date must be YYYY-MM-DD`; a pollutant other than `combined` with a forecast kind is 400 `pollutant forecasts are not published`. An unpublished grid is 404 `grid not published`. | remaining UTC hour; a daily max before today is `public, max-age=31536000, immutable` |
| `/api/air-frame/hours?pollutant=` | JSON `{ "hours": [epoch seconds, …] }` for the retained hours of one layer, oldest first. Empty array when no bucket is bound or nothing is archived yet. | `public, max-age=60` |
| `/api/air-now?latitude&longitude` | AirNow current observations JSON (coords rounded like Open-Meteo air). Successes use Worker Cache API for one hour. Non-OK responses are `no-store`. | `public, max-age=` remaining UTC hour (60–3600) |
| `/api/air-stations?bbox=` | AirNow `/aq/data/` monitor observations for one `west,south,east,north` box, trimmed to site name, state, country code, latitude, longitude, AQI, parameter, and observed UTC. Needs `AIRNOW_API_KEY`; without one, 404 `air quality observations unavailable`. Malformed, inverted, or too-wide boxes are 400. One Worker Cache API slot per tenth-degree box and UTC hour. | `public, max-age=` remaining UTC hour (60–3600) |
| `/api/pollen?latitude&longitude` | Atmospore `/v1/pollen` point forecast: 5 days, tree/grass/weed totals plus species. Needs `ATMOSPORE_API_KEY`; without one, 404 `pollen forecast unavailable`. One Worker Cache API slot per rounded coordinate and UTC day; a stale day is never served. A 429 from Atmospore becomes 429 `pollen forecast rate limited`; other failures are 502 and `no-store`. Neither the key nor the upstream URL reaches a client. | `public, max-age=` remaining UTC day (60–86400) |
| `/api/map/{z}/{x}/{y}.png` | MapTiler `dataviz-v4-light` PNG (`dataviz-v4-dark` when `?dark=1`). The client appends its own `?v=` tile-cache token. | `public, max-age=86400` |
| Anything else under `/api/` | 404, `not found` | `no-store` |

Latitude must be finite and from -90 to 90. Longitude must be finite and from -180 to 180. Missing or out-of-range coordinates return 400.

Map tiles reject zoom above 18, or x or y outside `2 ** zoom`, with 400. With no key, `/api/map/...` returns 404 `basemap unavailable`. Cross-origin or direct off-site use without a same-site `Origin` or `Referer` returns 403 and never reaches MapTiler. Per-IP rate limits return 429 when exceeded (Cloudflare rate-limit binding at the edge; counts are approximate per PoP).

`/api/air-frame`, `/api/air-now`, `/api/air-stations`, and `/api/pollen` use the same same-site `Origin` or `Referer` gate and the same per-IP rate limit as map tiles. `/api/air-frame` needs no credential, so the heatmap renders with `AIRNOW_API_KEY` unset. Bad coordinates on `/api/air-now` return 400; without `AIRNOW_API_KEY` it returns 404 `air quality observations unavailable`.

Upstream requests set `user-agent` to `Coldfront/0.1 (https://github.com/drmaas/coldfront)` and `accept` to `application/json`, `image/png`, or `application/octet-stream`.

### AQI heatmap frame

`/api/air-frame` fetches one national GRIB2 grid, decodes simple packing (data representation template 0) with its bitmap, keeps the largest value of each 4×4 block (about 10 km), and quantises each cell to one byte. It then gzips the frame (about 33 KB) and serves it with `Content-Encoding: gzip`.

### AQI frame archive

AirNow publishes only the current grid, so a past hour exists only because Coldfront archived it. The history starts at the first cron run after ship; there is no backfill.

- Bucket: R2 binding `AIR_FRAMES` (bucket `coldfront-air-frames`). Create it with `cf r2 buckets create --name coldfront-air-frames` before the first deploy that carries the binding.
- Key: `frames/combined/{YYYYMMDDHH}` in UTC. The pollutant segment is reserved, so a per-pollutant layer later needs no rewrite of existing objects.
- Producer: `triggers.scheduled` (`*/10 * * * *`) runs `archiveAirFrame` in `lib/server/airArchive.ts`. It heads the predicted data hour and then the previous one, so a tick whose data hour is already stored costs at most two R2 operations and no upstream read; the previous-hour check covers AirNow lagging the wall clock by more than the one-hour prediction. A new hour is fetched once, built with the same `buildAirFrameFromUpstream` the route uses (no second decoder), and stored gzipped as `application/octet-stream` with `Content-Encoding: gzip`.
- Retention: 7 days (about 46 KB per hour, 1.1 MB per day, 7.7 MB total). The same cron run lists the layer and deletes objects older than the window, so the bucket stays bounded without a dashboard lifecycle rule.
- Objects are immutable. `/api/air-frame?hour=` serves them with a one-year immutable cache; `/api/air-frame/hours` lists the retained hours for the timeline.
- The live route reads the archived newest hour from R2 before the upstream grid, so every PoP can answer without the 3 MB fetch once the cron has written that hour.

### AirNow monitor stations

`/api/air-stations` reads AirNow's `/aq/data/` observations for one viewport: the last two UTC hours, `dataType=A` (AQI), every parameter AirNow publishes, `verbose=1`. The Worker trims each row to name, state, country, latitude, longitude, AQI (NowCast when present), parameter, and AirNow's UTC stamp, keeps the highest-AQI row per site, sorts by AQI, and caps the layer at 200. The API key stays on the Worker; neither the key nor the upstream URL reaches a client or a log.

`/aq/data/` is quota limited to about 500 requests/hour/key, so the route takes one box per request and one slot per box and UTC hour; it must never run per frame or per animation step. A box wider than 80° longitude or 45° latitude is a 400 instead of a larger request. Without `AIRNOW_API_KEY` the route returns 404 and the client hides the marker layer while the heatmap keeps working.

`?pollutant=combined` (the default) reads `current_combined.grib2`. `pm25`, `ozone`, and `pm10` read `current_pm25.grib2`, `current_ozone.grib2`, and `current_pm10.grib2`; those files carry the AQI for that pollutant on the same grid with the same packing. An unknown pollutant is a 400 and never reaches AirNow. The pollutant is part of the cache key, so two layers never share a slot.

### Forecast and daily-max grids

AirNow names those files after the day they were produced, not the day they describe, so the route takes the valid date and derives the stamp:

- `kind=forecast-today&date=D` reads `today/US-{D-1}-ForecastToday.grib2` (measured 2026-12-08: `US-261207-ForecastToday.grib2`, 2,081,936 bytes, valid 2026-12-08).
- `kind=forecast-tomorrow&date=D` reads `today/US-{D-1}-ForecastTomorrow.grib2` (measured: `US-261208-ForecastTomorrow.grib2`, 1,295,484 bytes, valid 2026-12-09).
- `kind=daily-max&date=D` reads `airnow/{YYYY}/{YYYYMMDD}/US-{YYMMDD}-max_combined.grib2` (measured: `2026/20261206/US-261206-max_combined.grib2`, 3,086,750 bytes). A day's max grid is published the following morning, so `date` defaults to yesterday and an unpublished day is 404 `grid not published`.

Forecast and max grids are combined only. Their cache slots include the kind and valid date, and a finished day's max grid is immutable.

Header (32 bytes, then `width × height` cells):

| Offset | Type | Field |
| --- | --- | --- |
| 0 | 4 bytes | magic `CFAF` |
| 4 | u8 | version, currently 3 (v1 and v2 are still read) |
| 5 | u16 | width |
| 7 | u16 | height |
| 9 | f32 | west |
| 13 | f32 | south |
| 17 | f32 | east |
| 21 | f32 | north |
| 25 | u16 | `aqiMax`: the AQI at bucket 255 |
| 27 | u32 | data hour, epoch seconds floored to the hour |
| 31 | u8 | pollutant: 1 combined, 2 PM2.5, 3 ozone, 4 PM10 |
| 32 | u8 | kind: 1 current, 2 forecast today, 3 forecast tomorrow, 4 daily max |
| 33 | bytes | one bucket per cell, row 0 = north |

Bucket 0 means no data (bitmap-masked, outside coverage). Buckets 1–255 span `0…aqiMax`, so `aqiMax` stays 255 while every value fits the legend and rises only on extreme days; the client maps a bucket back with `aqiForBucket`. Values are exact while `aqiMax` is 255 and about 2 AQI per step at 500.

AirNow posts the grid about twenty minutes after the hour closes: at 15:29Z the file holds 14:00Z data and its `Last-Modified` is about 15:19Z. The cache slot is therefore the wall clock minus one hour, floored, and the frame's own header hour is authoritative for display. A hit in the current slot is served at once. A hit one slot back is served at once while `ctx.waitUntil` refreshes the current slot, so no request after the first waits on the 3 MB file. A slot is never overwritten by an older frame, and refreshes are throttled to one per slot per five minutes per isolate.

Logs use `headSamplingRate` 1. Traces use `headSamplingRate` 0.01. `compatibilityDate` is `2026-11-17`.

### Web loadForecast steps

1. For a ZIP route, `GET /api/zip/{zip}` and `GET /api/config` together. Parse with `parseZippopotam`. A 404 becomes "No place found for that ZIP code."
2. For a coordinate route, restore the cached `Place` from `coldfront-place` when the coordinates match, or build a coordinate-only place for the forecast request.
3. `GET /api/forecast?latitude=&longitude=`, `GET /api/alerts?latitude=&longitude=`, `GET /api/air-quality?latitude=&longitude=`, and `GET /api/air-now?latitude=&longitude=` together.
4. A failed forecast response rejects the page. A non-OK alerts response becomes an empty list. Alerts JSON that fails `parseAlerts` still rejects the page. A non-OK air-quality response or JSON that fails `parseAirQuality` marks the air section unavailable and leaves the forecast on screen. A usable AirNow observation replaces only `air.current`; a missing key, empty list, or failed observation keeps the Open-Meteo current.
5. `basemap` is `maptiler` only when `/api/config` says `maptiler`. Otherwise it is `none`.
6. The page requests `/api/pollen?latitude=&longitude=` when the forecast loads for the place, not as part of the forecast bundle. A failed or missing key shows "pollen forecast unavailable" and leaves the forecast and air panel alone.

The conditions column then uses `describe`, `nextHours`, `hourLabel`, `dayLabel`, `displayTemperature`, and `displayWindMph`. Weather mounts `RadarMap`. Air quality mounts `AirQualityMap`, which loads one AQI frame from `/api/air-frame` and paints it under the pin, with the caption showing the frame's data hour. The frame is upscaled four times with bilinear smoothing and each AQI band carries its own strength, blended onto the light stage fill before it covers the map, and the semi-transparent rim the upscale leaves at the edge of coverage is resolved against that same fill (`flattenFrameEdges`), so a band paints the same colour in light and dark mode; clean air reads as a pale wash while the warning bands stay strong; cells without a reading stay transparent and fade out at the edge of coverage. A Combined / PM2.5 / Ozone / PM10 control above the legend switches the layer without reloading the basemap or pin; the caption names the shown pollutant and its data hour. A failed pollutant falls back to the combined grid with a note, and a failed combined frame keeps the last frame on screen. An hour timeline under the map lists the retained archive hours from `/api/air-frame/hours` and pins to the live frame; picking an hour fetches `/api/air-frame?hour=`, and a 404 for that hour shows a not-archived note instead of the unavailable state. The timeline stays hidden while nothing is archived.

### Pollen forecast

`/api/pollen` calls `https://pollenapi.com/v1/pollen` with the rounded latitude and longitude, today's UTC date as `dt`, `forecast_days=4` (today plus four days), and `species=tree_tot,grass_tot,weed_tot,tree,grass,weed`. The key goes in an `x-api-key` header at fetch time, never in the URL. The Worker caches one body per rounded coordinate and UTC day for at most 24 hours, which is the maximum the Atmospore terms allow, and validates that the body holds a non-empty `data` array before it stores it.

The applet calls the same URL from `HttpClient::pollen_body` and parses it with `parse_pollen`, with `lat` and `lon` rounded the same way, and today's UTC date as `dt`. The key comes from `ATMOSPORE_API_KEY` in the environment first, then `atmospore_api_key` in cosmic-config, and goes in the `x-api-key` header. A success or a 429 is kept in memory for the rounded place and UTC day. Every success also writes the raw Atmospore body to `$XDG_CACHE_HOME/cosmic-coldfront/pollen.json` (`~/.cache/cosmic-coldfront/pollen.json` when that variable is unset), keyed by the rounded coordinates and the UTC day. The first load after startup reads that file and reuses the day before it spends a call; a read or write failure is ignored, so a broken cache only costs one request. The cache is a file, not a cosmic-config field, so config version 2 keeps its meaning. A 429 is not persisted, so a restart can retry a blocked place. Other failures retry on the next weather refresh, while a 429 blocks retries for that place and UTC day. A missing key, 429, or upstream failure changes only the pollen block. A same-place refresh keeps the last reading. The Air & allergies view labels the first pollen day by the local weather date, not always as Today, and keeps the link to `atmospore.com`.

The free plan allows 100 calls a day and resets at 00:00 UTC; the 24-hour cache is what keeps normal use inside that quota. Broader use needs a paid plan. Atmospore returns four bands (`low`, `moderate`, `high`, `very_high`). The model is regional (about 25 km), so a ZIP reading is an area value, not a local count. The panel must keep the link to `atmospore.com`. Pollen loads with the page, so the tab is ready before the user opens it and never shows `Unavailable` for a pending request. A 429 shows `Daily pollen limit reached.` and names the 00:00 UTC reset; any other failure shows `Pollen forecast is unavailable right now.`. Weather and air quality keep working in both cases.

## Radar

### Web

`RadarMap` draws on a 2D canvas by default. It does not use MapLibre. Zoom starts at 6 and stays from 5 to 11 (fractional while pinching; tiles use `floor(zoom)` scaled up). Drag pans. Phones and touchscreens pinch-zoom toward the gesture center through Touch Events (`touch-action: none`, non-passive `preventDefault` so the page does not zoom instead). Pointer Events cover mouse drag and a no-capture multi-touch fallback. Trackpad two-finger scroll pans; pinch or mouse wheel zooms continuously toward the pointer. A recenter control clears pan so the ZIP pin returns to the middle. Default lookback is one hour: twelve frames, every five minutes, from 55 minutes ago through the latest scan. The timeline row has a lookback control (1h / 2h / 3h) on the left and a speed control (1× / 2× / 4× of 750 ms → 750, 375, 188) next to Play. Two- and three-hour lookbacks use five-minute steps starting at 120 and 180. Growing lookback fetches every new frame’s tiles at the current view before the loop steps onto them; the playhead waits on a still-pending frame and does not jump ahead. A top-left clock shows the even-minute scan time for the frame on screen (`h:mm AM/PM` in the forecast timezone). Defaults return on reload. Playback starts paused on every load. Play still works. Reduced motion (`prefers-reduced-motion: reduce`) also pauses and never auto-starts; turning that setting on while the page is open applies the same rule. While the document is hidden, the playback timer does not advance frames. The same controls and clock stay visible in fullscreen.

During pan and zoom, only the camera changes; the stage scales and translates the last settled composite so the picture moves with the pointer. React `zoom` / `pan` state updates on settle, not on every gesture tick. Playback frame steps defer while gesturing and apply on settle. Settle work paints offscreen and swaps only when the camera is still and tiles are ready; it does not wipe the live canvas with pale holes. After 50 ms without a gesture (and on frame, place, size, or mode changes), it fetches any missing tiles first (shown layer prioritized), then presents one composite in a single flat pass (relief reads ground from that same paint). A settle does not show "Loading radar…". Image loads use `crossOrigin = "anonymous"` and a module-level promise cache. Each IEM radar tile is denoised once at 256×256 and kept in an LRU, at most four decodes at once and none while gesturing; later paints blit that canvas. After a settle, the map prefetches neighbor integer zooms and the next loop frame.

Canvas fills `#f2f2f0` in light mode and `#18191c` in dark mode, draws MapTiler tiles when `basemap` is `maptiler`, then draws cached IEM tiles, then draws a pin. Radar pixels blend onto the light `#f2f2f0` fill before they cover the basemap, so echoes keep the same colours in either theme. Relief samples the raw tiles. IEM URLs go to `iem.weather.im` from the browser. If an IEM radar tile load fails, both clients retry once with a unique query token to bypass a cached 422 from the IEM edge. Basemap URLs go to `/api/map/{z}/{x}/{y}.png?v=<tile-version>` (add `&dark=1` in dark mode for `dataviz-v4-dark`).

When WebGL2 is available, a Flat / Relief control switches to `RadarRelief`. Relief keeps the same tiles, zoom range, frame list, and settle/gesture path. The same board transform moves the heightfield during pan and zoom; a settle rebuilds ground and echoes from the tile mosaic. Radar pixels are denoised per tile before Flat or Relief draws them. The ground is only the basemap (or the plain fill) — not a copy of the Flat radar; the ZIP pin is a mast mesh drawn after the echo columns. Until you orbit, Relief keeps that same frame on the canvas and extrudes the wet cells up from it, in the widget and in fullscreen. `sampleEchoes` plus `buildEchoField` raise wet cells into an opaque heightfield on that same grid, with no extra spread; height follows the n0q color order (greens short, yellow mid, reds tall, purple tallest). Mesh lighting stays on the heightfield only; the ground texture is drawn unshaded. Drag, wheel, zoom buttons, recenter, and fullscreen use the same map pan/zoom as Flat. Shift-drag or right-drag orbits; recenter returns to the pixel-locked view. An empty echo field keeps the ground and shows "No echoes in this view." Without WebGL2 the control stays hidden and the view stays flat.

Until the first frame draws radar pixels, the card says "Loading radar…". If a settle finishes with no radar tile, it says "Radar tiles unavailable".

### Applet

The Radar tab uses `map_viewport` and `compose_viewport`. Radar pixels blend onto the light `213, 227, 236` fill before they cover the basemap, so a dark appearance cannot dim them. The Relief layer samples the raw tiles. The camera starts at zoom 7 with zero pan. Zoom stays from 5 to 11 (fractional while scrolling; tiles use `floor(zoom)` scaled up). Drag pans. Mouse wheel zooms toward the pointer. Trackpad pixel scroll pans; Ctrl plus scroll zooms. Ctrl plus scroll uses the same board-transform gesture path as pan, so `snapshot_transform` scales the last settled snapshot toward the new zoom until a 50 ms settle recomposites. A hint chip under the clock reads “Drag to pan · Ctrl + scroll to zoom” (plus “Right-drag to orbit” in Relief) until the first map gesture. Touchpad pinch reaches no applet: cosmic-comp forwards pinch only through `zwp_pointer_gestures_v1`, which iced (as pinned) does not bind, so Ctrl plus two-finger scroll is the applet's pinch equivalent. Zoom in/out, recenter, expand/restore, and a 2D / 3D mode toggle overlay the map (same idea as the web). An on-map timeline row holds lookback, the scrubber, Now, Play, and speed in both compact and expanded views so the 480×440 popup chrome cannot clip them. Compact view size is 416 by 220; expanded view size follows the monitor-sized popup minus header and tabs. Pan and zoom use a `mouse_area` on the canvas only; empty overlay regions report no hit so gestures reach the map. Tiles are cached by source, zoom, and coordinates as decoded `Arc` images (decode once at fetch). During pan and zoom, only the camera changes; `RadarStage` applies `board_transform` so the last settled snapshot tracks the pointer until a 50 ms settle recomposites at the display pixel ratio. Relief map pan/zoom uses the same affine; orbit repaints the heightfield from cached ground/field between drags; settle and frame changes rebuild ground and echoes. After 50 ms without a gesture (and on frame, place, size, or mode changes), settle fetches the shown offset first, composes, then backfills other offsets without replacing the snapshot when the camera moved. A settle does not show "Loading radar…" over an existing snapshot. Each IEM radar tile is denoised once at 256×256 and kept in an LRU of 512. After a settle, the map prefetches neighbor integer zooms and the next loop frame. Failed tile fetches stay absent so the next settle can retry. Stale fetch tasks merge successful tiles only when their `cache_epoch` still matches the live cache (cache clear or reload bumps `tile_cache_epoch` and drops older absorbs).

Relief mode (session only; default is Flat) paints through `compose_viewport_ground`, `compose_viewport_radar_layer`, and `render_relief` in `coldfront-core`. The ground is basemap or plain fill only; the ZIP pin is a mast drawn above the echo heightfield, in the locked view and while orbited. Radar tiles are already denoised in the cache, then sampled into the same n0q heightfield rules as the web and extruded on that board. Map pan and zoom use the same snapshot transform as Flat; settle rebuilds ground and echoes. Shift-drag or right-drag orbits; left-drag still pans the map. Recenter clears pan and returns to the locked camera. An empty echo field keeps the ground and shows "No echoes in this view." The frame caption adds " · Relief" while 3D is on.

`compose_radar_map` still paints a pale background (`213, 227, 236`), blits basemap and radar tiles, crops around the pin, and resizes to 400 by 260. That path stays for unit and contract tests. The interactive tab does not use it.

Default lookback is one hour: offsets 50, 40, 30, 20, 10, and 0 minutes. Lookback (1h / 2h / 3h) and speed (1× / 2× / 4× of 800 ms → 800, 400, 200) sit on the timeline row. Two- and three-hour lookbacks use ten-minute steps starting at 120 and 180. Closing the popup keeps the choice; an applet restart returns to 1× and 1h. Growing lookback fetches missing offsets in one batch at the current camera; shrinking drops offsets outside the new list. The loop advances only onto frames that already have radar tiles, waits while the next offset is still pending, and skips offsets that returned zero tiles. A top-left clock shows the even-minute scan time for the shown frame in the forecast timezone. The latest frame is requested before the older ones so the tab can show a picture before the loop is full. If a composite exists but every radar tile was missing, the tab says the radar tiles are missing.

The radar loop runs only while the popup is open on the Radar tab, playback is on, and at least two frames with radar tiles are stored. Playback defaults to off until Play. While the Radar tab is open, the applet reads `org.gnome.desktop.interface` `enable-animations` through the Settings portal; disabling animations pauses and never auto-starts (Play still works).

`HttpClient` uses rustls, a 12 second timeout, and the Coldfront User-Agent. `get_bytes` maps HTTP 404 to `NotFound` and other non-success statuses to `Upstream`. Error text does not include the URL.

### IEM layer names

Radar uses MRMS hybrid-scan reflectivity (cleaner than NEXRAD base reflectivity against ground clutter).

- Latest scan: `q2-hsr-900913`
- Older frame: `mrms::lcref-{YYYYMMDDHHMI}` where the stamp is UTC `now - offset`, floored to an even minute (MRMS archive step is 2 minutes). Example at `2026-11-20T05:10:00Z` with offset 55: `mrms::lcref-202611200414`

### Basemap URLs

MapTiler tile path, when a key exists: `https://api.maptiler.com/maps/dataviz-v4-light/256/{z}/{x}/{y}.png?key=...` on the web (or `dataviz-v4-dark` in dark mode). The applet's `maptiler_style` still asks for `basic-v2` / `basic-v2-dark`. The `256/` size matches IEM/OSM mercator indices; MapTiler's bare `{z}/{x}/{y}` path returns 512×512 with different coverage. The web Worker builds that URL from `/api/map/...?v=<tile-version>` plus optional `&dark=1`. The applet builds it in `maptiler_tile_url`. OSM tiles, applet only: `https://tile.openstreetmap.org/{z}/{x}/{y}.png`.

Applet basemap order: environment `MAPTILER_API_KEY`, then cosmic-config key, then OSM if `allow_osm_basemap` is on, otherwise none. Web never calls OpenStreetMap. See [architecture basemap](architecture.md#radar-and-basemap) for the OSM warning.
