import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";

const repoRoot = resolve(import.meta.dirname, "../../..");
const fixtures = resolve(repoRoot, "fixtures");

const zipBody = readFileSync(resolve(fixtures, "zippopotam-55115.json"));
const forecastBody = readFileSync(resolve(fixtures, "open-meteo-55115.json"));
const airBody = readFileSync(resolve(fixtures, "open-meteo-air-55115.json"));
const stationsBody = readFileSync(resolve(fixtures, "air-stations-55115.json"));
const airFrameBody = readFileSync(resolve(fixtures, "air-frame-twin-cities.bin"));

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
  return route.continue();
}

async function openAirMap(page: Page) {
  await page.route("**/api/**", mockForecastApi);
  await page.goto("/55115", { waitUntil: "networkidle" });
  await page.locator("#forecast-tab-air").click();
  await page.locator(".radar-card").filter({ has: page.locator("canvas.radar-overlay") }).waitFor({
    state: "visible",
    timeout: 30_000,
  });
  const monitors = page.locator(".air-monitors");
  await monitors.waitFor({ state: "visible", timeout: 30_000 });
  await monitors.locator(".air-monitors-summary").click();
}

test.describe("AirNow monitor accessibility", () => {
  test("Tab reaches the monitor list; Enter opens details; Escape returns focus", async ({
    page,
  }) => {
    await openAirMap(page);

    await page.keyboard.press("Tab");
    let guard = 0;
    while (guard < 40) {
      const onMonitor = await page
        .locator(".air-monitor-row")
        .first()
        .evaluate((node) => node === document.activeElement);
      if (onMonitor) break;
      await page.keyboard.press("Tab");
      guard += 1;
    }
    const firstMonitor = page.locator(".air-monitor-row").first();
    await expect(firstMonitor).toBeFocused();

    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: /St\. Paul/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close monitor details" })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(firstMonitor).toBeFocused();
  });

  test("Escape closes the dialog only when focus is inside it", async ({ page }) => {
    await openAirMap(page);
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
    const location = page.getByRole("combobox");
    await page.locator(".air-monitor-row").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await location.focus();
    await expect(location).toBeFocused();
    await page.evaluate(() => {
      const stage = document.querySelector(".radar-card .radar-stage");
      stage?.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }),
      );
    });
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
    await page.goto("/55115", { waitUntil: "networkidle" });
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
    await page.locator(".air-monitor-row").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const results = await new AxeBuilder({ page }).include(".air-monitors").analyze();
    expect(results.violations).toEqual([]);
  });
});