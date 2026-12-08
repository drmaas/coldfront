import { describe, expect, it } from "vitest";
import {
  appletRadarIntervalMs,
  nextPlaybackStep,
  PLAYBACK_PENDING_STALL_MS,
  webRadarIntervalMs,
} from "../lib/domain";
import {
  abandonStalledPendingGap,
  allowRadarZoomFallbacks,
  enqueueLookbackMissing,
  playbackWaitTick,
  resolveDeferredFrameIndex,
  revalidateReadyOffsets,
  shouldAdoptShownOffset,
  shouldApplyDeferredFrameOffset,
  stalledPendingOffset,
} from "./radarPlayback";

describe("shouldApplyDeferredFrameOffset", () => {
  it("skips deferred offset after pause or scrub", () => {
    expect(shouldApplyDeferredFrameOffset(false, 40)).toBe(false);
    expect(shouldApplyDeferredFrameOffset(true, null)).toBe(false);
  });

  it("applies only while playback is still on", () => {
    expect(shouldApplyDeferredFrameOffset(true, 40)).toBe(true);
  });
});

describe("resolveDeferredFrameIndex", () => {
  const oneHour = [
    { offsetMinutes: 50 },
    { offsetMinutes: 40 },
    { offsetMinutes: 30 },
    { offsetMinutes: 20 },
    { offsetMinutes: 10 },
    { offsetMinutes: 0 },
  ];
  const twoHour = [
    { offsetMinutes: 120 },
    { offsetMinutes: 110 },
    { offsetMinutes: 100 },
    { offsetMinutes: 90 },
    { offsetMinutes: 80 },
    { offsetMinutes: 70 },
    { offsetMinutes: 60 },
    ...oneHour,
  ];

  it("maps deferred offset to index in the current list after lookback grows", () => {
    // Was going to 40 min (index 1 in 1h); after 2h grow, 40 is index 8 — not index 0 (120).
    expect(resolveDeferredFrameIndex(twoHour, true, 40)).toBe(8);
    expect(resolveDeferredFrameIndex(twoHour, true, 120)).toBe(0);
  });

  it("drops deferred offset that is not in the current list", () => {
    expect(resolveDeferredFrameIndex(oneHour, true, 120)).toBeNull();
  });

  it("returns null when playback is off", () => {
    expect(resolveDeferredFrameIndex(oneHour, false, 40)).toBeNull();
  });
});

describe("allowRadarZoomFallbacks", () => {
  it("blocks zoom fallbacks while settled and not fully covered", () => {
    expect(allowRadarZoomFallbacks(false, false)).toBe(false);
    expect(allowRadarZoomFallbacks(true, false)).toBe(true);
    expect(allowRadarZoomFallbacks(false, true)).toBe(true);
  });
});

describe("shouldAdoptShownOffset", () => {
  it("does not promote a partial offset into the picture", () => {
    expect(shouldAdoptShownOffset(new Set([0]), 40)).toBe(false);
    expect(shouldAdoptShownOffset(new Set(), 40)).toBe(false);
    expect(shouldAdoptShownOffset(new Set([40]), 40)).toBe(true);
  });
});

describe("revalidateReadyOffsets", () => {
  it("camera move invalidates stale ready and re-queues pending", () => {
    const ready = new Set([0, 50]);
    const pending = new Set([40]);
    const dropped = revalidateReadyOffsets(ready, pending, [0, 50, 40], (offset) => offset === 0);
    expect(dropped).toEqual([50]);
    expect([...ready]).toEqual([0]);
    expect(pending.has(50)).toBe(true);
    expect(pending.has(40)).toBe(true);
  });
});

describe("stalledPendingOffset", () => {
  it.each([1, 2, 4] as const)("uses wall-clock stall at %sx (matches applet)", (speed) => {
    const full = [50, 40, 30, 0];
    const ready = new Set([0, 50, 30]);
    const pending = new Set([40]);
    const stall = PLAYBACK_PENDING_STALL_MS;
    const webInterval = webRadarIntervalMs(speed);
    const appletInterval = appletRadarIntervalMs(speed);
    expect(stalledPendingOffset(full, ready, pending, 50, stall - 1, stall)).toBeNull();
    expect(stalledPendingOffset(full, ready, pending, 50, stall, stall)).toBe(40);
    expect(stalledPendingOffset(full, ready, pending, 50, stall + webInterval - 1, stall)).toBe(40);
    expect(stalledPendingOffset(full, ready, pending, 50, stall + appletInterval - 1, stall)).toBe(40);
    const oldAppletTickStallMs = 16 * appletRadarIntervalMs(4);
    expect(oldAppletTickStallMs).toBeLessThan(stall);
    expect(stalledPendingOffset(full, ready, pending, 50, oldAppletTickStallMs, stall)).toBeNull();
  });

  it("does not freeze Play when a tile never arrives", () => {
    const full = [50, 40, 30, 0];
    const ready = new Set([0, 50, 30]);
    const pending = new Set([40]);
    expect(stalledPendingOffset(full, ready, pending, 50, 0)).toBeNull();
    expect(
      stalledPendingOffset(full, ready, pending, 50, PLAYBACK_PENDING_STALL_MS),
    ).toBe(40);
    pending.delete(40);
    expect(nextPlaybackStep(full, ready, pending, 50)).toEqual({
      kind: "advance",
      offsetMinutes: 30,
    });
  });
});

describe("playback wait clock (pause / resume / seek)", () => {
  const full = [50, 40, 30, 0];
  const ready = new Set([0, 50, 30]);
  const pending = new Set([40]);
  const abandoned = new Set<number>();
  const stall = PLAYBACK_PENDING_STALL_MS;

  it("does not stall-skip immediately after pause zeroes elapsed wait", () => {
    expect(stalledPendingOffset(full, ready, pending, 50, stall + 60_000, stall)).toBe(40);
    const afterPause = stalledPendingOffset(full, ready, pending, 50, 0, stall);
    expect(afterPause).toBeNull();
    const tick = playbackWaitTick(full, ready, pending, abandoned, 50, 0, false, stall);
    expect(tick.step).toEqual({ kind: "wait" });
    expect(tick.resetWaitClock).toBe(true);
  });

  it.each([1, 2, 4] as const)(
    "stall-skips only after uninterrupted wall clock at %sx",
    (speed) => {
      const interval = webRadarIntervalMs(speed);
      const pendingAtSpeed = new Set([40]);
      const abandonedAtSpeed = new Set<number>();
      expect(
        playbackWaitTick(full, ready, pendingAtSpeed, abandonedAtSpeed, 50, stall - 1, false, stall)
          .step,
      ).toEqual({
        kind: "wait",
      });
      const atStall = playbackWaitTick(
        full,
        ready,
        pendingAtSpeed,
        abandonedAtSpeed,
        50,
        stall,
        false,
        stall,
      );
      expect(atStall.step).toEqual({ kind: "advance", offsetMinutes: 30 });
      expect(atStall.resetWaitClock).toBe(true);
      pendingAtSpeed.add(40);
      const late = playbackWaitTick(
        full,
        ready,
        pendingAtSpeed,
        abandonedAtSpeed,
        50,
        stall + interval - 1,
        false,
        stall,
      );
      expect(late.step).toEqual({ kind: "advance", offsetMinutes: 30 });
    },
  );
});

describe("playbackWaitTick + lookback enqueue", () => {
  it("skips two consecutive pending frames without lookback re-queueing them", () => {
    // Same path RadarMap uses: stall wait tick, then lookback kick enqueue.
    const full = [50, 40, 30, 0];
    const ready = new Set([50, 0]);
    const pending = new Set([40, 30]);
    const abandoned = new Set<number>();

    const tick = playbackWaitTick(
      full,
      ready,
      pending,
      abandoned,
      50,
      PLAYBACK_PENDING_STALL_MS,
      false,
    );
    expect(tick.abandonedNow.sort((a, b) => b - a)).toEqual([40, 30]);
    expect(tick.step).toEqual({ kind: "advance", offsetMinutes: 0 });
    expect(pending.size).toBe(0);
    expect(tick.kickLookback).toBe(false);

    // Lookback effect would try to re-queue every not-ready offset, including the gap.
    enqueueLookbackMissing(pending, [40, 30], abandoned);
    expect(pending.size).toBe(0);
    expect(abandoned.has(40)).toBe(true);
    expect(abandoned.has(30)).toBe(true);
    expect(nextPlaybackStep(full, ready, pending, 50)).toEqual({
      kind: "advance",
      offsetMinutes: 0,
    });
  });

  it("keeps a later successful ready mark after abandonment", () => {
    const full = [50, 40, 0];
    const ready = new Set([50, 0]);
    const pending = new Set([40]);
    const abandoned = new Set<number>();
    abandonStalledPendingGap(full, ready, pending, abandoned, 50, PLAYBACK_PENDING_STALL_MS);
    expect(abandoned.has(40)).toBe(true);
    // Fetch eventually lands: mark ready and clear abandoned (RadarMap does this).
    ready.add(40);
    pending.delete(40);
    abandoned.delete(40);
    expect(nextPlaybackStep(full, ready, pending, 50)).toEqual({
      kind: "advance",
      offsetMinutes: 40,
    });
  });
});
