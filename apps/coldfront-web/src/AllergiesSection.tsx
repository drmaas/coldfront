import {
  ATMOSPORE_HOME,
  dayLabel,
  pollenAdvice,
  pollenBandLabel,
  pollenSwatchRgb,
  pollenTypeLabel,
  pollenWorstBand,
  type PollenBand,
} from "../lib/domain";
import type { PollenForecast, PollenStatus } from "../lib/pollen";

export type { PollenStatus };

export function AllergiesSection({
  forecast,
  status,
  placeLabel,
}: {
  forecast: PollenForecast | null;
  status: PollenStatus;
  placeLabel: string;
}) {
  if (status !== "ready" || !forecast) {
    return (
      <section className="allergies-section" aria-label="Pollen forecast">
        <p className="air-unavailable">{statusLine(status)}</p>
        <p className="air-unavailable-note">{statusNote(status)}</p>
      </section>
    );
  }

  const today = forecast.days[0];
  const worst = pollenWorstBand(today.readings.map((reading) => reading.band));
  return (
    <section className="allergies-section" aria-label="Pollen forecast">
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
          <span className="air-model-line">today</span>
        </p>
        <p className="air-oneliner">
          {worst ? pollenAdvice(worst) : "The model shows no pollen for today."}
        </p>
      </div>

      <div className="allergy-types">
        {today.readings.map((reading) => (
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
      <ol className="allergy-days" aria-label="Pollen outlook for the next five days">
        {forecast.days.map((day) => (
          <li key={day.date}>
            <span className="allergy-day-name">{dayLabel(day.date, today.date)}</span>
            <span className="allergy-day-bands">
              {day.readings.map((reading) => (
                <span className="allergy-day-type" key={reading.type}>
                  <span className="allergy-day-type-label">{pollenTypeLabel(reading.type)}</span>
                  <span
                    className="air-swatch allergy-swatch"
                    style={{
                      backgroundColor: reading.band
                        ? `rgb(${pollenSwatchRgb(reading.band).join(", ")})`
                        : "var(--border)",
                    }}
                    aria-hidden="true"
                  />
                  <span className="visually-hidden">
                    {reading.band ? pollenBandLabel(reading.band) : "No reading"}
                  </span>
                </span>
              ))}
            </span>
            <DayBand band={day.overall} />
          </li>
        ))}
      </ol>

      {today.species.length > 0 ? (
        <>
          <h3 className="air-subheading">Top allergens today</h3>
          <ul className="allergy-species">
            {today.species.map((species) => (
              <li key={species.key}>
                <span>{species.name}</span>
                <span>{pollenBandLabel(species.band)}</span>
              </li>
            ))}
          </ul>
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

function statusLine(status: PollenStatus): string {
  if (status === "quota") return "Daily pollen limit reached.";
  if (status === "error") return "Pollen forecast is unavailable right now.";
  return "Loading pollen forecast…";
}

function statusNote(status: PollenStatus): string {
  if (status === "quota") {
    return "The daily pollen request limit is used up. Pollen forecast returns after 00:00 UTC. Weather and air quality are unaffected.";
  }
  if (status === "error") return "The weather forecast is unaffected.";
  return "One request for this place, cached for a day.";
}

function DayBand({ band }: { band: PollenBand | null }) {
  return (
    <span className="allergy-band">
      <span
        className="air-swatch allergy-swatch"
        style={{
          backgroundColor: band ? `rgb(${pollenSwatchRgb(band).join(", ")})` : "var(--border)",
        }}
        aria-hidden="true"
      />
      {band ? pollenBandLabel(band) : "No data"}
    </span>
  );
}

