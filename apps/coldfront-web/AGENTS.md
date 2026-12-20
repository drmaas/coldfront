# AGENTS.md

Rules for `apps/coldfront-web`. Also follow the repository [AGENTS.md](../../AGENTS.md) and [docs/architecture.md](../../docs/architecture.md).

## When to use

Use this file when you edit the site, the Worker, or `lib/`.

## When not to use

Do not add applet UI here. Do not call `coldfront-core` from this package. Keep the TypeScript copy in `lib/domain.ts`.

## Rules

- Put shared parse, unit, label, and tile rules in `lib/domain.ts`. Put route planning in `lib/server/proxy.ts`. Put page behavior in `src/`.
- Do not fetch Zippopotam, Open-Meteo, National Weather Service, or MapTiler from a component. Call `/api/*`.
- IEM radar tiles load in the browser from `iemTileUrl`. Do not proxy them through the Worker unless the architecture file changes too.
- `MAPTILER_API_KEY`, `AIRNOW_API_KEY`, and `ATMOSPORE_API_KEY` stay Worker secrets. `/api/config` returns `basemap` only. Never return a key.
- Do not declare those secrets in `cloudflare.config.ts`. An empty key must still deploy. Do not hardcode `accountId` in `cloudflare.config.ts`; use `CLOUDFLARE_ACCOUNT_ID` (GitHub secret / local `.env` or `.dev.vars`).
- Do not log upstream URLs.
- Accept only `GET` and `HEAD` on `/api/*`.
- Keep cache lifetimes: ZIP and map tiles 86400 seconds, forecast 300, alerts 60, Open-Meteo air quality 1800 (also through the Worker Cache API), AirNow observations up to 3600, AQI frames one Worker Cache API slot per data hour (stale-while-revalidate through `ctx.waitUntil`), config and failed AirNow responses `no-store`. Pollen uses one Worker Cache API slot per rounded coordinate and UTC day, at most 86400 seconds (the Atmospore limit), and its browser `max-age` is the remaining UTC day (min 60). Browser `max-age` for air routes is the remaining UTC hour (min 60).
- `/api/air-frame` reads AirNow's public GRIB2 grids and needs no key. `lib/grib2.ts` supports grid template 3.0 and data representation template 0 only; anything else must throw `Grib2UnsupportedError` so the route degrades. Keep the 6 MB cap and the gzip response (`application/octet-stream` + `Content-Encoding: gzip`). The frame's own header hour is what the caption shows; cache slots follow AirNow's one-hour publication lag, never the raw wall clock. `?pollutant=combined|pm25|ozone|pm10` maps to `current_combined.grib2` and the per-pollutant files; an unknown value is a 400. The pollutant is part of the frame header (version 2, byte 31) and of every cache slot, so layers never cross. `?kind=current|forecast-today|forecast-tomorrow|daily-max` and `?date=YYYY-MM-DD` select AirNow's observed, forecast, or daily-maximum grid; the valid date defaults to today for forecasts and yesterday for the daily max. AirNow stamps forecast and max files with the production day, so `US-{valid date - 1}-ForecastToday.grib2`, `US-{valid date - 1}-ForecastTomorrow.grib2`, and `{YYYY}/{YYYYMMDD}/US-{YYMMDD}-max_combined.grib2` (`lib/airFrameSource.ts`). Forecast and max grids are combined only: a pollutant with a forecast kind is a 400, and an unpublished grid is 404 `grid not published`, not an outage. Keep the kind in the frame header (version 3, byte 32) and in the cache slot with the valid date. Keep the version 1 and 2 readers while the format is new. A failed pollutant falls back to combined with a note; it must not blank a usable layer.
- AQI frames are archived by the `*/10 * * * *` cron in `lib/server/airArchive.ts` into the `AIR_FRAMES` R2 bucket as `frames/combined/{YYYYMMDDHH}` (gzipped frame bytes, immutable), kept for 7 days and pruned in the same run. The cron heads the predicted hour first so a tick for a stored hour reads nothing upstream. `/api/air-frame?hour=` serves one archived hour (400 `hour must be YYYYMMDDHH`, 404 `hour not archived`, one-year immutable cache); `/api/air-frame/hours` lists retained hours. The live route reads the archived newest hour from R2 before the 3 MB grid. Do not archive the per-pollutant grids yet, and do not backfill before the first cron run: AirNow has no hourly history.
- Changing a function that the contract test imports requires the same Rust change and a `fixtures/contract.json` update.
- `OPEN_METEO` in `lib/server/proxy.ts` must keep the same query as `forecast_url` in `coldfront-core`. `fixtures/contract.json` `open_meteo` locks it from both sides.
- `chartPoints` and `rangePlacement` stay mirrored with `chart_points` and `range_placement` in Rust. Change both and the contract fixture together.
- Unit changes read `localStorage` key `coldfront-units`. Do not refetch on °F / °C.
- Theme preference reads `localStorage` key `coldfront-theme` (`light` | `dark` | `system`). Resolve `system` with `prefers-color-scheme` and set `data-theme` on `document.documentElement` to `light` or `dark` only.
- The theme may change the basemap style and the stage fill. It must not change radar or air-quality tile colors. `aqiSwatchRgb`, the per-band `FRAME_ALPHA`, and the IEM radar pixels stay the same in light and dark mode, because both overlays are translucent. Blend overlay pixels onto the light fill (`mapBackgroundCss(false)`) before they cover the map: `flattenOverlayPixels` in `radarTiles.ts` and `FRAME_BASE` in `AirQualityMap.tsx`, plus `flattenFrameEdges` for the semi-transparent rim the AQI upscale leaves at the edge of coverage. Clear pixels stay transparent. Do not send the theme into overlay painting, and do not flatten the tiles that Relief samples.
- Show at most three alerts. An empty list shows "No active alerts".
- Flat radar stays a 2D canvas. Relief is an optional WebGL2 view of the same frames (`RadarRelief` + `sampleEchoes`). Pan, zoom, recenter, and fullscreen stay shared with Flat. Zoom stays from 5 to 11. Default loop is twelve frames at 750 ms (1h). Timeline lookback (1h / 2h / 3h) and speed next to Play (1× / 2× / 4×) are session-only; reload resets them. Playback starts paused (`initialRadarPlaying`); reduced motion pauses via `playingAfterMotionChange` and never auto-starts; Play stays available. Gestures use `board_transform` until a 50 ms settle; `zoom`/`pan` React state updates only on settle. Tile denoise runs at most four jobs with shown layer first and skips work while gesturing (`setRadarTileGesturing`). Growing lookback fetches new frame tiles before playback steps onto them. The map clock follows the shown frame’s even-minute instant. Do not add three.js.
- Weather and Air quality share one session map camera (`mapCamera` in `App`): pan/zoom survive tab switches. A place/ZIP change resets to zoom 6 and pan 0. Radar playback state does not transfer to the air tab. Air playback loops only the archived hours, starts paused, and hides Play and speed under two archived hours.
- Worker binding types are generated from `cloudflare.config.ts` into `.cloudflare/types/index.d.ts` by `pnpm exec cf workers types --include-runtime false` (and by dev/build). `.cloudflare/` is gitignored; do not commit it.
- Keep `pnpm-workspace.yaml` `allowBuilds` for `esbuild` and `workerd`. pnpm 12 blocks those install scripts otherwise.

## Commands

From this directory:

```bash
pnpm test
pnpm run lint
pnpm run typecheck
pnpm run build
```

From the repository root, `just check` includes those steps.

## Failures

- Non-`/api` requests that reach the Worker return 404. Assets still serve the single-page app.
- Bad ZIP paths return 400 plain text.
- Missing coordinates return 400.
- Tile zoom above 18, or x or y out of range, returns 400.
- Missing MapTiler key on `/api/map/...` returns 404 `basemap unavailable`.
- `/api/map/...` requires a same-site `Origin` or `Referer` (production host `coldfront.fyi` plus the request host). Others get 403 without calling MapTiler. See `lib/server/mapTileGuard.ts`.
- `/api/map/...` is rate limited per client IP (`MAP_TILE_RATE_LIMITER` binding in `cloudflare.config.ts` in production; in-isolate fallback when the binding is absent).
- Upstream network failure returns 502 `upstream failed`.
- A non-OK alerts response becomes `[]` in `loadForecast`. A forecast failure rejects the page. Alerts JSON that throws in `parseAlerts` also rejects the page.
- A non-OK air-quality response or parse failure sets `airUnavailable` in `loadForecastForPlace` and does not reject the page.
- A missing or failed AirNow observation (`/api/air-now`) keeps the Open-Meteo current reading and does not set `airUnavailable`. A usable observation sets the headline AQI from AirNow and stores it in `airNow`; `air` stays the Open-Meteo model (current, hourly, and daily peaks). The air tab shows two source-labeled cards: AirNow current and its pollutants, then Open-Meteo model current, all pollutants, hourly, and 5-day peaks. Hourly and daily peaks stay on Open-Meteo. `lib/airNowObservations.ts` re-exports the shared parser from `lib/domain.ts`.
- `/api/air-stations` needs `AIRNOW_API_KEY` and spends AirNow quota (about 500 requests/hour/key). Query one viewport box per request, keep one Worker Cache API slot per box and UTC hour, and never request per frame or animation step. Trim to name, state, country, latitude, longitude, AQI, parameter, and observed time; never return the key or the upstream URL. A box wider than 80° longitude or 45° latitude is a 400. Without a key the heatmap keeps working and the marker layer stays hidden; a failed request must not blank the layer.
- `/api/air-frame`, `/api/air-now`, `/api/air-stations`, and `/api/pollen` require a same-site `Origin` or `Referer`, the same gate as `/api/map/...`, and share the map-tile per-IP rate limit. Without `AIRNOW_API_KEY`, `/api/air-now` returns 404 and never calls AirNow; `/api/air-frame` keeps working because the GRIB2 file is public.
- `/api/pollen` needs `ATMOSPORE_API_KEY` (100 calls a day on the free plan). Cache one body per rounded coordinate and UTC day for at most 24 hours, never serve yesterday's day slot, and never return the key or the upstream URL. Send the key as an `x-api-key` fetch header only. The panel shows the four Atmospore bands and must keep the visible link to `atmospore.com`. Pollen loads with the forecast page, so the tab is filled before the user opens it and never shows `Unavailable` for a pending request. A 429 shows `Daily pollen limit reached.` with the 00:00 UTC reset; any other failure shows `Pollen forecast is unavailable right now.`. Weather and air quality keep working in both cases. Pollen bands, labels, advice, swatches, and the Atmospore parse are shared with `coldfront-core`; change both and `fixtures/contract.json` together.

## Example

Good: add a forecast field in `lib/domain.ts`, mirror it in `coldfront-core`, and extend the contract fixture.

Bad: format a new temperature only inside `App.tsx`.
