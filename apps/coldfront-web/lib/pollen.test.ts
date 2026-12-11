import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPollenForecast, parsePollen, PollenQuotaError } from "./pollen";

afterEach(() => {
  vi.unstubAllGlobals();
});

function body(days = 5) {
  const data = Array.from({ length: days }, (_value, index) => ({
    date: `2026-12-${String(11 + index).padStart(2, "0")}`,
    overall_risk: index === 0 ? "very high" : "low",
    species: {
      tree_tot: { value: 12.46, risk_level: "low", display_name: "Tree Pollen (Total)", category: "tree" },
      grass_tot: { value: 4, risk_level: "moderate", display_name: "Grass Pollen (Total)", category: "grass" },
      weed_tot: { value: 0, risk_level: "low", display_name: "Weed Pollen (Total)", category: "weed" },
      birch: { value: 12, risk_level: "very_high", display_name: "Birch", category: "tree" },
      timothy: { value: 4, risk_level: "moderate", display_name: "Timothy Grass", category: "grass" },
      oak: { value: 2, risk_level: "low", display_name: "Oak", category: "tree" },
      alder: { value: 2, risk_level: "low", display_name: "Alder", category: "tree" },
      ambrosia: { value: 0, risk_level: "low", display_name: "Ragweed", category: "weed" },
      cladosporium: { value: 900, risk_level: "high", display_name: "Cladosporium", category: "mold" },
    },
  }));
  return {
    meta: { location: { lat: 45.07, lon: -92.94 }, units: "grains/m³", generated_at: "2026-12-11T07:00:00Z" },
    data,
  };
}

describe("parsePollen", () => {
  it("keeps five days and the three totals", () => {
    const forecast = parsePollen(body());
    expect(forecast.days).toHaveLength(5);
    expect(forecast.generatedAt).toBe("2026-12-11T07:00:00Z");
    expect(forecast.days[0].date).toBe("2026-12-11");
    expect(forecast.days[0].overall).toBe("very_high");
    expect(forecast.days[0].readings).toEqual([
      { type: "tree", band: "low", value: 12.5 },
      { type: "grass", band: "moderate", value: 4 },
      { type: "weed", band: "low", value: 0 },
    ]);
  });

  it("lists every real species strongest first and skips totals and mould", () => {
    const species = parsePollen(body()).days[0].species;
    // Alder and Oak tie on band and grains, so the key decides.
    expect(species.map((entry) => entry.key)).toEqual(["birch", "timothy", "alder", "oak", "ambrosia"]);
    expect(species[0]).toMatchObject({ name: "Birch", band: "very_high" });
    expect(species.some((entry) => entry.key === "cladosporium")).toBe(false);
    expect(species.some((entry) => entry.key === "tree_tot")).toBe(false);
  });

  it("tolerates missing totals and unknown bands", () => {
    const forecast = parsePollen({
      data: [{ date: "2026-12-11", species: { tree_tot: { value: 3, risk_level: "extreme" } } }],
    });
    expect(forecast.generatedAt).toBeNull();
    expect(forecast.days[0].overall).toBeNull();
    expect(forecast.days[0].readings[0]).toEqual({ type: "tree", band: null, value: 3 });
    expect(forecast.days[0].readings[1]).toEqual({ type: "grass", band: null, value: null });
  });

  it("rejects an empty or malformed response", () => {
    expect(() => parsePollen({ data: [] })).toThrow(/empty pollen data/);
    expect(() => parsePollen({})).toThrow(/missing pollen data/);
    expect(() => parsePollen(null)).toThrow(/missing pollen response/);
  });

  it("reports a used-up daily quota as a quota error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("pollen forecast rate limited", { status: 429 }))),
    );
    await expect(loadPollenForecast(45.07, -92.94)).rejects.toBeInstanceOf(PollenQuotaError);
  });

  it("keeps other route failures as a plain error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("pollen forecast unavailable", { status: 502 }))),
    );
    const failure = loadPollenForecast(45.07, -92.94);
    await expect(failure).rejects.toThrow("pollen forecast unavailable");
    await expect(failure).rejects.not.toBeInstanceOf(PollenQuotaError);
  });
});
