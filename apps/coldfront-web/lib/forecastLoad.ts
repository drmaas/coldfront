import { parseAirNowObservations, type AirNowCurrent } from "./airNowObservations";
import {
  parseAirQuality,
  parseAlerts,
  parseOpenMeteo,
  parseZippopotam,
  type AirQuality,
  type Alert,
  type Forecast,
  type Place,
} from "./domain";

export interface AirNowMeta {
  reportingArea: string | null;
  observedLabel: string | null;
}

export interface ForecastBundle {
  place: Place;
  forecast: Forecast;
  alerts: Alert[];
  basemap: "maptiler" | "none";
  air: AirQuality | null;
  airUnavailable: boolean;
  /** Set when AirNow observations replaced the Open-Meteo current reading. */
  airNowMeta: AirNowMeta | null;
}

export type FetchLike = typeof fetch;

export async function loadForecastForPlace(
  place: Place,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
  configBody?: unknown,
): Promise<ForecastBundle> {
  const configResponse =
    configBody === undefined
      ? await fetchImpl("/api/config", { signal })
      : ({ ok: true, json: async () => configBody } as Pick<Response, "ok" | "json">);
  if (!configResponse.ok) throw new Error("Could not load configuration.");
  const config = (await configResponse.json()) as { basemap?: string };
  const query = `latitude=${place.latitude}&longitude=${place.longitude}`;
  const [forecastResponse, alertsResponse, airResponse, airNowResponse] = await Promise.all([
    fetchImpl(`/api/forecast?${query}`, { signal }),
    fetchImpl(`/api/alerts?${query}`, { signal }),
    fetchImpl(`/api/air-quality?${query}`, { signal }),
    fetchImpl(`/api/air-now?${query}`, { signal }),
  ]);
  if (!forecastResponse.ok) throw new Error("The forecast service did not respond.");
  const forecast = parseOpenMeteo(await forecastResponse.json());
  const alerts = alertsResponse.ok ? parseAlerts(await alertsResponse.json()) : [];

  let air: AirQuality | null = null;
  let airUnavailable = false;
  if (airResponse.ok) {
    try {
      air = parseAirQuality(await airResponse.json());
    } catch {
      airUnavailable = true;
    }
  } else {
    airUnavailable = true;
  }

  let airNowMeta: AirNowMeta | null = null;
  if (airNowResponse.ok) {
    try {
      const observation = parseAirNowObservations(await airNowResponse.json());
      if (observation) {
        air = applyAirNowCurrent(air, observation);
        airUnavailable = false;
        airNowMeta = {
          reportingArea: observation.reportingArea,
          observedLabel: observation.observedLabel,
        };
      }
    } catch {
      // Keep Open-Meteo current; do not mark the air section unavailable.
    }
  }

  return {
    place,
    forecast,
    alerts,
    basemap: config.basemap === "maptiler" ? "maptiler" : "none",
    air,
    airUnavailable,
    airNowMeta,
  };
}

export async function loadForecastByZip(
  zip: string,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
): Promise<ForecastBundle> {
  const [placeResponse, configResponse] = await Promise.all([
    fetchImpl(`/api/zip/${zip}`, { signal }),
    fetchImpl("/api/config", { signal }),
  ]);
  if (placeResponse.status === 404) throw new Error("No place found for that ZIP code.");
  if (!placeResponse.ok) throw new Error("Could not look up that ZIP code.");
  const place = parseZippopotam(await placeResponse.json());
  return loadForecastForPlace(place, signal, fetchImpl, await configResponse.json());
}

/** Replace only `current`; keep Open-Meteo hourly and daily peaks when present. */
export function applyAirNowCurrent(
  air: AirQuality | null,
  observation: AirNowCurrent,
): AirQuality {
  if (air) {
    return {
      ...air,
      current: observation.reading,
    };
  }
  return {
    current: observation.reading,
    hourly: [],
    daily: [],
  };
}
