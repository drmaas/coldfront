import { MAX_ZOOM, MIN_ZOOM, zoomToward, type Camera } from "./radarCamera";

/** CSS and behavior for the radar stage — shared across 2D, 3D, and fullscreen. */
export const RADAR_STAGE_GESTURE = {
  touchAction: "none",
  overscrollBehavior: "contain",
  /** Two-finger pinch on the stage adjusts map zoom (not browser/page zoom). */
  pinchZoomEnabled: true,
  /** One-finger drag on the stage pans the map. */
  panEnabled: true,
  /** Wheel without ctrl/meta pans; wheel with ctrl/meta or classic wheel zooms. */
  wheelZoomUsesCtrlOrMeta: true,
} as const;

export type RadarViewMode = "flat" | "relief" | "fullscreen-flat" | "fullscreen-relief";

/** Gesture flags are identical in every radar view mode; pinch is handled on the stage. */
export function radarGestureConfig(mode: RadarViewMode): typeof RADAR_STAGE_GESTURE {
  void mode;
  return RADAR_STAGE_GESTURE;
}

export function pointerSpan(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function pointerCenter(
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Snapshot live touches — preferred over PointerEvents for multi-finger pinch. */
export function touchPoints(touches: TouchList | ArrayLike<Touch>): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i < touches.length; i += 1) {
    const touch = touches[i];
    if (!touch) continue;
    points.push({ x: touch.clientX, y: touch.clientY });
  }
  return points;
}

/** Continuous zoom from an initial pinch span; `log2` keeps pinch speed even. */
export function pinchTargetZoom(
  startZoom: number,
  startSpan: number,
  currentSpan: number,
  minZoom: number,
  maxZoom: number,
): number {
  if (startSpan <= 0 || currentSpan <= 0 || !Number.isFinite(startZoom)) return startZoom;
  const target = startZoom + Math.log2(currentSpan / startSpan);
  return Math.min(maxZoom, Math.max(minZoom, target));
}

export interface WheelGestureEvent {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  clientX: number;
  clientY: number;
}

export interface WheelGestureRect {
  left: number;
  top: number;
  height: number;
}

const WHEEL_DELTA_PIXEL = 0;
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;

/** Wheel, trackpad scroll, and pinch-zoom camera step shared by both maps. */
export function wheelCameraGesture(
  event: WheelGestureEvent,
  rect: WheelGestureRect,
  zoom: number,
  pan: { x: number; y: number },
  width: number,
  height: number,
): Camera {
  const originX = event.clientX - rect.left;
  const originY = event.clientY - rect.top;
  const pinchZoom = event.ctrlKey || event.metaKey;
  const mouseWheelZoom =
    !pinchZoom && event.deltaMode !== WHEEL_DELTA_PIXEL && event.deltaX === 0;
  if (pinchZoom || mouseWheelZoom) {
    const pixels =
      event.deltaMode === WHEEL_DELTA_LINE
        ? event.deltaY * 16
        : event.deltaMode === WHEEL_DELTA_PAGE
          ? event.deltaY * rect.height
          : event.deltaY;
    return zoomToward(
      zoom,
      zoom - pixels * 0.008,
      originX,
      originY,
      width,
      height,
      pan,
    );
  }
  return { zoom, pan: { x: pan.x - event.deltaX, y: pan.y - event.deltaY } };
}

export interface PinchStart {
  startSpan: number;
  startZoom: number;
  startPan: { x: number; y: number };
  originX: number;
  originY: number;
}

/** Camera from the pinch start and the current two-pointer span. */
export function pinchCamera(
  active: PinchStart,
  currentSpan: number,
  width: number,
  height: number,
): Camera {
  if (active.startSpan <= 0) {
    return { zoom: active.startZoom, pan: active.startPan };
  }
  const targetZoom = pinchTargetZoom(
    active.startZoom,
    active.startSpan,
    currentSpan,
    MIN_ZOOM,
    MAX_ZOOM,
  );
  return zoomToward(
    active.startZoom,
    targetZoom,
    active.originX,
    active.originY,
    width,
    height,
    active.startPan,
  );
}

/** Integer zoom target for a +/- button, clamped later by `zoomToward` or caller. */
export function zoomControlTarget(zoom: number, delta: number): number {
  return delta > 0 ? Math.floor(zoom) + 1 : Math.ceil(zoom) - 1;
}

/** Toggle fullscreen on the map card; browsers may deny it without a gesture. */
export async function toggleCardFullscreen(card: HTMLElement | null): Promise<void> {
  if (!card) return;
  try {
    if (document.fullscreenElement === card) await document.exitFullscreen();
    else await card.requestFullscreen();
  } catch {
    // Browser may deny fullscreen without a user gesture or support.
  }
}