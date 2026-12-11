/**
 * Atmospore pollen forecast: parse and trim.
 * Shared bands and display text live in `domain.ts` and `coldfront-core`.
 */

import {
  POLLEN_TYPES,
  pollenBand,
  pollenBandRank,
  roundHalfAwayFromZero,
  type PollenBand,
  type PollenType,
} from "./domain";

export type PollenStatus = "loading" | "ready" | "error" | "quota";

export interface PollenReading {
  type: PollenType;
  band: PollenBand | null;
  /** Grains per cubic metre, one decimal. */
  value: number | null;
}

export interface PollenSpecies {
  key: string;
  name: string;
  band: PollenBand;
  value: number | null;
}

export interface PollenDay {
  date: string;
  overall: PollenBand | null;
  readings: PollenReading[];
  /** Every species for the day, strongest first. Totals and unmapped categories are skipped. */
  species: PollenSpecies[];
}

export interface PollenForecast {
  generatedAt: string | null;
  days: PollenDay[];
}

/** The daily Atmospore quota is spent. The route answers 429 until 00:00 UTC. */
export class PollenQuotaError extends Error {
  constructor() {
    super("daily pollen forecast limit reached");
    this.name = "PollenQuotaError";
  }
}

const TOTAL_KEYS: Record<PollenType, string> = {
  tree: "tree_tot",
  grass: "grass_tot",
  weed: "weed_tot",
};

export function parsePollen(body: unknown): PollenForecast {
  const root = record(body);
  const data = root.data;
  if (!Array.isArray(data)) throw new Error("missing pollen data");
  const days: PollenDay[] = [];
  for (const entry of data) {
    if (!isRecord(entry)) continue;
    const date = text(entry, "date");
    if (!date) continue;
    const species = isRecord(entry.species) ? entry.species : {};
    const readings = POLLEN_TYPES.map(({ id }) => {
      const raw = species[TOTAL_KEYS[id]];
      const item: Record<string, unknown> = isRecord(raw) ? raw : {};
      return {
        type: id,
        band: pollenBand(item.risk_level),
        value: grains(item.value),
      };
    });
    days.push({
      date,
      overall: pollenBand(entry.overall_risk),
      readings,
      species: rankedSpecies(species),
    });
  }
  if (days.length === 0) throw new Error("empty pollen data");
  const meta = isRecord(root.meta) ? root.meta : {};
  return { generatedAt: text(meta, "generated_at") || null, days };
}

export async function loadPollenForecast(
  latitude: number,
  longitude: number,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<PollenForecast> {
  const query = `latitude=${latitude}&longitude=${longitude}`;
  const response = await fetchImpl(`/api/pollen?${query}`, { signal });
  if (response.status === 429) throw new PollenQuotaError();
  if (!response.ok) throw new Error("pollen forecast unavailable");
  return parsePollen(await response.json());
}

function rankedSpecies(species: Record<string, unknown>): PollenSpecies[] {
  const out: PollenSpecies[] = [];
  for (const [key, raw] of Object.entries(species)) {
    if (Object.values(TOTAL_KEYS).includes(key)) continue;
    if (!isRecord(raw)) continue;
    const band = pollenBand(raw.risk_level);
    if (!band) continue;
    if (!pollenType(raw.category)) continue;
    const name = text(raw, "display_name") || key;
    out.push({
      key,
      name,
      band,
      value: grains(raw.value),
    });
  }
  // Rust reads JSON into a sorted map and JavaScript keeps insertion order,
  // so ties need an explicit key order for parity.
  return out.sort((left, right) => {
    const rank = pollenBandRank(right.band) - pollenBandRank(left.band);
    if (rank !== 0) return rank;
    const byGrains = (right.value ?? 0) - (left.value ?? 0);
    if (byGrains !== 0) return byGrains;
    return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
  });
}

function pollenType(value: unknown): PollenType | null {
  if (value === "tree" || value === "grass" || value === "weed") return value;
  return null;
}

function grains(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return roundHalfAwayFromZero(value * 10) / 10;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("missing pollen response");
  return value;
}

function text(value: Record<string, unknown>, key: string): string {
  const item = value[key];
  return typeof item === "string" ? item : "";
}
