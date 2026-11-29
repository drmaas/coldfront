/** SPDX-License-Identifier: GPL-3.0-only */

export interface RadarFrameOffset {
  offsetMinutes: number;
}

/** Apply a deferred loop offset only while playback is still on and the user did not scrub. */
export function shouldApplyDeferredFrameOffset(playing: boolean, deferred: number | null): boolean {
  return playing && deferred !== null;
}

/** Map a deferred offset onto the current frame list after lookback or scrub changes. */
export function resolveDeferredFrameIndex(
  frames: RadarFrameOffset[],
  playing: boolean,
  deferredOffsetMinutes: number | null,
): number | null {
  if (!shouldApplyDeferredFrameOffset(playing, deferredOffsetMinutes)) return null;
  const index = frames.findIndex((item) => item.offsetMinutes === deferredOffsetMinutes);
  return index >= 0 ? index : null;
}

/** @deprecated use shouldApplyDeferredFrameOffset */
export function shouldApplyDeferredFrameIndex(playing: boolean, deferred: number | null): boolean {
  return shouldApplyDeferredFrameOffset(playing, deferred);
}