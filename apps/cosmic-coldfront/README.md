# cosmic-coldfront

COSMIC panel applet for Coldfront. App id is `io.github.drmaas.CosmicColdfront`. It links `crates/coldfront-core` and does not talk to the web Worker.

The panel button shows a symbolic weather icon. After a successful load it also shows the temperature. The popup has Current, Radar, Hourly, and 10-day tabs. Refresh, Air & allergies, Settings, and Alerts open from the header. Up to three alerts show in the Alerts view.

Settings are a ZIP code or city name, °F or °C, an optional MapTiler key, an optional AirNow key, an optional Atmospore key, and an OpenStreetMap basemap toggle. That toggle defaults to off. Turn it on only on a personal machine. See [Architecture](../../docs/architecture.md#radar-and-basemap) for the basemap order.

The header's Air & allergies view shows AirNow current observations when an AirNow key is set, Open-Meteo air quality, and the Atmospore pollen forecast. Without an AirNow key the Open-Meteo model still shows. Without an Atmospore key the pollen block says a key is needed. Set `AIRNOW_API_KEY` or `ATMOSPORE_API_KEY` in the environment to override the saved key.

The applet fetches a 10-day forecast and displays current conditions, a 24-hour temperature strip, and a selectable 10-day list in the popup tabs.

Strings live in `i18n/en/cosmic_coldfront.ftl`. The desktop file, metainfo, and icon under `resources/` are installed as-is.

## Run

From the repository root, with COSMIC build libraries installed:

```bash
just applet build-release
just applet run
```

Install and uninstall write under `/usr`. Build as yourself, then copy or remove the files without a root rebuild:

```bash
sudo just --justfile apps/cosmic-coldfront/justfile --no-deps install
sudo just --justfile apps/cosmic-coldfront/justfile --no-deps uninstall
```

`install` writes `/usr/bin/cosmic-coldfront` plus the desktop file, metainfo, and icon. Full steps are in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Credits

COSMIC panel applet structure draws from [Tempest](https://github.com/crenshawdev/tempest).
