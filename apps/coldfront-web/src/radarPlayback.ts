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
 * After a stall, drop every consecutive pending offset until the next ready frame
 * (or the end of the list). Mark them abandoned so lookback cannot re-queue them.
 */
export function abandonStalledPendingGap(
  full: readonly number[],
  ready: ReadonlySet<number>,
  pending: Set<number>,
  abandoned: Set<number>,
  shownOffset: number,
  waitedMs: number,
  stallMs: number = PLAYBACK_PENDING_STALL_MS,
): number[] {
  if (stalledPendingOffset(full, ready, pending, shownOffset, waitedMs, stallMs) === null) {
    return [];
  }
  if (full.length < 2) return [];
  const start = full.indexOf(shownOffset);
  const from = start >= 0 ? start : 0;
  const dropped: number[] = [];
  for (let step = 1; step < full.length; step += 1) {
    const offset = full[(from + step) % full.length];
    if (ready.has(offset)) break;
    if (!pending.has(offset)) continue;
    pending.delete(offset);
    abandoned.add(offset);
    dropped.push(offset);
  }
  return dropped;
}

/**
 * Queue missing offsets for lookback fetch. Stall-abandoned offsets stay out of
 * pending so Play can skip a multi-frame gap; a later ready fetch may still mark them.
 */
export function enqueueLookbackMissing(
  pending: Set<number>,
  missingOffsets: readonly number[],
  abandoned: ReadonlySet<number>,
): void {
  for (const offset of missingOffsets) {
    if (abandoned.has(offset)) continue;
    pending.add(offset);
  }
}

export type PlaybackWaitTick = {
  step: ReturnType<typeof nextPlaybackStep>;
  /** True when the wait clock should clear or restart from now. */
  resetWaitClock: boolean;
  kickLookback: boolean;
  abandonedNow: number[];
};

/**
 * One Play interval: abandon a stalled pending gap, then step.
 * Lookback kicks must use `enqueueLookbackMissing` so abandoned offsets stay out.
 */
export function playbackWaitTick(
  full: readonly number[],
  ready: ReadonlySet<number>,
  pending: Set<number>,
  abandoned: Set<number>,
  shownOffset: number,
  waitedMs: number,
  lookbackInflight: boolean,
  stallMs: number = PLAYBACK_PENDING_STALL_MS,
): PlaybackWaitTick {
  const abandonedNow = abandonStalledPendingGap(
    full,
    ready,
    pending,
    abandoned,
    shownOffset,
    waitedMs,
    stallMs,
  );
  const step = nextPlaybackStep(full, ready, pending, shownOffset);
  if (step.kind === "wait") {
    return {
      step,
      resetWaitClock: abandonedNow.length > 0 || waitedMs <= 0,
      kickLookback: pending.size > 0 && !lookbackInflight,
      abandonedNow,
    };
  }
  return {
    step,
    resetWaitClock: true,
    kickLookback: false,
    abandonedNow,
  };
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
