import { describe, expect, it } from "vitest";
import {
  RADAR_STAGE_GESTURE,
  pinchCamera,
  pinchTargetZoom,
  pointerCenter,
  pointerSpan,
  radarGestureConfig,
  touchPoints,
  wheelCameraGesture,
  zoomControlTarget,
  type RadarViewMode,
} from "./radarGestures";

describe("radarGestureConfig", () => {
  const modes: RadarViewMode[] = ["flat", "relief", "fullscreen-flat", "fullscreen-relief"];

  it.each(modes)("%s enables pinch and pan with touch-action none", (mode) => {
    const config = radarGestureConfig(mode);
    expect(config).toEqual(RADAR_STAGE_GESTURE);
    expect(config.pinchZoomEnabled).toBe(true);
    expect(config.panEnabled).toBe(true);
    expect(config.touchAction).toBe("none");
  });
});

describe("pinchTargetZoom", () => {
  it("doubles span => +1 zoom step", () => {
    expect(pinchTargetZoom(6, 100, 200, 5, 11)).toBe(7);
  });

  it("halves span => -1 zoom step", () => {
    expect(pinchTargetZoom(6, 100, 50, 5, 11)).toBe(5);
  });

  it("clamps to min and max", () => {
    expect(pinchTargetZoom(5, 100, 400, 5, 11)).toBe(7);
    expect(pinchTargetZoom(5, 100, 10, 5, 11)).toBe(5);
    expect(pinchTargetZoom(11, 100, 400, 5, 11)).toBe(11);
  });

  it("ignores invalid span", () => {
    expect(pinchTargetZoom(6.5, 0, 120, 5, 11)).toBe(6.5);
  });
});

describe("pointerSpan and pointerCenter", () => {
  it("measures distance and midpoint", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 3, y: 4 };
    expect(pointerSpan(a, b)).toBe(5);
    expect(pointerCenter(a, b)).toEqual({ x: 1.5, y: 2 });
  });
});

describe("touchPoints", () => {
  it("reads client coordinates from a TouchList-like list", () => {
    const touches = [{ clientX: 10, clientY: 20 }, { clientX: 30, clientY: 40 }] as unknown as TouchList;
    expect(touchPoints(touches)).toEqual([
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);
  });
});

describe("wheelCameraGesture", () => {
  const rect = { left: 10, top: 20, height: 280 };
  const base = {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 210,
    clientY: 160,
  };

  it("pans on trackpad scroll without ctrl", () => {
    expect(
      wheelCameraGesture({ ...base, deltaX: 7, deltaY: -9 }, rect, 6, { x: 0, y: 0 }, 400, 280),
    ).toEqual({ zoom: 6, pan: { x: -7, y: 9 } });
  });

  it("zooms toward the pointer on ctrl scroll and classic wheel lines", () => {
    const pinch = wheelCameraGesture(
      { ...base, deltaY: 120, ctrlKey: true },
      rect,
      6,
      { x: 0, y: 0 },
      400,
      280,
    );
    expect(pinch.zoom).toBeLessThan(6);
    const line = wheelCameraGesture(
      { ...base, deltaY: 1, deltaMode: 1 },
      rect,
      6,
      { x: 0, y: 0 },
      400,
      280,
    );
    expect(line.zoom).toBeLessThan(6);
  });
});

describe("pinchCamera", () => {
  it("returns the start camera for an invalid span and zooms on a wider span", () => {
    const pan = { x: 4, y: 5 };
    const start = {
      startSpan: 100,
      startZoom: 6,
      startPan: pan,
      originX: 200,
      originY: 140,
    };
    expect(pinchCamera({ ...start, startSpan: 0 }, 200, 400, 280)).toEqual({
      zoom: 6,
      pan,
    });
    expect(pinchCamera(start, 200, 400, 280).zoom).toBeCloseTo(7);
  });
});

describe("zoomControlTarget", () => {
  it("steps to the next integer zoom in each direction", () => {
    expect(zoomControlTarget(6.2, 1)).toBe(7);
    expect(zoomControlTarget(6.2, -1)).toBe(6);
  });
});
