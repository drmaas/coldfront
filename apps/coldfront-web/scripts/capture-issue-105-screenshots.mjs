#!/usr/bin/env node
/**
 * Capture before/after air-map monitor UI (run dev server first).
 * Usage: pnpm exec node scripts/capture-issue-105-screenshots.mjs [label] [baseUrl]
 */
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(webRoot, "../..");
const fixtures = resolve(repoRoot, "fixtures");
const outDir = resolve(repoRoot, "docs/screenshots/issue-105");
const label = process.argv[2] ?? "after";
const baseUrl = process.argv[3] ?? "http://127.0.0.1:5173";

const zipBody = readFileSync(resolve(fixtures, "zippopotam-55115.json"));
const forecastBody = readFileSync(resolve(fixtures, "open-meteo-55115.json"));
const airBody = readFileSync(resolve(fixtures, "open-meteo-air-55115.json"));
const stationsBody = readFileSync(resolve(fixtures, "air-stations-55115.json"));
const airFrameBody = readFileSync(resolve(fixtures, "air-frame-twin-cities.bin"));

mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

await page.route("**/api/**", async (route) => {
  const url = route.request().url();
  if (url.includes("/api/config")) {
    return route.fulfill({ contentType: "application/json", body: '{"basemap":"none"}' });
  }
  if (url.includes("/api/zip/55115")) {
    return route.fulfill({ contentType: "application/json", body: zipBody });
  }
  if (url.includes("/api/forecast")) {
    return route.fulfill({ contentType: "application/json", body: forecastBody });
  }
  if (url.includes("/api/alerts")) {
    return route.fulfill({ contentType: "application/json", body: '{"features":[]}' });
  }
  if (url.includes("/api/air-quality")) {
    return route.fulfill({ contentType: "application/json", body: airBody });
  }
  if (url.includes("/api/air-frame/hours")) {
    return route.fulfill({ contentType: "application/json", body: '{"hours":[]}' });
  }
  if (url.includes("/api/air-frame")) {
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body: airFrameBody,
    });
  }
  if (url.includes("/api/air-stations")) {
    return route.fulfill({ contentType: "application/json", body: stationsBody });
  }
  if (url.includes("/api/air-now")) {
    return route.fulfill({ status: 404, body: "air quality observations unavailable" });
  }
  return route.continue();
});

await page.goto(`${baseUrl}/55115`, { waitUntil: "networkidle" });
await page.locator("#forecast-tab-air").click();
const mapCard = page.locator(".radar-card").filter({ has: page.locator("canvas.radar-overlay") });
await mapCard.waitFor({ state: "visible", timeout: 30_000 });
if (label === "after") {
  const monitors = page.locator(".air-monitors");
  await monitors.waitFor({ state: "visible", timeout: 30_000 });
  await monitors.locator(".air-monitors-summary").click();
  await page.locator(".air-monitor-row").first().click();
  await page.getByRole("dialog").waitFor({ state: "visible" });
} else {
  await page.locator(".air-station-count").waitFor({ state: "visible", timeout: 30_000 });
}
const path = resolve(outDir, `issue-105-${label}.png`);
await mapCard.screenshot({ path });
console.log("wrote", path);
await browser.close();