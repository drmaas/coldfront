import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { parseAirStations } from "../lib/airStations";
import { stationHitsForView } from "../src/airStationMap";

const repoRoot = resolve(import.meta.dirname, "../../..");
const fixtures = resolve(repoRoot, "fixtures");

const zipBody = readFileSync(resolve(fixtures, "zippopotam-55115.json"));
const forecastBody = readFileSync(resolve(fixtures, "open-meteo-55115.json"));
const airBody = readFileSync(resolve(fixtures, "open-meteo-air-55115.json"));
const stationsBody = readFileSync(resolve(fixtures, "air-stations-55115.json"));
const airFrameBody = readFileSync(resolve(fixtures, "air-frame-twin-cities.bin"));

const ZIP_LAT = 45.071;
const ZIP_LON = -92.9391;
const MAP_ZOOM = 6;

async function mockForecastApi(route: Route) {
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
  if (url.includes("/api/pollen")) {
    return route.fulfill({ status: 404, body: "pollen forecast unavailable" });
  }
  return route.continue();
}

async function tabUntilFocused(page: Page, target: Locator) {
  for (let guard = 0; guard < 50; guard += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab did not reach the expected control");
}

async function openAirMap(page: Page) {
  await page.route("**/api/**", mockForecastApi);
  await page.goto("/55115", { waitUntil: "domcontentloaded" });
  await page.locator("#forecast-tab-air").click();
  await page.locator(".radar-card").filter({ has: page.locator("canvas.radar-overlay") }).waitFor({
    state: "visible",
    timeout: 30_000,
  });
  await page.locator(".air-monitors").waitFor({ state: "visible", timeout: 30_000 });
}

async function expandMonitorsListViaKeyboard(page: Page) {
  const summary = page.locator(".air-monitors-summary");
  await tabUntilFocused(page, summary);
  await page.keyboard.press("Enter");
  await expect(page.locator(".air-monitor-row").first()).toBeVisible();
}

async function clickFirstStationOnCanvas(page: Page) {
  const stations = parseAirStations(JSON.parse(stationsBody.toString()).stations);
  const stage = page.locator(".radar-card .radar-stage").first();
  const box = await stage.boundingBox();
  if (!box) throw new Error("radar stage has no layout box");
  const hits = stationHitsForView(
    stations,
    ZIP_LAT,
    ZIP_LON,
    MAP_ZOOM,
    { x: 0, y: 0 },
    box.width,
    box.height,
  );
  expect(hits.length).toBeGreaterThan(0);
  await page.mouse.click(box.x + hits[0].x, box.y + hits[0].y);
}

function dispatchMapWheel(page: Page) {
  return page.evaluate(() => {
    const stage = document.querySelector(".radar-card .radar-stage");
    stage?.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }),
    );
  });
}

test.describe("AirNow monitor accessibility", () => {
  test("Tab reaches the monitors summary, opens the list, and Enter opens details", async ({
    page,
  }) => {
    await openAirMap(page);

    const summary = page.locator(".air-monitors-summary");
    await tabUntilFocused(page, summary);
    await page.keyboard.press("Space");
    await expect(page.locator(".air-monitor-row").first()).toBeVisible();

    const firstMonitor = page.locator(".air-monitor-row").first();
    await tabUntilFocused(page, firstMonitor);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: /St\. Paul/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close monitor details" })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(firstMonitor).toBeFocused();
  });

  test("map gesture restores focus when Close had focus inside the dialog", async ({ page }) => {
    await openAirMap(page);
    await expandMonitorsListViaKeyboard(page);
    const firstMonitor = page.locator(".air-monitor-row").first();
    await firstMonitor.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close monitor details" })).toBeFocused();
    await dispatchMapWheel(page);
    await expect(dialog).toHaveCount(0);
    const onListControl = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return false;
      return (
        el.classList.contains("air-monitor-row") ||
        el.classList.contains("air-monitors-summary")
      );
    });
    expect(onListControl).toBe(true);
  });

  test("collapsing the list keeps focus on the summary when a canvas popover was open", async ({
    page,
  }) => {
    await openAirMap(page);
    await expandMonitorsListViaKeyboard(page);
    await clickFirstStationOnCanvas(page);
    await expect(page.locator(".radar-stage .air-station-dialog")).toBeVisible();
    const summary = page.locator(".air-monitors-summary");
    await summary.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(summary).toBeFocused();
  });

  test("aria-describedby includes the observation timestamp", async ({ page }) => {
    await openAirMap(page);
    await expandMonitorsListViaKeyboard(page);
    await page.locator(".air-monitor-row").first().click();
    const dialog = page.getByRole("dialog", { name: /St\. Paul/i });
    const describedBy = await dialog.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const description = await page.locator(`#${describedBy}`).innerText();
    expect(description).toContain("2026-01-15T18 UTC");
  });

  test("tab order from the map popover continues to the zoom controls", async ({ page }) => {
    await openAirMap(page);
    await clickFirstStationOnCanvas(page);
    const dialog = page.locator(".radar-stage .air-station-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close monitor details" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeFocused();
  });

  test("collapsing the monitors list closes details and restores focus", async ({ page }) => {
    await openAirMap(page);
    await expandMonitorsListViaKeyboard(page);
    const firstMonitor = page.locator(".air-monitor-row").first();
    await firstMonitor.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const summary = page.locator(".air-monitors-summary");
    await summary.click();
    await expect(page.locator(".air-monitor-row").first()).toBeHidden();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(summary).toBeFocused();
  });

  test("Escape closes the dialog only when focus is inside it", async ({ page }) => {
    await openAirMap(page);
    await expandMonitorsListViaKeyboard(page);
    const location = page.getByRole("combobox");
    await location.focus();
    await page.locator(".air-monitor-row").first().click();
    const dialog = page.getByRole("dialog", { name: /St\. Paul/i });
    await expect(dialog).toBeVisible();
    await location.focus();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close monitor details" }).focus();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("panning dismisses the dialog without stealing focus from the location field", async ({
    page,
  }) => {
    await openAirMap(page);
    await expandMonitorsListViaKeyboard(page);
    const location = page.getByRole("combobox");
    await page.locator(".air-monitor-row").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await location.focus();
    await expect(location).toBeFocused();
    await dispatchMapWheel(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(location).toBeFocused();
  });

  test("heatmap-only mode hides the monitor list without errors when air-stations is unavailable", async ({
    page,
  }) => {
    await page.route("**/api/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/api/air-stations")) {
        return route.fulfill({ status: 404, body: "air quality observations unavailable" });
      }
      return mockForecastApi(route);
    });
    await page.goto("/55115", { waitUntil: "domcontentloaded" });
    await page.locator("#forecast-tab-air").click();
    await page.locator(".radar-card").filter({ has: page.locator("canvas.radar-overlay") }).waitFor({
      state: "visible",
      timeout: 30_000,
    });
    await expect(page.locator(".air-monitors")).toHaveCount(0);
    await expect(page.locator("text=Air quality map unavailable")).toHaveCount(0);
  });

  test("passes axe on the open monitor list and details dialog", async ({ page }) => {
    await openAirMap(page);
    await expandMonitorsListViaKeyboard(page);
    await page.locator(".air-monitor-row").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const results = await new AxeBuilder({ page }).include(".air-monitors").analyze();
    expect(results.violations).toEqual([]);
  });
});