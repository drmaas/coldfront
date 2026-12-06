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
  formatAirFactsLine,
  roundAqi,
  type AirQuality,
  type AirReading,
} from "../lib/domain";

export function airFactsText(quality: AirQuality | null): string | null {
  const current = quality?.current;
  if (!current) return null;
  return formatAirFactsLine(current);
}

export function AirSection({
  quality,
  unavailable,
  anchorTime,
}: {
  quality: AirQuality | null;
  unavailable: boolean;
  anchorTime: string;
}) {
  if (unavailable || !quality) {
    return (
      <section className="air-section" aria-labelledby="air-heading">
        <h2 id="air-heading">Air &amp; allergies</h2>
        <p className="air-unavailable">Air quality is unavailable right now.</p>
        <p className="air-unavailable-note">The forecast above is unchanged.</p>
      </section>
    );
  }

  const current = quality.current;
  const currentAqi = current ? roundAqi(current.usAqi) : null;
  const hourly = airHourlyNext24(quality, anchorTime);

  return (
    <section className="air-section" aria-labelledby="air-heading">
      <h2 id="air-heading">Air &amp; allergies</h2>
      {current && currentAqi !== null ? (
        <AirCurrentBlock reading={current} aqi={currentAqi} />
      ) : null}
      <PollutantGrid readings={current} hourly={hourly} />
      {hourly.length > 0 ? (
        <>
          <h3 className="air-subheading">Next 24 hours</h3>
          <div className="air-hour-scroll">
            {hourly.map((row) => {
              const aqi = roundAqi(row.usAqi);
              if (aqi === null) return null;
              const category = aqiCategory(aqi);
              const [r, g, b] = aqiSwatchRgb(category);
              return (
                <div className="air-hour-chip" key={row.time} title={category}>
                  <span>{formatHourLabel(row.time, anchorTime)}</span>
                  <span className="air-hour-aqi">
                    <span className="air-hour-value">{aqi}</span>
                    <span
                      className="air-swatch air-hour-swatch"
                      style={{ backgroundColor: `rgb(${r}, ${g}, ${b})` }}
                      aria-hidden="true"
                    />
                  </span>
                </div>
              );
            })}
          </div>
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
                  {formatDayLabel(day.date, anchorTime)} {day.maxAqi} {category}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      <p className="air-attribution">
        Air-quality model by{" "}
        <a href="https://open-meteo.com/" rel="noreferrer">
          Open-Meteo
        </a>{" "}
        and CAMS. Preliminary official readings are published by{" "}
        <a href={AIRNOW_HOME} target="_blank" rel="noreferrer noopener">
          AirNow
        </a>
        .
      </p>
    </section>
  );
}

function AirCurrentBlock({ reading, aqi }: { reading: AirReading; aqi: number }) {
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
      <p className="air-model-line">
        Model
        {pollutant ? (
          <>
            {" "}
            · {pollutant.label}
            {" · about 45 km"}
          </>
        ) : null}
      </p>
      <p className="air-oneliner">{aqiOneliner(category)}</p>
      <p className="air-guide">
        <a href={`${AIRNOW_HOME}aqi/aqi-basics/`} target="_blank" rel="noreferrer noopener">
          Activity guide ↗
        </a>
      </p>
    </div>
  );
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