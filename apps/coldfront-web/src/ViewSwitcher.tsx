import { useRef, type KeyboardEvent } from "react";
import {
  aqiSwatchRgb,
  pollenBandLabel,
  pollenSwatchRgb,
  type AqiCategoryName,
  type PollenBand,
} from "../lib/domain";
import type { PollenStatus } from "../lib/pollen";
import { WeatherIcon } from "./icons";

export type ForecastView = "weather" | "air" | "allergies";

const VIEW_ORDER: ForecastView[] = ["weather", "air", "allergies"];

export const FORECAST_TAB_WEATHER_ID = "forecast-tab-weather";
export const FORECAST_TAB_AIR_ID = "forecast-tab-air";
export const FORECAST_TAB_ALLERGIES_ID = "forecast-tab-allergies";
export const FORECAST_PANEL_WEATHER_ID = "forecast-panel-weather";
export const FORECAST_PANEL_AIR_ID = "forecast-panel-air";
export const FORECAST_PANEL_ALLERGIES_ID = "forecast-panel-allergies";

export function nextForecastView(view: ForecastView, key: string): ForecastView | null {
  if (key === "Home") return "weather";
  if (key === "End") return "allergies";
  if (key === "ArrowRight" || key === "ArrowLeft") {
    const step = key === "ArrowRight" ? 1 : -1;
    return VIEW_ORDER[(VIEW_ORDER.indexOf(view) + step + VIEW_ORDER.length) % VIEW_ORDER.length];
  }
  return null;
}

const POLLEN_TAB_DETAIL: Record<PollenStatus, string> = {
  idle: "—",
  loading: "Loading…",
  ready: "—",
  error: "Unavailable",
  quota: "Daily limit reached",
};

/** Tab summary. A band is only missing after a load, never before it. */
function pollenTabDetail(band: PollenBand | null, status: PollenStatus): string {
  return band ? pollenBandLabel(band) : POLLEN_TAB_DETAIL[status];
}

export function ViewSwitcher({
  view,
  onView,
  weather,
  air,
  pollen,
}: {
  view: ForecastView;
  onView: (view: ForecastView) => void;
  weather: { icon: string; temperature: number; condition: string };
  air: { aqi: number | null; category: AqiCategoryName | null };
  pollen: { band: PollenBand | null; status: PollenStatus };
}) {
  const tabRefs = useRef<Record<ForecastView, HTMLButtonElement | null>>({
    weather: null,
    air: null,
    allergies: null,
  });
  const airSwatch = air.category ? aqiSwatchRgb(air.category) : null;
  const pollenSwatch = pollen.band ? pollenSwatchRgb(pollen.band) : null;

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: ForecastView) {
    const next = nextForecastView(current, event.key);
    if (!next) return;
    event.preventDefault();
    onView(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="view-switcher" role="tablist" aria-label="Forecast view">
      <button
        ref={(node) => {
          tabRefs.current.weather = node;
        }}
        id={FORECAST_TAB_WEATHER_ID}
        type="button"
        role="tab"
        aria-selected={view === "weather"}
        aria-controls={FORECAST_PANEL_WEATHER_ID}
        tabIndex={view === "weather" ? 0 : -1}
        className="view-tab"
        onClick={() => onView("weather")}
        onKeyDown={(event) => handleKeyDown(event, "weather")}
      >
        <WeatherIcon name={weather.icon} />
        <span className="view-tab-text">
          <span className="view-tab-title">Weather</span>
          <span className="view-tab-detail">
            {weather.temperature}° · {weather.condition}
          </span>
        </span>
      </button>
      <button
        ref={(node) => {
          tabRefs.current.air = node;
        }}
        id={FORECAST_TAB_AIR_ID}
        type="button"
        role="tab"
        aria-selected={view === "air"}
        aria-controls={FORECAST_PANEL_AIR_ID}
        tabIndex={view === "air" ? 0 : -1}
        className="view-tab"
        onClick={() => onView("air")}
        onKeyDown={(event) => handleKeyDown(event, "air")}
      >
        <span className="view-tab-air-mark">
          <span className="view-tab-aqi">{air.aqi ?? "—"}</span>
          {airSwatch ? (
            <span
              className="air-swatch view-tab-swatch"
              style={{ backgroundColor: `rgb(${airSwatch[0]}, ${airSwatch[1]}, ${airSwatch[2]})` }}
              aria-hidden="true"
            />
          ) : null}
        </span>
        <span className="view-tab-text">
          <span className="view-tab-title">Air quality</span>
          <span className="view-tab-detail">{air.category ?? "Unavailable"}</span>
        </span>
      </button>
      <button
        ref={(node) => {
          tabRefs.current.allergies = node;
        }}
        id={FORECAST_TAB_ALLERGIES_ID}
        type="button"
        role="tab"
        aria-selected={view === "allergies"}
        aria-controls={FORECAST_PANEL_ALLERGIES_ID}
        tabIndex={view === "allergies" ? 0 : -1}
        className="view-tab"
        onClick={() => onView("allergies")}
        onKeyDown={(event) => handleKeyDown(event, "allergies")}
      >
        <span className="view-tab-air-mark">
          {pollenSwatch ? (
            <span
              className="air-swatch view-tab-swatch"
              style={{
                backgroundColor: `rgb(${pollenSwatch[0]}, ${pollenSwatch[1]}, ${pollenSwatch[2]})`,
              }}
              aria-hidden="true"
            />
          ) : (
            <span className="view-tab-aqi">—</span>
          )}
        </span>
        <span className="view-tab-text">
          <span className="view-tab-title">Allergies</span>
          <span className="view-tab-detail">{pollenTabDetail(pollen.band, pollen.status)}</span>
        </span>
      </button>
    </div>
  );
}
