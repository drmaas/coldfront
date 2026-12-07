import { useRef, type KeyboardEvent } from "react";
import { aqiSwatchRgb, type AqiCategoryName } from "../lib/domain";
import { WeatherIcon } from "./icons";

export type ForecastView = "weather" | "air";

export const FORECAST_TAB_WEATHER_ID = "forecast-tab-weather";
export const FORECAST_TAB_AIR_ID = "forecast-tab-air";
export const FORECAST_PANEL_WEATHER_ID = "forecast-panel-weather";
export const FORECAST_PANEL_AIR_ID = "forecast-panel-air";

export function nextForecastView(view: ForecastView, key: string): ForecastView | null {
  if (key === "Home") return "weather";
  if (key === "End") return "air";
  if (key === "ArrowRight") return view === "weather" ? "air" : "weather";
  if (key === "ArrowLeft") return view === "air" ? "weather" : "air";
  return null;
}

export function ViewSwitcher({
  view,
  onView,
  weather,
  air,
}: {
  view: ForecastView;
  onView: (view: ForecastView) => void;
  weather: { icon: string; temperature: number; condition: string };
  air: { aqi: number | null; category: AqiCategoryName | null };
}) {
  const tabRefs = useRef<Record<ForecastView, HTMLButtonElement | null>>({
    weather: null,
    air: null,
  });
  const airSwatch = air.category ? aqiSwatchRgb(air.category) : null;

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
    </div>
  );
}
