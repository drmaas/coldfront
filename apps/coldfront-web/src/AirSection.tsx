import {
  AIRNOW_HOME,
  AIR_CATEGORY_LEGEND,
  POLLUTANT_ORDER,
  airHourAnchorHour,
  airHourlyNext24,
  aqiCategory,
  aqiOneliner,
  aqiSwatchRgb,
  roundAqi,
  type AirQuality,
  type AirReading,
} from "../lib/domain";
import type { AirNowCurrent } from "../lib/airNowObservations";
import { aqiShortLabel } from "./aqiShortLabel";

export function AirSection({
  quality,
  unavailable,
  anchorTime,
  showHeading = true,
  labelledBy = "air-heading",
  airNow = null,
  selectedMaxDate = null,
  onSelectMaxDate,
}: {
  quality: AirQuality | null;
  unavailable: boolean;
  anchorTime: string;
  showHeading?: boolean;
  labelledBy?: string;
  airNow?: AirNowCurrent | null;
  /** Day whose AirNow max grid the map is showing. */
  selectedMaxDate?: string | null;
  /** Selects a day's max grid on the map; omitted leaves the list static. */
  onSelectMaxDate?: (date: string) => void;
}) {
  if (!airNow && (unavailable || !quality)) {
    return (
      <section className="air-section" aria-labelledby={labelledBy}>
        {showHeading ? <h2 id="air-heading">Air &amp; allergies</h2> : null}
        <p className="air-unavailable">Air quality is unavailable right now.</p>
        <p className="air-unavailable-note">The weather forecast is unaffected.</p>
      </section>
    );
  }

  const modelReading = quality?.current ?? null;
  const hourly = quality ? airHourlyNext24(quality, anchorTime) : [];
  const hasHourly = hourly.some((row) => roundAqi(row.usAqi) !== null);
  const hasDaily = quality?.daily.some((day) => day.maxAqi !== null) ?? false;
  const hasModel = modelReading !== null || hasHourly || hasDaily;

  return (
    <section className="air-section" aria-labelledby={labelledBy}>
      {showHeading ? <h2 id="air-heading">Air &amp; allergies</h2> : null}
      <div className="air-cards">
        {airNow ? (
          <article className="air-card air-card-airnow" aria-label="AirNow observations">
            <header className="air-card-header">
              <h3 className="air-card-title">AirNow</h3>
              <p className="air-card-meta">{formatObservedLine(airNow)}</p>
            </header>
            <AirCurrentSummary reading={airNow.reading} showGuide />
            <PollutantGrid readings={airNow.reading} hourly={hourly} />
          </article>
        ) : null}
        {hasModel && quality ? (
          <article className="air-card air-card-model" aria-label="Open-Meteo model forecast">
            <header className="air-card-header">
              <h3 className="air-card-title">Open-Meteo</h3>
              <p className="air-card-meta">CAMS model · about 45 km</p>
            </header>
            {modelReading ? (
              <AirCurrentSummary reading={modelReading} showGuide={!airNow} />
            ) : null}
            <PollutantGrid readings={modelReading} hourly={hourly} />
            {hasHourly ? (
              <>
                <h4 className="air-subheading">Next 24 hours forecast</h4>
                <ol
                  className="air-hour-scroll"
                  role="list"
                  tabIndex={0}
                  aria-label="AQI for the next 24 hours"
                >
                  {hourly.map((row) => {
                    const aqi = roundAqi(row.usAqi);
                    const category = aqi === null ? null : aqiCategory(aqi);
                    const swatch = category === null ? null : aqiSwatchRgb(category);
                    return (
                      <li
                        className="air-hour-chip"
                        key={row.time}
                        title={category ?? "No reading"}
                      >
                        <span>{formatHourLabel(row.time, anchorTime)}</span>
                        {aqi === null || category === null || swatch === null ? (
                          <>
                            <span className="air-hour-aqi air-hour-missing" aria-hidden="true">
                              —
                            </span>
                            <span className="air-hour-category" aria-hidden="true">
                              No data
                            </span>
                            <span className="visually-hidden">No reading</span>
                          </>
                        ) : (
                          <>
                            <span className="air-hour-aqi" aria-hidden="true">
                              <span className="air-hour-value">{aqi}</span>
                              <span
                                className="air-swatch air-hour-swatch"
                                style={{ backgroundColor: `rgb(${swatch[0]}, ${swatch[1]}, ${swatch[2]})` }}
                              />
                            </span>
                            <span className="air-hour-category" aria-hidden="true">
                              {aqiShortLabel(category)}
                            </span>
                            <span className="visually-hidden">{`AQI ${aqi}, ${category}`}</span>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ol>
                <p className="air-hour-legend">Categories: {AIR_CATEGORY_LEGEND}</p>
              </>
            ) : null}
            {hasDaily ? (
              <>
                <h4 className="air-subheading">5-day forecast peak</h4>
                <ul className="air-daily">
                  {quality.daily.map((day) => {
                    if (day.maxAqi === null) return null;
                    const category = aqiCategory(day.maxAqi);
                    return (
                      <li key={day.date}>
                        {onSelectMaxDate ? (
                          <button
                            type="button"
                            className="air-daily-day"
                            aria-pressed={selectedMaxDate === day.date}
                            onClick={() => onSelectMaxDate(day.date)}
                          >
                            {formatDayLabel(day.date, anchorTime)} {day.maxAqi} {category}
                          </button>
                        ) : (
                          <>
                            {formatDayLabel(day.date, anchorTime)} {day.maxAqi} {category}
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
          </article>
        ) : null}
      </div>
      <p className="air-attribution">
        {airNow ? (
          <>
            Observations from{" "}
            <a href={AIRNOW_HOME} target="_blank" rel="noreferrer noopener">
              AirNow
            </a>
            . Model and forecast from{" "}
            <a href="https://open-meteo.com/" rel="noreferrer">
              Open-Meteo
            </a>{" "}
            and CAMS.
          </>
        ) : (
          <>
            Air-quality model by{" "}
            <a href="https://open-meteo.com/" rel="noreferrer">
              Open-Meteo
            </a>{" "}
            and CAMS. Preliminary official readings are published by{" "}
            <a href={AIRNOW_HOME} target="_blank" rel="noreferrer noopener">
              AirNow
            </a>
            .
          </>
        )}
      </p>
    </section>
  );
}

function AirCurrentSummary({
  reading,
  showGuide,
}: {
  reading: AirReading;
  showGuide: boolean;
}) {
  const aqi = roundAqi(reading.usAqi);
  if (aqi === null) return null;
  const category = aqiCategory(aqi);
  const [r, g, b] = aqiSwatchRgb(category);
  return (
    <div className="air-current">
      <p className="air-current-main">
        <span className="air-current-value">{aqi}</span>
        <span className="air-current-category">{category}</span>
        <span
          className="air-swatch"
          style={{ backgroundColor: `rgb(${r}, ${g}, ${b})` }}
          aria-hidden="true"
        />
      </p>
      <p className="air-oneliner">{aqiOneliner(category)}</p>
      {showGuide ? (
        <p className="air-guide">
          <a href={`${AIRNOW_HOME}aqi/aqi-basics/`} target="_blank" rel="noreferrer noopener">
            Activity guide ↗
          </a>
        </p>
      ) : null}
    </div>
  );
}

function formatObservedLine(airNow: AirNowCurrent): string {
  const parts = [airNow.reportingArea, airNow.observedLabel].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Observation";
}

function PollutantGrid({
  readings,
  hourly,
}: {
  readings: AirReading | null | undefined;
  hourly: AirReading[];
}) {
  const source = readings ?? hourly[0];
  if (!source) return null;
  return (
    <dl className="air-pollutants">
      {POLLUTANT_ORDER.map((pollutant, index) => {
        const aqi = roundAqi(source.components[index]);
        return (
          <div key={pollutant.id}>
            <dt>{pollutant.label}</dt>
            <dd>{aqi === null ? "—" : `${aqi} ${aqiCategory(aqi)}`}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function formatHourLabel(time: string, anchorTime: string): string {
  if (time === airHourAnchorHour(anchorTime)) return "Now";
  const hour = Number.parseInt(time.slice(11, 13), 10);
  const meridiem = hour >= 12 ? "p" : "a";
  const display = hour % 12 === 0 ? 12 : hour % 12;
  return `${display}${meridiem}`;
}

function formatDayLabel(date: string, anchorTime: string): string {
  if (date === anchorTime.slice(0, 10)) return "Today";
  const parsed = new Date(`${date}T12:00:00`);
  return parsed.toLocaleDateString(undefined, { weekday: "short" });
}
