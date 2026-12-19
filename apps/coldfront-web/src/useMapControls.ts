/** SPDX-License-Identifier: GPL-3.0-only */

import { useEffect, useRef, useState, type RefObject } from "react";
import { MAX_ZOOM, MIN_ZOOM, zoomToward, type Camera } from "./radarCamera";
import { toggleCardFullscreen, zoomControlTarget } from "./radarGestures";

const SETTLE_MS = 50;
const RESIZE_DEBOUNCE_MS = 100;

/** True when no gesture is active and the quiet delay has passed. */
export function mapSettleDue(
  gesturing: boolean,
  lastGestureAt: number,
  now: number,
  delayMs = SETTLE_MS,
): boolean {
  return !gesturing && now - lastGestureAt >= delayMs;
}

export interface MapSettleContext {
  generation: number;
  isCurrent: () => boolean;
  zoomRef: RefObject<number>;
  panRef: RefObject<{ x: number; y: number }>;
}

export interface UseMapControlsOptions {
  cardRef: RefObject<HTMLElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  camera: Camera;
  onCameraSettle: (camera: Camera) => void;
  onSettle?: (context: MapSettleContext) => void | Promise<void>;
  onGesture?: () => void;
  onRecenter?: () => void;
}

export interface MapControls {
  scheduleSettle: (ms?: number) => void;
  runSettle: () => void;
  cancelSettle: () => void;
  onCameraGesture: () => void;
  zoomBy: (delta: number) => void;
  recenter: () => void;
  syncReactCamera: () => void;
  adoptCamera: (camera: Camera) => void;
}

export interface UseMapControlsResult {
  zoom: number;
  pan: { x: number; y: number };
  zoomRef: RefObject<number>;
  panRef: RefObject<{ x: number; y: number }>;
  gesturingRef: RefObject<boolean>;
  lastGestureAtRef: RefObject<number>;
  sizeTick: number;
  stageSize: { width: number; height: number };
  fullscreen: boolean;
  toggleFullscreen: () => Promise<void>;
  controls: MapControls;
  controlsRef: RefObject<MapControls>;
}

/**
 * Shared camera, settle, resize, and fullscreen controls for the weather and
 * air-quality maps. The live camera stays in refs during gestures and syncs to
 * React and App only on settle.
 */
export function useMapControls({
  cardRef,
  stageRef,
  camera,
  onCameraSettle,
  onSettle,
  onGesture,
  onRecenter,
}: UseMapControlsOptions): UseMapControlsResult {
  const [zoom, setZoom] = useState(() => camera.zoom);
  const [pan, setPan] = useState(() => ({ ...camera.pan }));
  const [fullscreen, setFullscreen] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const gesturingRef = useRef(false);
  const lastGestureAtRef = useRef(0);
  const settleTimer = useRef(0);
  const settleGen = useRef(0);
  const onCameraSettleRef = useRef(onCameraSettle);
  onCameraSettleRef.current = onCameraSettle;
  const onSettleRef = useRef(onSettle);
  onSettleRef.current = onSettle;
  const onGestureRef = useRef(onGesture);
  onGestureRef.current = onGesture;
  const onRecenterRef = useRef(onRecenter);
  onRecenterRef.current = onRecenter;

  const controlsRef = useRef<MapControls>({
    scheduleSettle: () => {},
    runSettle: () => {},
    cancelSettle: () => {},
    onCameraGesture: () => {},
    zoomBy: () => {},
    recenter: () => {},
    syncReactCamera: () => {},
    adoptCamera: () => {},
  });

  function adoptCamera(next: Camera) {
    zoomRef.current = next.zoom;
    panRef.current = { ...next.pan };
    setZoom(next.zoom);
    setPan({ ...next.pan });
  }

  function syncReactCamera() {
    const next: Camera = { zoom: zoomRef.current, pan: { ...panRef.current } };
    setZoom(next.zoom);
    setPan(next.pan);
    onCameraSettleRef.current(next);
  }

  function cancelSettle() {
    settleGen.current += 1;
    window.clearTimeout(settleTimer.current);
    settleTimer.current = 0;
  }

  function runSettle() {
    if (
      !mapSettleDue(
        gesturingRef.current,
        lastGestureAtRef.current,
        performance.now(),
        SETTLE_MS,
      )
    ) {
      scheduleSettle();
      return;
    }
    const generation = ++settleGen.current;
    gesturingRef.current = false;
    syncReactCamera();
    void onSettleRef.current?.({
      generation,
      isCurrent: () => generation === settleGen.current,
      zoomRef,
      panRef,
    });
  }

  function scheduleSettle(ms = SETTLE_MS) {
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = 0;
      const quiet = performance.now() - lastGestureAtRef.current;
      if (quiet < ms) {
        scheduleSettle(ms);
        return;
      }
      gesturingRef.current = false;
      runSettle();
    }, ms);
  }

  function onCameraGesture() {
    gesturingRef.current = true;
    lastGestureAtRef.current = performance.now();
    onGestureRef.current?.();
    scheduleSettle();
  }

  function zoomBy(delta: number) {
    const stage = stageRef.current;
    const target = zoomControlTarget(zoomRef.current, delta);
    if (!stage) {
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, target));
      zoomRef.current = next;
      setZoom(next);
      onCameraGesture();
      return;
    }
    const next = zoomToward(
      zoomRef.current,
      target,
      stage.clientWidth / 2,
      stage.clientHeight / 2,
      stage.clientWidth,
      stage.clientHeight,
      panRef.current,
    );
    zoomRef.current = next.zoom;
    panRef.current = next.pan;
    onCameraGesture();
  }

  function recenter() {
    panRef.current = { x: 0, y: 0 };
    onRecenterRef.current?.();
    onCameraGesture();
    scheduleSettle(0);
  }

  async function toggleFullscreen() {
    await toggleCardFullscreen(cardRef.current);
  }

  controlsRef.current = {
    scheduleSettle,
    runSettle,
    cancelSettle,
    onCameraGesture,
    zoomBy,
    recenter,
    syncReactCamera,
    adoptCamera,
  };

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
    if (typeof ResizeObserver === "undefined") return undefined;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
        setSizeTick((tick) => tick + 1);
      }, RESIZE_DEBOUNCE_MS);
    });
    observer.observe(stage);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [stageRef]);

  useEffect(() => {
    const onChange = () => {
      const active = document.fullscreenElement === cardRef.current;
      setFullscreen(active);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          setSizeTick((tick) => tick + 1);
        });
      });
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [cardRef]);

  useEffect(
    () => () => {
      window.clearTimeout(settleTimer.current);
      settleGen.current += 1;
    },
    [],
  );

  return {
    zoom,
    pan,
    zoomRef,
    panRef,
    gesturingRef,
    lastGestureAtRef,
    sizeTick,
    stageSize,
    fullscreen,
    toggleFullscreen,
    controls: controlsRef.current,
    controlsRef,
  };
}
