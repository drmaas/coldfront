/** SPDX-License-Identifier: GPL-3.0-only */

import { formatRadarClock } from "../lib/domain";

export interface RadarFrameLike {
  offsetMinutes: number;
  instantMs: number;
  layer: string;
  label: string;
}

/** Resolve the frame the user is still watching across a lookback list swap. */
export function frameForShownOffset<T extends RadarFrameLike>(
  frames: T[],
  shownOffsetMinutes: number,
): T {
  return (
    frames.find((item) => item.offsetMinutes === shownOffsetMinutes) ??
    frames[frames.length - 1]
  );
}

/** Next loop frame after the shown offset in the current list. */
export function nextFrameAfterShown<T extends { offsetMinutes: number }>(
  frames: T[],
  shownOffsetMinutes: number,
): T {
  const index = frames.findIndex((item) => item.offsetMinutes === shownOffsetMinutes);
  const at = index >= 0 ? index : frames.length - 1;
  return frames[(at + 1) % frames.length] ?? frames[frames.length - 1];
}

/** Caption and clock that follow shown offset, not a stale scrubber index. */
export function radarCaptionAndClock<T extends RadarFrameLike>(
  frames: T[],
  shownOffsetMinutes: number,
  timeZone?: string | null,
): { caption: string; clock: string; offsetMinutes: number } {
  const shown = frameForShownOffset(frames, shownOffsetMinutes);
  return {
    caption: shown.label,
    clock: formatRadarClock(shown.instantMs, timeZone),
    offsetMinutes: shown.offsetMinutes,
  };
}