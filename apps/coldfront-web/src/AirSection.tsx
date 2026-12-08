import {
  AIRNOW_HOME,
  AIR_CATEGORY_LEGEND,
  POLLUTANT_ORDER,
  airHourAnchorHour,
  airHourlyNext24,
  aqiCategory,
  aqiOneliner,
  aqiSwatchRgb,
  dominantPollutant,
  roundAqi,
  type AirQuality,
  type AirReading,
} from "../lib/domain";
import type { AirNowMeta } from "../lib/forecastLoad";
import { aqiShortLabel } from "./aqiShortLabel";

export function AirSection({
  quality,
  unavailable,
  anchorTime,
  showHeading = true,
  labelledBy = "air-heading",
  airNowMeta = null,
  selectedMaxDate = null,
  onSelectMaxDate,
}: {
  quality: AirQuality | null;
  unavailable: boolean;
  anchorTime: string;
  showHeading?: boolean;
  labelledBy?: string;
  airNowMeta?: AirNowMeta | null;
  /** Day whose AirNow max grid the map is showing. */
  selectedMaxDate?: string | null;
  /** Selects a day's max grid on the map; omitted leaves the list static. */
  onSelectMaxDate?: (date: string) => void;
}) {
  if (unavailable || !quality) {
    return (
      <section className="air-section" aria-labelledby={labelledBy}>
        {showHeading ? <h2 id="air-heading">Air &amp; allergies</h2> : null}
        <p className="air-unavailable">Air quality is unavailable right now.</p>
        <p className="air-unavailable-note">The weather forecast is unaffected.</p>
      </section>
    );
  }

  const current = quality.current;
  const currentAqi = current ? roundAqi(current.usAqi) : null;
  const hourly = airHourlyNext24(quality, anchorTime);
  const hasHourly = hourly.some((row) => roundAqi(row.usAqi) !== null);

  return (
    <section className="air-section" aria-labelledby={labelledBy}>
      {showHeading ? <h2 id="air-heading">Air &amp; allergies</h2> : null}
      {current && currentAqi !== null ? (
        <AirCurrentBlock reading={current} aqi={currentAqi} airNowMeta={airNowMeta} />
      ) : null}
      <PollutantGrid readings={current} hourly={hourly} />
      {hasHourly ? (
        <>
          <h3 className="air-subheading">Next 24 hours</h3>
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
      {quality.daily.length > 0 ? (
        <>
          <h3 className="air-subheading">Daily peak</h3>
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
      <p className="air-attribution">
        {airNowMeta ? (
          <>
            Current readings from{" "}
            <a href={AIRNOW_HOME} target="_blank" rel="noreferrer noopener">
              AirNow
            </a>
            . Hourly and daily peaks from the{" "}
            <a href="https://open-meteo.com/" rel="noreferrer">
              Open-Meteo
            </a>{" "}
            and CAMS model.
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

function AirCurrentBlock({
  reading,
  aqi,
  airNowMeta,
}: {
  reading: AirReading;
  aqi: number;
  airNowMeta: AirNowMeta | null;
}) {
  const category = aqiCategory(aqi);
  const [r, g, b] = aqiSwatchRgb(category);
  const pollutant = dominantPollutant(reading);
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
      <p className="air-model-line">{formatSourceLine(airNowMeta, pollutant?.label ?? null)}</p>
      <p className="air-oneliner">{aqiOneliner(category)}</p>
      <p className="air-guide">
        <a href={`${AIRNOW_HOME}aqi/aqi-basics/`} target="_blank" rel="noreferrer noopener">
          Activity guide ↗
        </a>
      </p>
    </div>
  );
}

function formatSourceLine(airNowMeta: AirNowMeta | null, pollutantLabel: string | null): string {
  if (airNowMeta) {
    const parts = [
      airNowMeta.reportingArea,
      pollutantLabel,
      airNowMeta.observedLabel,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : "AirNow observation";
  }
  if (pollutantLabel) return `Model · ${pollutantLabel} · about 45 km`;
  return "Model";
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
