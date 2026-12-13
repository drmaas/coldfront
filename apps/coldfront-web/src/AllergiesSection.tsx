import {
  ATMOSPORE_HOME,
  airPollenOutlook,
  dayLabel,
  pollenAdvice,
  type AqiCategoryName,
  pollenBandLabel,
  pollenSpeciesHasSignal,
  pollenSwatchRgb,
  pollenTypeLabel,
  pollenWorstBand,
} from "../lib/domain";
import type { PollenForecast, PollenSpecies, PollenStatus } from "../lib/pollen";

export function AllergiesSection({
  forecast,
  status,
  placeLabel,
  today,
  airCategory = null,
  airUnavailable = false,
}: {
  forecast: PollenForecast | null;
  status: PollenStatus;
  placeLabel: string;
  /** Local date from the weather forecast. Pollen days start at 00:00 UTC. */
  today: string;
  airCategory?: AqiCategoryName | null;
  airUnavailable?: boolean;
}) {
  const airForOutlook =
    airUnavailable || airCategory === null ? null : airCategory;
  const pollenForOutlook =
    status === "ready" && forecast
      ? pollenWorstBand(forecast.days[0].readings.map((reading) => reading.band))
      : null;
  const dayOutlook =
    airForOutlook === null ? null : airPollenOutlook(airForOutlook, pollenForOutlook);

  if (status !== "ready" || !forecast) {
    const message = pollenMessage(status);
    return (
      <section className="allergies-section" aria-label="Air and pollen">
        {dayOutlook ? <p className="air-pollen-outlook">{dayOutlook}</p> : null}
        <p className="air-unavailable">{message.line}</p>
        <p className="air-unavailable-note">{message.note}</p>
      </section>
    );
  }

  const current = forecast.days[0];
  const currentLabel = dayLabel(current.date, today);
  const worst = pollenWorstBand(current.readings.map((reading) => reading.band));
  const species = current.species.filter(pollenSpeciesHasSignal);
  const quiet = current.species.filter((entry) => !pollenSpeciesHasSignal(entry));
  return (
    <section className="allergies-section" aria-label="Air and pollen">
      {dayOutlook ? <p className="air-pollen-outlook">{dayOutlook}</p> : null}
      <p className="air-model-line">{placeLabel} · Regional forecast</p>
      <div className="allergy-current">
        <p className="allergy-current-main">
          {worst ? (
            <>
              <span
                className="air-swatch"
                style={{
                  backgroundColor: `rgb(${pollenSwatchRgb(worst).join(", ")})`,
                }}
                aria-hidden="true"
              />
              <span className="allergy-current-band">{pollenBandLabel(worst)}</span>
            </>
          ) : (
            <span className="allergy-current-band">No pollen signal</span>
          )}
          <span className="air-model-line">{currentLabel}</span>
        </p>
        <p className="air-oneliner">
          {worst ? pollenAdvice(worst) : "The model shows no pollen for this day."}
        </p>
      </div>

      <div className="allergy-types">
        {current.readings.map((reading) => (
          <div className="allergy-type" key={reading.type}>
            <span className="allergy-type-label">{pollenTypeLabel(reading.type)}</span>
            {reading.band ? (
              <span className="allergy-band">
                <span
                  className="air-swatch allergy-swatch"
                  style={{
                    backgroundColor: `rgb(${pollenSwatchRgb(reading.band).join(", ")})`,
                  }}
                  aria-hidden="true"
                />
                {pollenBandLabel(reading.band)}
              </span>
            ) : (
              <span className="allergy-band">Unavailable</span>
            )}
            {reading.value !== null ? (
              <span className="allergy-value">{reading.value} grains/m³</span>
            ) : null}
          </div>
        ))}
      </div>

      <h3 className="air-subheading">Next 5 days</h3>
      <ol className="allergy-band-strip" aria-label="Pollen band for the next five days">
        {forecast.days.map((day) => (
          <li key={day.date}>
            <span
              className="allergy-band-swatch"
              style={{
                backgroundColor: day.overall
                  ? `rgb(${pollenSwatchRgb(day.overall).join(", ")})`
                  : "var(--border)",
              }}
              aria-hidden="true"
            />
            <span className="allergy-band-day">{dayLabel(day.date, today)}</span>
            <span className="visually-hidden">
              {day.overall ? pollenBandLabel(day.overall) : "No data"}
            </span>
          </li>
        ))}
      </ol>
      <div className="allergy-day-table">
        <div className="allergy-day-head" aria-hidden="true">
          <span />
          <span>All</span>
          <span className="allergy-day-types">
            <span>Trees</span>
            <span>Grass</span>
            <span>Weeds</span>
          </span>
        </div>
        <ol className="allergy-days" aria-label="Pollen outlook for the next five days">
          {forecast.days.map((day) => (
            <li key={day.date}>
              <span className="allergy-day-name">{dayLabel(day.date, today)}</span>
              <span className="allergy-day-cell allergy-day-overall">
                <span
                  className="air-swatch allergy-swatch"
                  style={{
                    backgroundColor: day.overall
                      ? `rgb(${pollenSwatchRgb(day.overall).join(", ")})`
                      : "var(--border)",
                  }}
                  aria-hidden="true"
                />
                <span className="allergy-day-band allergy-day-total">
                  <span className="visually-hidden">All types: </span>
                  {day.overall ? pollenBandLabel(day.overall) : "No data"}
                </span>
              </span>
              <span className="allergy-day-types">
                {day.readings.map((reading) => (
                  <span className="allergy-day-cell" key={reading.type}>
                    <span
                      className="air-swatch allergy-swatch"
                      style={{
                        backgroundColor: reading.band
                          ? `rgb(${pollenSwatchRgb(reading.band).join(", ")})`
                          : "var(--border)",
                      }}
                      aria-hidden="true"
                    />
                    <span className="allergy-day-band">
                      <span className="visually-hidden">{pollenTypeLabel(reading.type)}: </span>
                      {reading.band ? pollenBandLabel(reading.band) : "No reading"}
                    </span>
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ol>
      </div>

      {current.species.length > 0 ? (
        <>
          <h3 className="air-subheading">Allergens</h3>
          <SpeciesList species={species} />
          {quiet.length > 0 ? (
            <details className="allergy-quiet">
              <summary>
                {quiet.length} {quiet.length === 1 ? "species shows" : "species show"} no pollen
              </summary>
              <SpeciesList species={quiet} />
            </details>
          ) : null}
        </>
      ) : null}

      <p className="air-attribution">
        Pollen forecast by{" "}
        <a href={ATMOSPORE_HOME} target="_blank" rel="noreferrer noopener">
          Atmospore
        </a>
        . Modelled on a regional grid, one reading per place, cached for a day.
      </p>
    </section>
  );
}

function SpeciesList({ species }: { species: PollenSpecies[] }) {
  if (species.length === 0) return null;
  return (
    <ul className="allergy-species">
      {species.map((entry) => (
        <li key={entry.key}>
          <span>{entry.name}</span>
          <span className="allergy-species-reading">
            {pollenBandLabel(entry.band)}
            {entry.value !== null ? (
              <span className="allergy-value">{entry.value} grains/m³</span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function pollenMessage(status: PollenStatus): { line: string; note: string } {
  if (status === "quota") {
    return {
      line: "Daily pollen limit reached.",
      note: "The daily pollen request limit is used up. Pollen forecast returns after 00:00 UTC. Weather and air quality are unaffected.",
    };
  }
  if (status === "error") {
    return {
      line: "Pollen forecast is unavailable right now.",
      note: "The weather forecast is unaffected.",
    };
  }
  return { line: "Loading pollen forecast…", note: "One request for this place, cached for a day." };
}


