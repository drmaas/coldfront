import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { aqiOneliner, pollenAdvice } from "../lib/domain";
import { AllergiesSection } from "./AllergiesSection";
import { parsePollen, type PollenForecast, type PollenStatus } from "../lib/pollen";
import { createMemoryEdgeCache, proxyApi } from "../lib/server/proxy";

const TEST_KEY = "test-atmospore-key";
const POLLEN_URL = "https://coldfront.fyi/api/pollen?latitude=45.0712&longitude=-92.9391";
const ORIGIN = { Origin: "https://coldfront.fyi" };

function upstreamBody(): string {
  const species = {
    tree_tot: { value: 12.5, risk_level: "low", display_name: "Tree Pollen (Total)", category: "tree" },
    grass_tot: { value: 4, risk_level: "moderate", display_name: "Grass Pollen (Total)", category: "grass" },
    weed_tot: { value: 0, risk_level: "low", display_name: "Weed Pollen (Total)", category: "weed" },
    birch: { value: 12, risk_level: "very_high", display_name: "Birch", category: "tree" },
  };
  const data = Array.from({ length: 5 }, (_value, index) => ({
    date: `2026-12-${String(11 + index).padStart(2, "0")}`,
    overall_risk: index === 0 ? "moderate" : "low",
    species,
  }));
  return JSON.stringify({ meta: { generated_at: "2026-12-11T07:00:00Z" }, data });
}

function forecast(): PollenForecast {
  return parsePollen(JSON.parse(upstreamBody()));
}

function render(
  status: PollenStatus,
  data: PollenForecast | null,
  today = "2026-12-11",
  air: {
    category: "Good" | null;
    unavailable?: boolean;
  } = { category: "Good" },
) {
  return renderToStaticMarkup(
    <AllergiesSection
      forecast={data}
      status={status}
      placeLabel="Hudson, WI 54016"
      today={today}
      airCategory={air.category}
      airUnavailable={air.unavailable ?? false}
    />,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AllergiesSection", () => {
  it("shows the combined outlook when air and pollen are both known", () => {
    const html = render("ready", forecast(), "2026-12-11", { category: "Good" });
    expect(html).toContain("Outdoor air is clean and pollen is moderate.");
    expect(html).toContain("Pollen is moderate. Sensitive people may get symptoms.");
  });

  it("falls back to the air verdict when pollen is unavailable", () => {
    const html = render("quota", null, "2026-12-11", { category: "Good" });
    expect(html).toContain(aqiOneliner("Good"));
    expect(html).toContain("Daily pollen limit reached.");
  });

  it("shows the air oneliner on a pollen error when air is known", () => {
    const html = render("error", null, "2026-12-11", { category: "Good" });
    expect(html).toContain(aqiOneliner("Good"));
    expect(html).toContain("Pollen forecast is unavailable right now.");
    expect(html).toContain('class="air-pollen-outlook"');
  });

  it("does not repeat pollen advice in the outlook when air is unavailable", () => {
    const data = forecast();
    const advice = pollenAdvice("moderate");
    const html = render("ready", data, "2026-12-11", { category: null, unavailable: true });
    expect(html).not.toContain('class="air-pollen-outlook"');
    expect(html.split(advice).length - 1).toBe(1);
  });

  it("shows a loading line, not Unavailable, while pollen loads", () => {
    const html = render("loading", null);
    expect(html).toContain("Loading pollen forecast…");
    expect(html).toContain("One request for this place, cached for a day.");
    expect(html).not.toContain("Pollen forecast is unavailable right now.");
  });

  it("explains the daily quota with a clear message", () => {
    const html = render("quota", null);
    expect(html).toContain("Daily pollen limit reached.");
    expect(html).toContain("Pollen forecast returns after 00:00 UTC.");
    expect(html).not.toContain("Pollen forecast is unavailable right now.");
  });

  it("keeps the plain failure line for other errors", () => {
    const html = render("error", null);
    expect(html).toContain("Pollen forecast is unavailable right now.");
    expect(html).toContain("The weather forecast is unaffected.");
  });

  it("renders the bands, three types and five days of pollen data", () => {
    const html = render("ready", forecast());
    expect(html).toContain("Hudson, WI 54016 · Regional forecast");
    expect(html).toContain("Moderate");
    expect(html).toContain("Trees");
    expect(html).toContain("Grass");
    expect(html).toContain("Weeds");
    expect(html).toContain("12.5 grains/m³");
    expect(html).toContain('aria-label="Pollen outlook for the next five days"');
    expect(html).toContain('aria-label="Pollen band for the next five days"');
    expect(html.match(/class="allergy-band-swatch"/g)).toHaveLength(5);
    expect(html.match(/class="allergy-band-day"/g)).toHaveLength(5);
    expect(html.match(/class="allergy-day-name"/g)).toHaveLength(5);
    expect(html.match(/allergy-day-overall/g)).toHaveLength(5);
    expect(html).toContain('class="allergy-day-head"');
    expect(html).toContain("All types: ");
    expect(html).toContain("Birch");
    expect(html).toContain("12 grains/m³");
    expect(html).toContain('href="https://atmospore.com/"');
    expect(html).toContain("Pollen forecast by");
  });

  it("keeps species with no pollen behind a collapsible card", () => {
    const quiet = parsePollen({
      data: [
        {
          date: "2026-12-11",
          overall_risk: "moderate",
          species: {
            sagebrush: { value: 0, risk_level: "low", display_name: "Sagebrush", category: "weed" },
            pigweed: { value: 0, risk_level: "low", display_name: "Pigweed", category: "weed" },
            timothy: { value: 3, risk_level: "moderate", display_name: "Timothy Grass", category: "grass" },
          },
        },
      ],
    });
    const html = render("ready", quiet);
    expect(html).toContain("Timothy Grass");
    expect(html).toContain("2 species show no pollen");
    expect(html).toContain("<details class=\"allergy-quiet\">");
    const card = html.slice(html.indexOf("<details"));
    expect(card).toContain("Sagebrush");
    expect(card).toContain("Pigweed");
    expect(card).toContain("0 grains/m³");
  });

  it("names the first pollen day by the local date after UTC midnight", () => {
    const html = render("ready", forecast(), "2026-12-12");
    expect(html).toContain("Fri");
    expect(html).toContain("Allergens");
  });

  it("renders a proxy response built with a mocked upstream key", async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe(TEST_KEY);
      return Promise.resolve(
        new Response(upstreamBody(), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await proxyApi(
      new Request(POLLEN_URL, { headers: ORIGIN }),
      undefined,
      { edgeCache: createMemoryEdgeCache() },
      undefined,
      TEST_KEY,
    );
    expect(response.status).toBe(200);
    const html = render("ready", parsePollen(await response.json()));
    expect(html).toContain("Moderate");
    expect(html.match(/class="allergy-day-name"/g)).toHaveLength(5);
  });
});
