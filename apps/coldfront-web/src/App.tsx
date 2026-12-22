import { useEffect, useMemo, useState } from "react";
import {
  alertStartTime,
  aqiCategory,
  chartPoints,
  currentDisplayCondition,
  dayHeaderLabel,
  dayListLabel,
  daytimeDisplayCondition,
  daytimeSummary,
  daytimeWindDirectionDegrees,
  formatAlertTime,
  formatHourWindStrip,
  displayIconForCondition,
  displayTemperature,
  formatAsOf,
  formatClockTime,
  formatPrecipAmountMm,
  formatWindReadout,
  hourDisplayCondition,
  hourLabel,
  nighttimeSummary,
  nextHours,
  pollenWorstBand,
  rangePlacement,
  roundAqi,
  type Day,
  type Forecast,
  type Place,
} from "../lib/domain";
import { loadForecastByZip, loadForecastForPlace, type ForecastBundle } from "../lib/forecastLoad";
import { AirQualityMap } from "./AirQualityMap";
import { AirSection } from "./AirSection";
import { AllergiesSection } from "./AllergiesSection";
import {
  loadPollenForecast,
  PollenQuotaError,
  type PollenForecast,
  type PollenStatus,
} from "../lib/pollen";
import { parseRoutePath, placeFromCoordinates, type RouteTarget } from "../lib/location";
import {
  FORECAST_DAY_DETAILS_ID,
  dayRowButtonA11y,
  dayWindSpanProps,
} from "./forecastDayA11y";
import { ColdFront, PrecipDrop, WeatherIcon, WindVane, Wordmark } from "./icons";
import { LocationSearch } from "./LocationSearch";
import { resetMapCamera } from "./mapCamera";
import { RadarMap } from "./RadarMap";
import { readStoredPlace, writeStoredPlace } from "./locationStorage";
import type { Camera } from "./radarCamera";
import {
  FORECAST_PANEL_AIR_ID,
  FORECAST_PANEL_ALLERGIES_ID,
  FORECAST_PANEL_WEATHER_ID,
  FORECAST_TAB_AIR_ID,
  FORECAST_TAB_ALLERGIES_ID,
  FORECAST_TAB_WEATHER_ID,
  ViewSwitcher,
  type ForecastView,
} from "./ViewSwitcher";
import {
  applyResolvedTheme,
  readThemePreference,
  resolveTheme,
  writeThemePreference,
  type ThemePreference,
} from "./theme";

type Units = "F" | "C";

export function App() {
  const path = usePath();
  const [units, setUnits] = useUnits();
  const [theme, setTheme, colorScheme] = useTheme();
  const route = useMemo(() => parseRoutePath(path), [path]);
  return (
    <>
      {route.kind === "home" ? (
        <Landing theme={theme} onTheme={setTheme} />
      ) : (
        <ForecastPage
          route={route}
          units={units}
          onUnits={setUnits}
          theme={theme}
          onTheme={setTheme}
          colorScheme={colorScheme}
        />
      )}
      <footer className="site-footer">
        Forecast data by Open-Meteo. Air-quality model by Open-Meteo and CAMS. Official US readings are on AirNow.
        Pollen forecast by Atmospore. Radar tiles by Iowa Environmental Mesonet, NOAA NEXRAD. Alerts by the
        National Weather Service. MapTiler basemap when a key is configured.
      </footer>
    </>
  );
}

function Landing({ theme, onTheme }: { theme: ThemePreference; onTheme: (theme: ThemePreference) => void }) {
  const [error, setError] = useState("");
  return (
    <main className="landing">
      <div className="landing-theme">
        <ThemeToggle theme={theme} onTheme={onTheme} />
      </div>
      <Wordmark />
      <LocationSearch
        className="landing-form"
        inputClassName="hero-zip"
        placeholder="ZIP or city"
        submitLabel="Get forecast"
        error={error}
        onNavigate={go}
        onError={setError}
      />
      <p className="subtitle">
        Current conditions, the next 24 hours, and a 10-day forecast from Open-Meteo, with live NEXRAD radar and active
        NWS alerts.
      </p>
    </main>
  );
}

function ForecastPage({
  route,
  units,
  onUnits,
  theme,
  onTheme,
  colorScheme,
}: {
  route: Exclude<RouteTarget, { kind: "home" }>;
  units: Units;
  onUnits: (units: Units) => void;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  colorScheme: "light" | "dark";
}) {
  const initialDraft = route.kind === "zip" ? route.zip : "";
  const [draft, setDraft] = useState(initialDraft);
  const [data, setData] = useState<ForecastBundle | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setDraft(route.kind === "zip" ? route.zip : "");
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void resolveForecastRoute(route, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          writeStoredPlace(next.place);
          setData(next);
          setLoading(false);
        }
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setData(null);
        setLoading(false);
        setError(reason instanceof Error ? reason.message : "Could not load the forecast.");
      });
    return () => controller.abort();
  }, [route]);

  return (
    <main className="forecast-page">
      <header className="topbar">
        <a className="brand" href="/" onClick={link("/")}>
          <Wordmark />
        </a>
        <LocationSearch
          className="zip-form location-topbar"
          initialValue={draft}
          submitLabel="Go"
          onNavigate={go}
          onError={setError}
        />
        <div className="units" role="group" aria-label="Temperature units">
          <button type="button" className={units === "F" ? "on" : ""} onClick={() => onUnits("F")}>
            °F
          </button>
          <button type="button" className={units === "C" ? "on" : ""} onClick={() => onUnits("C")}>
            °C
          </button>
        </div>
        <ThemeToggle theme={theme} onTheme={onTheme} />
      </header>
      {loading && <p className="status">Loading forecast…</p>}
      {error && !loading && <p className="status error">{error}</p>}
      {data && !loading && (
        <ForecastBody data={data} units={units} dark={colorScheme === "dark"} />
      )}
    </main>
  );
}

function ForecastBody({
  data,
  units,
  dark,
}: {
  data: ForecastBundle;
  units: Units;
  dark: boolean;
}) {
  const fahrenheit = units === "F";
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [airMaxDate, setAirMaxDate] = useState<string | null>(null);
  const [view, setView] = useState<ForecastView>("weather");
  const [mapCamera, setMapCamera] = useState<Camera>(resetMapCamera);
  const [pollen, setPollen] = useState<PollenForecast | null>(null);
  const [pollenStatus, setPollenStatus] = useState<PollenStatus>("loading");
  const { forecast, place } = data;
  const [cameraPlaceKey, setCameraPlaceKey] = useState(
    () => `${place.latitude},${place.longitude}`,
  );
  const nextCameraPlaceKey = `${place.latitude},${place.longitude}`;
  // Reset during render so the mounted map seeds the default camera, not the
  // previous ZIP's pan/zoom (useEffect would be one frame late).
  if (nextCameraPlaceKey !== cameraPlaceKey) {
    setCameraPlaceKey(nextCameraPlaceKey);
    setMapCamera(resetMapCamera());
    setPollen(null);
    setPollenStatus("loading");
  }
  useEffect(() => setSelectedDay(null), [forecast.current.time]);
  // Pollen loads with the page, so the tab is ready when the user opens it.
  useEffect(() => {
    const controller = new AbortController();
    setPollenStatus("loading");
    void loadPollenForecast(place.latitude, place.longitude, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setPollen(next);
        setPollenStatus("ready");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setPollenStatus(reason instanceof PollenQuotaError ? "quota" : "error");
      });
    return () => controller.abort();
  }, [place.latitude, place.longitude]);
  const hours = useMemo(() => nextHours(forecast, 24), [forecast]);
  const today = forecast.current.time.slice(0, 10);
  const temps = hours.map((hour) => displayTemperature(hour.temperatureC, fahrenheit));
  const points = chartPoints(temps, 64, 64);
  const chartWidth = Math.max(hours.length, 1) * 64;
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ");
  const lows = data.forecast.daily.map((day) => displayTemperature(day.tempMinC, fahrenheit));
  const highs = data.forecast.daily.map((day) => displayTemperature(day.tempMaxC, fahrenheit));
  const scaleMin = Math.min(...lows);
  const scaleMax = Math.max(...highs);
  const current = forecast.current;
  const todayDay = forecast.daily[0];
  const condition = currentDisplayCondition(forecast);
  const currentIcon = displayIconForCondition(condition, current.isDay);
  let windDirection = current.windDirectionDeg;
  if (windDirection === null) {
    for (const hour of forecast.hourly) {
      if (hour.time <= current.time && hour.windDirectionDeg !== null) {
        windDirection = hour.windDirectionDeg;
      }
    }
  }
  const placeLine = formatPlaceLine(place);
  const airAqi = roundAqi(data.airNow?.reading.usAqi ?? data.air?.current?.usAqi ?? null);
  const airCategory = airAqi === null ? null : aqiCategory(airAqi);
  const pollenToday = pollen?.days[0] ?? null;
  const pollenBandToday = pollenToday
    ? pollenWorstBand(pollenToday.readings.map((reading) => reading.band))
    : null;

  return (
    <>
      <p className="place">{placeLine}</p>
      <ViewSwitcher
        view={view}
        onView={setView}
        weather={{
          icon: currentIcon,
          temperature: displayTemperature(current.temperatureC, fahrenheit),
          condition: condition.label,
        }}
        air={{ aqi: airAqi, category: airCategory }}
        pollen={{ band: pollenBandToday, status: pollenStatus }}
      />
      <div className="forecast-grid">
        {view === "weather" ? (
          <section
            className="conditions"
            id={FORECAST_PANEL_WEATHER_ID}
            role="tabpanel"
            aria-labelledby={FORECAST_TAB_WEATHER_ID}
          >
            <div className="now">
              <WeatherIcon name={currentIcon} />
              <p className="temp">
                {displayTemperature(current.temperatureC, fahrenheit)}
                <span>°</span>
              </p>
              <p className="condition">{condition.label}</p>
            </div>
            <ul className="facts">
              <li>Feels like {displayTemperature(current.apparentC, fahrenheit)}°</li>
              <li>
                High {todayDay ? displayTemperature(todayDay.tempMaxC, fahrenheit) : "–"}° · Low{" "}
                {todayDay ? displayTemperature(todayDay.tempMinC, fahrenheit) : "–"}°
              </li>
              <li className="wind-line">
                Wind{" "}
                {windDirection !== null ? <WindVane directionFromDegrees={windDirection} /> : null}
                {formatWindReadout(current.windKmh, windDirection, fahrenheit)}
              </li>
              <li>Humidity {current.humidity}%</li>
            </ul>
            <p className="as-of">As of {formatAsOf(current.time)}</p>
            {data.alerts.length === 0 ? (
              <p className="alerts-empty">No active alerts</p>
            ) : (
              <ul className="alerts">
                {data.alerts.slice(0, 3).map((alert) => {
                  const meta = [alert.severity, alert.urgency].filter(Boolean).join(" · ");
                  const starts = alertStartTime(alert.onset, alert.headline);
                  const ends = formatAlertTime(alert.ends);
                  const sender = alert.senderName.trim();
                  const footer = [
                    starts ? `Starts ${starts}` : "",
                    ends ? `Ends ${ends}` : "",
                    sender ? `Issued by ${sender}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  const hasDetails = Boolean(alert.description || alert.instruction || footer);
                  return (
                    <li key={alert.id || alert.headline || alert.event}>
                      <strong>{alert.event}</strong>
                      {meta ? <span className="alert-meta">{meta}</span> : null}
                      {alert.headline ? <span>{alert.headline}</span> : null}
                      {hasDetails ? (
                        <details className="alert-details">
                          <summary>Full details</summary>
                          {alert.description ? <p className="alert-detail">{alert.description}</p> : null}
                          {alert.instruction ? (
                            <p className="alert-detail alert-instruction">{alert.instruction}</p>
                          ) : null}
                          {footer ? <span className="alert-meta">{footer}</span> : null}
                        </details>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            <ColdFront className="divider" />
            <h2>Next 24 hours</h2>
            <div className="hour-scroll">
              <div className="hour-strip" style={{ width: chartWidth }}>
                <div className="hour-row">
                  {hours.map((hour, index) => {
                    const info = hourDisplayCondition(hour);
                    const pop = hour.precipProbability;
                    return (
                      <div className="hour" key={hour.time}>
                        <WeatherIcon name={displayIconForCondition(info, hour.isDay)} />
                        <span className="hour-temp">{temps[index]}°</span>
                        {pop !== null ? (
                          <span className={`hour-pop${pop <= 5 ? " hour-pop-low" : ""}`}>
                            <PrecipDrop conditionIcon={info.icon} />
                            {pop}%
                          </span>
                        ) : (
                          <span className="hour-pop hour-pop-empty" aria-hidden="true" />
                        )}
                        <span className="hour-wind">
                          {hour.windDirectionDeg !== null ? (
                            <WindVane directionFromDegrees={hour.windDirectionDeg} />
                          ) : null}
                          {formatHourWindStrip(hour.windKmh, hour.windDirectionDeg, fahrenheit)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <svg className="hour-chart" viewBox={`0 0 ${chartWidth} 64`} role="img" aria-label="Hourly temperature">
                  <path d={path} fill="none" stroke="var(--chart)" strokeWidth="2" />
                  {points.map((point) => (
                    <circle key={`${point.x}-${point.y}`} cx={point.x} cy={point.y} r="2.5" fill="var(--chart)" />
                  ))}
                </svg>
                <div className="hour-row labels">
                  {hours.map((hour, index) => (
                    <span key={hour.time}>{hourLabel(hour.time, index === 0)}</span>
                  ))}
                </div>
              </div>
            </div>
            <ColdFront className="divider" />
            <h2>10-day forecast</h2>
            <ol className="days" aria-label="10-day forecast">
              {forecast.daily.map((day, index) => {
                const info = daytimeDisplayCondition(forecast, day.date);
                const low = displayTemperature(day.tempMinC, fahrenheit);
                const high = displayTemperature(day.tempMaxC, fahrenheit);
                const bar = rangePlacement(low, high, scaleMin, scaleMax);
                const selected = selectedDay === index;
                const listLabel = dayListLabel(day.date, today);
                const dayWindDir = daytimeWindDirectionDegrees(forecast, day.date);
                const dayWindKmh = day.windMaxKmh ?? 0;
                return (
                  <li key={day.date}>
                    <button
                      type="button"
                      className={`day-row${selected ? " selected" : ""}`}
                      onClick={() => setSelectedDay((current) => (current === index ? null : index))}
                      {...dayRowButtonA11y(selected)}
                    >
                      <span className="day-name">{listLabel}</span>
                      <WeatherIcon name={displayIconForCondition(info, true)} />
                      <span className="day-desc">{info.label}</span>
                      <span className="pop">
                        <PrecipDrop conditionIcon={info.icon} />
                        {day.precipProbability}%
                      </span>
                      <span {...dayWindSpanProps("full")}>
                        {dayWindDir !== null ? <WindVane directionFromDegrees={dayWindDir} /> : null}
                        {day.windMaxKmh !== null
                          ? formatWindReadout(dayWindKmh, dayWindDir, fahrenheit)
                          : "–"}
                      </span>
                      <span {...dayWindSpanProps("compact")}>
                        {dayWindDir !== null ? <WindVane directionFromDegrees={dayWindDir} /> : null}
                        {day.windMaxKmh !== null
                          ? formatHourWindStrip(dayWindKmh, dayWindDir, fahrenheit)
                          : "–"}
                      </span>
                      <span className="day-temp">{low}°</span>
                      <span className="range">
                        <span style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
                      </span>
                      <span className="day-temp high">{high}°</span>
                    </button>
                    {selected ? (
                      <DayDetails
                        forecast={forecast}
                        day={day}
                        dayTitle={dayHeaderLabel(day.date, today)}
                        fahrenheit={fahrenheit}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </section>
        ) : view === "air" ? (
          <section
            className="air-panel"
            id={FORECAST_PANEL_AIR_ID}
            role="tabpanel"
            aria-labelledby={FORECAST_TAB_AIR_ID}
          >
            <AirSection
              quality={data.air}
              unavailable={data.airUnavailable}
              anchorTime={forecast.current.time}
              showHeading={false}
              labelledBy={FORECAST_TAB_AIR_ID}
              airNow={data.airNow}
              selectedMaxDate={airMaxDate}
              onSelectMaxDate={setAirMaxDate}
            />
          </section>
        ) : (
          <section
            className="allergies-panel"
            id={FORECAST_PANEL_ALLERGIES_ID}
            role="tabpanel"
            aria-labelledby={FORECAST_TAB_ALLERGIES_ID}
          >
            <AllergiesSection
              forecast={pollen}
              status={pollenStatus}
              placeLabel={placeLine}
              today={forecast.current.time.slice(0, 10)}
              airCategory={airCategory}
              airUnavailable={data.airUnavailable}
            />
          </section>
        )}
        {view === "weather" ? (
          <RadarMap
            latitude={place.latitude}
            longitude={place.longitude}
            basemap={data.basemap}
            dark={dark}
            timeZone={data.forecast.timezone}
            camera={mapCamera}
            onCameraSettle={setMapCamera}
          />
        ) : view === "air" ? (
          <AirQualityMap
            latitude={place.latitude}
            longitude={place.longitude}
            basemap={data.basemap}
            dark={dark}
            camera={mapCamera}
            onCameraSettle={setMapCamera}
            maxDate={airMaxDate}
          />
        ) : null}
      </div>
    </>
  );
}

function formatPlaceLine(place: Place): string {
  const name = [place.city, place.stateAbbreviation].filter(Boolean).join(", ");
  if (name && place.zip) return `${name} ${place.zip}`;
  if (name) return name;
  if (place.zip) return place.zip;
  return `${place.latitude.toFixed(4)}, ${place.longitude.toFixed(4)}`;
}

function DayDetails({
  forecast,
  day,
  dayTitle,
  fahrenheit,
}: {
  forecast: Forecast;
  day: Day;
  dayTitle: string;
  fahrenheit: boolean;
}) {
  const info = daytimeDisplayCondition(forecast, day.date);
  const daySummary = daytimeSummary(forecast, day.date, fahrenheit);
  const nightSummary = nighttimeSummary(forecast, day.date, fahrenheit);
  const rows: Array<{ label: string; value: string }> = [
    { label: "Conditions", value: info.label },
    { label: "Day", value: daySummary },
    { label: "Night", value: nightSummary },
    { label: "Precip chance", value: `${day.precipProbability}%` },
  ];
  if (day.precipSumMm !== null && day.precipSumMm > 0) {
    rows.push({ label: "Precip amount", value: formatPrecipAmountMm(day.precipSumMm, fahrenheit) });
  }
  const detailWindDir = daytimeWindDirectionDegrees(forecast, day.date);
  if (day.sunrise) {
    const formatted = formatClockTime(day.sunrise);
    if (formatted) rows.push({ label: "Sunrise", value: formatted });
  }
  if (day.sunset) {
    const formatted = formatClockTime(day.sunset);
    if (formatted) rows.push({ label: "Sunset", value: formatted });
  }
  if (day.humidityMean !== null) {
    rows.push({ label: "Humidity", value: `${day.humidityMean}%` });
  }
  return (
    <section className="day-details" id={FORECAST_DAY_DETAILS_ID} aria-live="polite">
      <h3>{dayTitle}</h3>
      <dl className="day-detail-grid">
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
        {day.windMaxKmh !== null ? (
          <div>
            <dt>Max wind</dt>
            <dd className="wind-line">
              {detailWindDir !== null ? <WindVane directionFromDegrees={detailWindDir} /> : null}
              {formatWindReadout(day.windMaxKmh, detailWindDir, fahrenheit)}
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

async function resolveForecastRoute(
  route: Exclude<RouteTarget, { kind: "home" }>,
  signal: AbortSignal,
): Promise<ForecastBundle> {
  if (route.kind === "zip") {
    return loadForecastByZip(route.zip, signal);
  }
  const stored = readStoredPlace(route.latitude, route.longitude);
  const place = placeFromCoordinates(route.latitude, route.longitude, stored);
  return loadForecastForPlace(place, signal);
}

function usePath(): string {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function useUnits(): [Units, (units: Units) => void] {
  const [units, setUnits] = useState<Units>(() => (window.localStorage.getItem("coldfront-units") === "C" ? "C" : "F"));
  useEffect(() => {
    window.localStorage.setItem("coldfront-units", units);
  }, [units]);
  return [units, setUnits];
}

function useTheme(): [ThemePreference, (theme: ThemePreference) => void, "light" | "dark"] {
  const [theme, setTheme] = useState<ThemePreference>(() => readThemePreference());
  const [colorScheme, setColorScheme] = useState<"light" | "dark">(() =>
    resolveTheme(readThemePreference()),
  );
  useEffect(() => {
    writeThemePreference(theme);
    const sync = () => {
      const next = resolveTheme(theme);
      setColorScheme(next);
      applyResolvedTheme(next);
    };
    sync();
    if (theme !== "system") return undefined;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [theme]);
  return [theme, setTheme, colorScheme];
}

function ThemeToggle({ theme, onTheme }: { theme: ThemePreference; onTheme: (theme: ThemePreference) => void }) {
  return (
    <div className="segmented" role="group" aria-label="Color theme">
      <button type="button" className={theme === "light" ? "on" : ""} onClick={() => onTheme("light")}>
        Light
      </button>
      <button type="button" className={theme === "dark" ? "on" : ""} onClick={() => onTheme("dark")}>
        Dark
      </button>
      <button type="button" className={theme === "system" ? "on" : ""} onClick={() => onTheme("system")}>
        Auto
      </button>
    </div>
  );
}

function go(path: string) {
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function link(path: string) {
  return (event: { preventDefault: () => void }) => {
    event.preventDefault();
    go(path);
  };
}