/** SPDX-License-Identifier: GPL-3.0-only */

import { airArchiveHourLabel } from "../lib/airArchive";
import type { AirStation } from "../lib/airStations";

export const AIR_STATION_DIALOG_TITLE_ID = "air-station-dialog-title";

/** Visible label and screen-reader name for a monitor list button. */
export function airStationListButtonLabel(station: AirStation): string {
  const parts = [station.name, `AQI ${station.aqi}`, station.parameter].filter(Boolean);
  return parts.join(", ");
}

/** `aria-valuetext` for the archived-hour slider (live hour uses "Now"). */
export function airArchiveSliderAriaValueText(
  shownHour: number | null,
  archiveHours: readonly number[],
): string {
  if (shownHour === null || archiveHours.length === 0) {
    return "Now, live AQI grid";
  }
  return airArchiveHourLabel(shownHour);
}