/** SPDX-License-Identifier: GPL-3.0-only */

import { airArchiveHourLabel } from "../lib/airArchive";
import type { AirStation } from "../lib/airStations";

export const AIR_STATION_DIALOG_TITLE_ID = "air-station-dialog-title";
export const AIR_STATION_DIALOG_DESC_ID = "air-station-dialog-desc";

export type StationDetailFocusFallbacks = {
  listSummary: HTMLElement | null;
  mapStage: HTMLElement | null;
};

/** True when dismissal should move focus before unmounting the dialog. */
export function shouldRestoreStationDetailFocus(
  restoreFocus: boolean,
  dialog: HTMLElement | null,
  activeElement: Element | null,
): boolean {
  if (restoreFocus) return true;
  return dialog !== null && activeElement !== null && dialog.contains(activeElement);
}

export type RestoreStationDetailFocusOptions = {
  /** When the monitors summary just collapsed the list, keep focus on the summary. */
  preferSummary?: boolean;
};

/** After Escape or Close: trigger first, then list summary, then the map stage. */
export function restoreStationDetailFocus(
  trigger: HTMLElement | null,
  fallbacks: StationDetailFocusFallbacks,
  options: RestoreStationDetailFocusOptions = {},
): void {
  if (options.preferSummary && fallbacks.listSummary?.isConnected) {
    fallbacks.listSummary.focus();
    return;
  }
  if (trigger?.isConnected) {
    trigger.focus();
    return;
  }
  if (fallbacks.listSummary?.isConnected) {
    fallbacks.listSummary.focus();
    return;
  }
  fallbacks.mapStage?.focus();
}

/** Visible dialog description: AQI line plus observation time when present. */
export function airStationDialogDescription(station: AirStation): string {
  const parts = [
    station.state,
    `AQI ${station.aqi}`,
    station.parameter,
    station.observedAt ? `${station.observedAt} UTC` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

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