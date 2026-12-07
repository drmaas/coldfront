import type { AqiCategoryName } from "../lib/domain";

/** Compact category words shared by the hourly strip and the air map legend. */
export function aqiShortLabel(category: AqiCategoryName): string {
  switch (category) {
    case "Unhealthy for Sensitive Groups":
      return "USG";
    case "Very Unhealthy":
      return "Very";
    default:
      return category;
  }
}
