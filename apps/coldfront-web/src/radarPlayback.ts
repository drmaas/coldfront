/** SPDX-License-Identifier: GPL-3.0-only */

/** Apply a deferred playback index only while the user left playback on and did not scrub. */
export function shouldApplyDeferredFrameIndex(playing: boolean, deferred: number | null): boolean {
  return playing && deferred !== null;
}