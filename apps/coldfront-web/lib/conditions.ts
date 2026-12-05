/** Mirrors `crates/coldfront-core/src/conditions.rs`. */

import type { Forecast, Hour, WeatherInfo } from "./domain";
import { describe, displayIcon, displayTemperature, displayWindMph, roundHalfAwayFromZero } from "./domain";

export const PRECIP_PROB_THRESHOLD = 35;
export const PRECIP_MM_THRESHOLD = 0.1;

const COMPASS_16 = [
  "N",
  "NNE",
  "NE",
  "ENE",
  "E",
  "ESE",
  "SE",
  "SSE",
  "S",
  "SSW",
  "SW",
  "WSW",
  "W",
  "WNW",
  "NW",
  "NNW",
] as const;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export function compassDirection16(degrees: number): string {
  const normalized = normalizeDegrees(degrees);
  const index = Math.round(normalized / 22.5) % 16;
  return COMPASS_16[index];
}

export function windVaneRotationDegrees(windFromDegrees: number): number {
  return normalizeDegrees(windFromDegrees);
}

export function meanWindDirectionDegrees(values: number[]): number | null {
  if (values.length === 0) return null;
  let sumSin = 0;
  let sumCos = 0;
  for (const degrees of values) {
    const radians = (degrees * Math.PI) / 180;
    sumSin += Math.sin(radians);
    sumCos += Math.cos(radians);
  }
  if (Math.abs(sumSin) < Number.EPSILON && Math.abs(sumCos) < Number.EPSILON) {
    return normalizeDegrees(values[0]);
  }
  return normalizeDegrees((Math.atan2(sumSin, sumCos) * 180) / Math.PI);
}

export function dayListLabel(date: string, today: string): string {
  if (date === today) return "Today";
  const parts = parseYmd(date);
  if (!parts) return date;
  const weekday = weekdayShort(parts.year, parts.month, parts.day) ?? "Day";
  return `${weekday} ${String(parts.day).padStart(2, "0")}`;
}

export function dayHeaderLabel(date: string, today: string): string {
  const parts = parseYmd(date);
  if (!parts) return date;
  const monthName = MONTH_NAMES[parts.month - 1] ?? "";
  if (date === today) return `Today, ${monthName} ${parts.day}`;
  const weekday = weekdayLong(parts.year, parts.month, parts.day) ?? "Day";
  return `${weekday}, ${monthName} ${parts.day}`;
}

export function currentDisplayCondition(forecast: Forecast): WeatherInfo {
  let match: Hour | undefined;
  for (const hour of forecast.hourly) {
    if (hour.time <= forecast.current.time) match = hour;
  }
  if (!match) match = forecast.hourly[0];
  if (!match) return describe(forecast.current.weatherCode);
  return hourDisplayCondition(match);
}

export function daytimeDisplayCondition(forecast: Forecast, date: string): WeatherInfo {
  return periodDisplayCondition(daytimeHours(forecast, date), true);
}

export function daytimeWindDirectionDegrees(forecast: Forecast, date: string): number | null {
  const values = daytimeHours(forecast, date)
    .map((hour) => hour.windDirectionDeg)
    .filter((value): value is number => value !== null && value !== undefined);
  return meanWindDirectionDegrees(values);
}

export function daytimeSummary(forecast: Forecast, date: string, fahrenheit: boolean): string {
  return periodSummary(daytimeHours(forecast, date), true, fahrenheit);
}

export function nighttimeSummary(forecast: Forecast, date: string, fahrenheit: boolean): string {
  return periodSummary(nighttimeHours(forecast, date), false, fahrenheit);
}

export function displayIconForCondition(info: WeatherInfo, isDay: boolean): string {
  return displayIcon(info.icon, isDay);
}

export function hourDisplayCondition(hour: Hour): WeatherInfo {
  if (shouldShowPrecip(hour)) return describe(hour.weatherCode);
  if (isFogHour(hour)) return { label: "Fog", icon: "fog" };
  return hourDisplayConditionForPeriod(hour, hour.isDay);
}

export function cloudCoverCategory(cloudCoverPercent: number, isDay: boolean): WeatherInfo {
  const cover = Math.min(100, Math.max(0, cloudCoverPercent));
  if (cover <= 10) {
    return isDay
      ? { label: "Sunny", icon: "clear" }
      : { label: "Clear", icon: "clear" };
  }
  if (cover <= 25) {
    return isDay
      ? { label: "Mostly sunny", icon: "mainly-clear" }
      : { label: "Mostly clear", icon: "mainly-clear" };
  }
  if (cover <= 50) return { label: "Partly cloudy", icon: "partly-cloudy" };
  if (cover <= 70) return { label: "Mostly cloudy", icon: "partly-cloudy" };
  if (cover <= 88) return { label: "Cloudy", icon: "overcast" };
  return { label: "Overcast", icon: "overcast" };
}

export function cloudCoverFromWeatherCode(code: number): number {
  if (code === 0) return 5;
  if (code === 1) return 20;
  if (code === 2) return 45;
  if (code === 3) return 95;
  if (code === 45 || code === 48) return 100;
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 85;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 90;
  if (code >= 95 && code <= 99) return 80;
  return 60;
}

export function formatWindReadout(
  windKmh: number,
  windFromDegrees: number | null | undefined,
  fahrenheit: boolean,
): string {
  const speed = fahrenheit ? displayWindMph(windKmh) : roundHalfAwayFromZero(windKmh);
  const unit = fahrenheit ? "mph" : "km/h";
  if (windFromDegrees === null || windFromDegrees === undefined) return `${speed} ${unit}`;
  return `${speed} ${unit} ${compassDirection16(windFromDegrees)}`;
}

/** Compact one-line wind for narrow hourly columns. */
export function formatHourWindStrip(
  windKmh: number,
  windFromDegrees: number | null | undefined,
  fahrenheit: boolean,
): string {
  const speed = fahrenheit ? displayWindMph(windKmh) : roundHalfAwayFromZero(windKmh);
  if (windFromDegrees === null || windFromDegrees === undefined) return String(speed);
  return `${speed} ${compassDirection16(windFromDegrees)}`;
}

function hourDisplayConditionForPeriod(hour: Hour, daytime: boolean): WeatherInfo {
  if (shouldShowPrecip(hour)) return describe(hour.weatherCode);
  if (isFogHour(hour)) return { label: "Fog", icon: "fog" };
  return cloudCoverCategory(hour.cloudCoverPercent, daytime);
}

function periodDisplayCondition(hours: Hour[], daytime: boolean): WeatherInfo {
  if (hours.length === 0) return { label: "Unknown", icon: "unknown" };
  const votes = new Map<string, { info: WeatherInfo; weight: number }>();
  for (const hour of hours) {
    const info = hourDisplayConditionForPeriod(hour, daytime);
    const weight = voteWeight(hour, info);
    const existing = votes.get(info.label);
    if (existing) existing.weight += weight;
    else votes.set(info.label, { info, weight });
  }
  let best: { info: WeatherInfo; weight: number } | undefined;
  for (const vote of votes.values()) {
    if (!best || vote.weight >= best.weight) best = vote;
  }
  return best?.info ?? { label: "Unknown", icon: "unknown" };
}

function periodSummary(hours: Hour[], daytime: boolean, fahrenheit: boolean): string {
  if (hours.length === 0) return "";
  const info = periodDisplayCondition(hours, daytime);
  const parts = [summarySkyPhrase(info, daytime)];

  const temp = periodTemperatureDisplay(hours, daytime, fahrenheit);
  if (temp !== null) {
    if (daytime) parts.push(`High ${temp}${fahrenheit ? "F" : "C"}`);
    else parts.push(`Low around ${temp}${fahrenheit ? "F" : "C"}`);
  }

  const windDirs = hours
    .map((hour) => hour.windDirectionDeg)
    .filter((value): value is number => value !== null && value !== undefined);
  const speeds = hours.map((hour) => hour.windKmh);
  const direction = meanWindDirectionDegrees(windDirs);
  const speedRange = windSpeedRange(speeds, fahrenheit);
  if (direction !== null && speedRange) {
    const unit = fahrenheit ? "mph" : "km/h";
    const compass = compassDirection16(direction);
    const [minSpeed, maxSpeed] = speedRange;
    parts.push(
      minSpeed === maxSpeed
        ? `Winds ${compass} at ${minSpeed} ${unit}`
        : `Winds ${compass} at ${minSpeed} to ${maxSpeed} ${unit}`,
    );
  }
  const notablePop = Math.max(0, ...hours.map((hour) => hour.precipProbability ?? 0));
  if (notablePop >= PRECIP_PROB_THRESHOLD) {
    parts.push(`Chance of precip ${notablePop}%`);
  }
  return `${parts.join(". ")}.`;
}

function summarySkyPhrase(info: WeatherInfo, daytime: boolean): string {
  if (daytime) {
    switch (info.label) {
      case "Clear":
        return "Sunny";
      case "Mostly clear":
        return "Mostly sunny";
      case "Partly cloudy":
        return "Partly cloudy";
      case "Mostly cloudy":
        return "Mostly cloudy";
      case "Fog":
        return "Foggy";
      default:
        return info.label;
    }
  }
  switch (info.label) {
    case "Clear":
    case "Mostly clear":
      return info.label;
    case "Partly cloudy":
      return "Partly cloudy skies";
    case "Mostly cloudy":
    case "Cloudy":
    case "Overcast":
      return `${info.label} skies`;
    case "Fog":
      return "Foggy";
    default:
      return info.label;
  }
}

function periodTemperatureDisplay(hours: Hour[], daytime: boolean, fahrenheit: boolean): number | null {
  if (hours.length === 0) return null;
  const values = hours.map((hour) => displayTemperature(hour.temperatureC, fahrenheit));
  return daytime ? Math.max(...values) : Math.min(...values);
}

function windSpeedRange(speedsKmh: number[], fahrenheit: boolean): [number, number] | null {
  if (speedsKmh.length === 0) return null;
  const values = speedsKmh
    .map((kmh) => (fahrenheit ? displayWindMph(kmh) : roundHalfAwayFromZero(kmh)))
    .sort((left, right) => left - right);
  return [values[0], values[values.length - 1]];
}

function voteWeight(hour: Hour, info: WeatherInfo): number {
  if (isPrecipIcon(info.icon)) {
    const pop = hour.precipProbability ?? 0;
    const amount = Math.min(hour.precipitationMm ?? 0, 0.5);
    return 1 + pop / 100 + amount;
  }
  return 1 + hour.cloudCoverPercent / 100;
}

function shouldShowPrecip(hour: Hour): boolean {
  if (!isPrecipCode(hour.weatherCode)) return false;
  const pop = hour.precipProbability ?? 0;
  const amount = hour.precipitationMm ?? 0;
  return pop >= PRECIP_PROB_THRESHOLD || amount >= PRECIP_MM_THRESHOLD;
}

function isFogHour(hour: Hour): boolean {
  if (hour.weatherCode !== 45 && hour.weatherCode !== 48) return false;
  if (hour.visibilityM !== null && hour.visibilityM !== undefined) return hour.visibilityM < 4000;
  return hour.cloudCoverPercent >= 90;
}

function isPrecipIcon(icon: string): boolean {
  return (
    icon === "drizzle" ||
    icon === "freezing-drizzle" ||
    icon === "rain" ||
    icon === "freezing-rain" ||
    icon === "snow" ||
    icon === "rain-showers" ||
    icon === "snow-showers" ||
    icon === "thunder"
  );
}

function isPrecipCode(code: number): boolean {
  return (
    (code >= 51 && code <= 67) ||
    (code >= 71 && code <= 77) ||
    (code >= 80 && code <= 82) ||
    code === 85 ||
    code === 86 ||
    (code >= 95 && code <= 99)
  );
}

function daytimeHours(forecast: Forecast, date: string): Hour[] {
  return forecast.hourly.filter((hour) => hourOnDate(hour, date) && periodHour(hour, 6, 18));
}

function nighttimeHours(forecast: Forecast, date: string): Hour[] {
  const hours = forecast.hourly.filter(
    (hour) => hourOnDate(hour, date) && periodHour(hour, 18, 24),
  );
  const nextDate = nextDateString(date);
  if (nextDate) {
    hours.push(
      ...forecast.hourly.filter(
        (hour) => hourOnDate(hour, nextDate) && periodHour(hour, 0, 6),
      ),
    );
  }
  return hours;
}

function periodHour(hour: Hour, start: number, end: number): boolean {
  const hourValue = clockHour(hour.time);
  if (hourValue === null) return false;
  return hourValue >= start && hourValue < end;
}

function hourOnDate(hour: Hour, date: string): boolean {
  return hour.time.startsWith(date);
}

function nextDateString(date: string): string | null {
  const parts = parseYmd(date);
  if (!parts) return null;
  let { year, month, day } = parts;
  const daysInMonth = daysInMonthFor(year, month);
  if (day >= daysInMonth) {
    if (month === 12) {
      year += 1;
      month = 1;
      day = 1;
    } else {
      month += 1;
      day = 1;
    }
  } else {
    day += 1;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseYmd(date: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function weekdayShort(year: number, month: number, day: number): string | null {
  const index = weekdayIndex(year, month, day);
  if (index === null) return null;
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][index];
}

function weekdayLong(year: number, month: number, day: number): string | null {
  const index = weekdayIndex(year, month, day);
  if (index === null) return null;
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][index];
}

function weekdayIndex(year: number, month: number, day: number): number | null {
  let y = year;
  let m = month;
  if (m < 3) {
    y -= 1;
    m += 12;
  }
  const k = y % 100;
  const j = Math.floor(y / 100);
  const h = (day + Math.floor((13 * (m + 1)) / 5) + k + Math.floor(k / 4) + Math.floor(j / 4) + 5 * j) % 7;
  return (h + 6) % 7;
}

function daysInMonthFor(year: number, month: number): number {
  if ([1, 3, 5, 7, 8, 10, 12].includes(month)) return 31;
  if ([4, 6, 9, 11].includes(month)) return 30;
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return 30;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function clockHour(time: string): number | null {
  const hour = Number(time.slice(11, 13));
  return Number.isInteger(hour) ? hour : null;
}

function normalizeDegrees(degrees: number): number {
  let value = degrees % 360;
  if (value < 0) value += 360;
  return value;
}