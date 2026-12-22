import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseAlerts, type Alert } from "../lib/domain";
import { AlertsSection } from "./AlertsSection";

const fixtures = resolve(import.meta.dirname, "../../../fixtures");

function windAlert(): Alert {
  const alerts = parseAlerts(
    JSON.parse(readFileSync(resolve(fixtures, "nws-alerts-wind.json"), "utf8")),
  );
  expect(alerts).toHaveLength(1);
  return alerts[0];
}

function heatAlert(): Alert {
  return {
    id: "heat-1",
    event: "Heat Advisory",
    headline: "Hot and humid today",
    severity: "Minor",
    urgency: "Expected",
    description: "",
    instruction: "",
    onset: "2026-12-23T06:00:00-06:00",
    ends: "2026-12-23T12:00:00-06:00",
    senderName: "NWS Twin Cities MN",
  };
}

function summaryNames(html: string): string[] {
  return [...html.matchAll(/<summary>(.*?)<\/summary>/g)].map((match) =>
    match[1].replace(/<[^>]+>/g, ""),
  );
}

describe("AlertsSection", () => {
  it("renders alert details and helper-driven times", () => {
    const html = renderToStaticMarkup(
      <AlertsSection alerts={[windAlert(), heatAlert()]} />,
    );
    expect(html).toContain('class="alert-details"');
    expect(html).toContain("West winds 20 to 30 mph");
    expect(html).toContain("Use extra caution when driving");
    expect(html).toContain("Starts Dec 23, 6:00 AM");
    expect(html).toContain("Ends Nov 17, 9:00 PM");
    expect(html).toContain("Issued by NWS Twin Cities MN");
  });

  it("gives each alert details control a unique accessible name", () => {
    const names = summaryNames(
      renderToStaticMarkup(<AlertsSection alerts={[windAlert(), heatAlert()]} />),
    );
    expect(names).toEqual([
      "Full details for Wind Advisory",
      "Full details for Heat Advisory",
    ]);
    expect(new Set(names).size).toBe(2);
  });

  it("shows no alert details when there are no alerts", () => {
    const html = renderToStaticMarkup(<AlertsSection alerts={[]} />);
    expect(html).toContain("No active alerts");
    expect(html).not.toContain("alert-details");
  });
});
