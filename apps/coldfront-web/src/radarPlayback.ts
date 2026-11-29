/** SPDX-License-Identifier: GPL-3.0-only */

import { nextPlaybackStep } from "../lib/domain";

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

/**
 * Zoom fallbacks fill holes during a gesture. Once settled, only a fully covered
 * offset may paint fallbacks — otherwise the on-screen frame shows glitchy parents.
 */
export function allowRadarZoomFallbacks(gesturing: boolean, offsetFullyReady: boolean): boolean {
  return gesturing || offsetFullyReady;
}

/** How long Play may wait on one pending offset before skipping it. */
export const PLAYBACK_PENDING_STALL_MS = 12_000;

/**
 * When Play has waited long enough on a pending next offset, return that offset
 * so the caller can drop it from pending and step onward.
 */
export function stalledPendingOffset(
  full: readonly number[],
  ready: ReadonlySet<number>,
  pending: ReadonlySet<number>,
  shownOffset: number,
  waitedMs: number,
  stallMs: number = PLAYBACK_PENDING_STALL_MS,
): number | null {
  if (waitedMs < stallMs) return null;
  if (nextPlaybackStep(full, ready, pending, shownOffset).kind !== "wait") return null;
  if (full.length < 2) return null;
  const start = full.indexOf(shownOffset);
  const from = start >= 0 ? start : 0;
  for (let step = 1; step < full.length; step += 1) {
    const offset = full[(from + step) % full.length];
    if (ready.has(offset)) return null;
    if (pending.has(offset)) return offset;
  }
  return null;
}

/**
 * Drop ready offsets that are no longer fully covered at the live camera, and
 * re-queue them as pending so playback waits instead of stepping onto holes.
 */
export function revalidateReadyOffsets(
  ready: Set<number>,
  pending: Set<number>,
  offsets: readonly number[],
  isFullyReady: (offsetMinutes: number) => boolean,
): number[] {
  const dropped: number[] = [];
  for (const offset of offsets) {
    if (!ready.has(offset)) continue;
    if (isFullyReady(offset)) continue;
    ready.delete(offset);
    pending.add(offset);
    dropped.push(offset);
  }
  return dropped;
}

/**
 * Promote the first fully covered frame into the shown slot. A partial paint
 * (radar tiles present but not ready) must not become the picture.
 */
export function shouldAdoptShownOffset(
  readyOffsets: ReadonlySet<number>,
  offsetMinutes: number,
): boolean {
  return readyOffsets.size === 1 && readyOffsets.has(offsetMinutes);
}
