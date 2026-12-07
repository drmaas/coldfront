#!/usr/bin/env node
/**
 * Capture air-section screenshots against a running dev server (pnpm run dev).
 * Usage: pnpm exec node scripts/capture-air-section-screenshots.mjs [baseUrl]
 */
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(webRoot, "../..");
const fixtures = resolve(repoRoot, "fixtures");
const outDir = resolve(repoRoot, "docs/screenshots");
const baseUrl = process.argv[2] ?? "http://127.0.0.1:5173";

const zipBody = readFileSync(resolve(fixtures, "zippopotam-55115.json"));
const forecastBody = readFileSync(resolve(fixtures, "open-meteo-55115.json"));
const airBody = readFileSync(resolve(fixtures, "open-meteo-air-55115.json"));

mkdirSync(outDir, { recursive: true });

const shots = [
  { name: "air-section-1280-light.png", width: 1280, height: 900, theme: "light" },
  { name: "air-section-1280-dark.png", width: 1280, height: 900, theme: "dark" },
  { name: "air-section-390-light.png", width: 390, height: 844, theme: "light" },
  { name: "air-section-390-dark.png", width: 390, height: 844, theme: "dark" },
];

const browser = await chromium.launch();
const page = await browser.newPage();

async function mockApi(route) {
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
  return route.continue();
}

await page.route("**/api/**", mockApi);

for (const shot of shots) {
  await page.setViewportSize({ width: shot.width, height: shot.height });
  await page.goto(`${baseUrl}/55115`, { waitUntil: "networkidle" });
  await page.evaluate((theme) => {
    localStorage.setItem("coldfront-theme", theme);
    document.documentElement.dataset.theme = theme;
  }, shot.theme);
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("#forecast-tab-air").click();
  await page.locator(".air-section").waitFor({ state: "visible", timeout: 30_000 });
  await page.locator(".air-hour-scroll").waitFor({ state: "visible", timeout: 30_000 });
  await page.locator(".air-panel").screenshot({ path: resolve(outDir, shot.name) });
  console.log("wrote", shot.name);
}

await browser.close();