import { useEffect, useRef, useState } from "react";
import {
  AIR_MAP_MAX_SPAN_DEG,
  airNowContourDate,
  boundsEqual,
  mercatorToLonLat,
  parseAirContoursKml,
  requestBoundsForView,
  type AirContourRing,
  type AirMapBounds,
} from "../lib/airContours";
import { aqiSwatchRgb, mapBackgroundCss, type AqiCategoryName } from "../lib/domain";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  pinMercator,
  readView,
  screenToWorld,
  worldToScreen,
  zoomToward,
  type Camera,
  type View,
} from "./radarCamera";
import {
  pinchTargetZoom,
  pointerCenter,
  pointerSpan,
  RADAR_STAGE_GESTURE,
} from "./radarGestures";
import { pinCssAt } from "./radarPin";
import { drawPlacedTiles, fetchViewTiles, placeCachedTiles } from "./radarTiles";

interface AirQualityMapProps {
  latitude: number;
  longitude: number;
  basemap: "maptiler" | "none";
  dark?: boolean;
  /** Shared with Weather; App owns pan/zoom across tab switches. */
  camera: Camera;
  onCameraSettle: (camera: Camera) => void;
}

const SETTLE_MS = 50;
/** Wait before retrying the same bounds after AirNow/Worker failure. */
const CONTOUR_RETRY_MS = 5 * 60 * 1000;
const CONTOUR_ALPHA = 0.5;
const LEGEND_CATEGORIES: AqiCategoryName[] = [
  "Good",
  "Moderate",
  "Unhealthy for Sensitive Groups",
  "Unhealthy",
  "Very Unhealthy",
  "Hazardous",
];

type ContourStatus =
  | "loading"
  | "ready"
  | "empty"
  | "unavailable"
  | "rateLimited"
  | "workerLimited";

export function AirQualityMap({
  latitude,
  longitude,
  basemap,
  dark = false,
  camera,
  onCameraSettle,
}: AirQualityMapProps) {
  const cardRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pinOverlayRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(() => camera.zoom);
  const [pan, setPan] = useState(() => ({ ...camera.pan }));
  const [fullscreen, setFullscreen] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const [contourStatus, setContourStatus] = useState<ContourStatus>("loading");
  const [ready, setReady] = useState(false);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const onCameraSettleRef = useRef(onCameraSettle);
  onCameraSettleRef.current = onCameraSettle;
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const gesturingRef = useRef(false);
  const settleTimer = useRef(0);
  const settleGen = useRef(0);
  const drawRaf = useRef(0);
  const contoursRef = useRef<AirContourRing[]>([]);
  const fetchedBoundsRef = useRef<AirMapBounds | null>(null);
  const contourStatusRef = useRef<ContourStatus>("loading");
  const failureAtRef = useRef(0);
  const withBasemap = basemap === "maptiler";
  const stageFill = mapBackgroundCss(dark);

  const setContourStatusTracked = (status: ContourStatus) => {
    contourStatusRef.current = status;
    setContourStatus(status);
  };

  const apiRef = useRef<{
    scheduleDraw: () => void;
    scheduleSettle: (ms?: number) => void;
    onCameraGesture: () => void;
  }>({
    scheduleDraw: () => {},
    scheduleSettle: () => {},
    onCameraGesture: () => {},
  });

  const syncReactCamera = () => {
    const next: Camera = { zoom: zoomRef.current, pan: { ...panRef.current } };
    setZoom(next.zoom);
    setPan(next.pan);
    onCameraSettleRef.current(next);
  };

  const paint = () => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const view = readView(
      stage.clientWidth,
      stage.clientHeight,
      latitude,
      longitude,
      zoomRef.current,
      panRef.current,
      window.devicePixelRatio,
    );
    if (!view) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    canvas.width = Math.max(1, Math.round(view.cssWidth * view.ratio));
    canvas.height = Math.max(1, Math.round(view.cssHeight * view.ratio));
    context.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
    context.fillStyle = stageFill;
    context.fillRect(0, 0, view.cssWidth, view.cssHeight);
    context.save();
    context.scale(view.scale, view.scale);
    context.imageSmoothingEnabled = Math.abs(view.scale - 1) > 0.001;
    const placed = placeCachedTiles(view, withBasemap, "", {
      dark,
      includeRadar: false,
    });
    drawPlacedTiles(context, placed, "base");
    context.restore();
    drawContours(context, view, latitude, longitude, zoomRef.current, panRef.current, contoursRef.current);
    updatePinOverlay(view);
    setReady(true);
  };

  const updatePinOverlay = (view: View) => {
    const pin = pinOverlayRef.current;
    if (!pin) return;
    const pos = pinCssAt(
      latitude,
      longitude,
      zoomRef.current,
      panRef.current,
      view.cssWidth,
      view.cssHeight,
    );
    pin.style.display = "block";
    pin.style.transform = `translate(${pos.x}px, ${pos.y}px) translate(-50%, -100%)`;
  };

  const scheduleDraw = () => {
    if (drawRaf.current) return;
    drawRaf.current = window.requestAnimationFrame(() => {
      drawRaf.current = 0;
      paint();
    });
  };

  const scheduleSettle = (ms = SETTLE_MS) => {
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      void runSettle();
    }, ms);
  };

  const onCameraGesture = () => {
    gesturingRef.current = true;
    lastGesture();
    scheduleDraw();
    scheduleSettle();
  };

  const lastGestureAt = useRef(0);
  const lastGesture = () => {
    lastGestureAt.current = performance.now();
  };

  const runSettle = async () => {
    const gen = ++settleGen.current;
    gesturingRef.current = false;
    syncReactCamera();
    const stage = stageRef.current;
    if (!stage) return;
    const view = readView(
      stage.clientWidth,
      stage.clientHeight,
      latitude,
      longitude,
      zoomRef.current,
      panRef.current,
      window.devicePixelRatio,
    );
    if (!view) return;
    await fetchViewTiles(view, withBasemap, "", 0, 0, dark, false);
    if (gen !== settleGen.current) return;
    paint();
    await ensureContours(view, gen);
  };

  const ensureContours = async (view: View, gen: number) => {
    const viewport = viewportBounds(view);
    const needed = requestBoundsForView(
      viewport,
      longitude,
      latitude,
      AIR_MAP_MAX_SPAN_DEG,
    );
    // Compare the clamped request box, not the raw viewport. At zoom 5 the
    // viewport is wider than AIR_MAP_MAX_SPAN_DEG, so it never sits inside the
    // fetched box and would refetch every settle.
    if (fetchedBoundsRef.current && boundsEqual(fetchedBoundsRef.current, needed)) {
      const failed =
        contourStatusRef.current === "rateLimited" ||
        contourStatusRef.current === "workerLimited" ||
        contourStatusRef.current === "unavailable";
      const retryReady = failed && performance.now() - failureAtRef.current >= CONTOUR_RETRY_MS;
      if (!retryReady) {
        // Keep the real status (do not rewrite failures to "empty").
        setContourStatus(contourStatusRef.current);
        paint();
        return;
      }
      fetchedBoundsRef.current = null;
    }
    setContourStatusTracked("loading");
    const params = new URLSearchParams({
      west: String(needed.west),
      south: String(needed.south),
      east: String(needed.east),
      north: String(needed.north),
      // Bust browser cache each UTC hour; Worker still stamps its own DATE.
      DATE: airNowContourDate(),
    });
    try {
      const response = await fetch(`/api/air-map?${params}`);
      if (gen !== settleGen.current) return;
      if (!response.ok) {
        const body = await response.text();
        contoursRef.current = [];
        // Keep the request box so settle/resize does not hammer AirNow (429).
        fetchedBoundsRef.current = needed;
        failureAtRef.current = performance.now();
        let status: ContourStatus = "unavailable";
        if (response.status === 429) {
          status =
            body.trim() === "air quality map rate limited" ? "rateLimited" : "workerLimited";
        }
        setContourStatusTracked(status);
        paint();
        return;
      }
      const kml = await response.text();
      if (gen !== settleGen.current) return;
      contoursRef.current = parseAirContoursKml(kml);
      fetchedBoundsRef.current = needed;
      failureAtRef.current = 0;
      setContourStatusTracked(contoursRef.current.length > 0 ? "ready" : "empty");
      paint();
    } catch {
      if (gen !== settleGen.current) return;
      contoursRef.current = [];
      fetchedBoundsRef.current = needed;
      failureAtRef.current = performance.now();
      setContourStatusTracked("unavailable");
      paint();
    }
  };

  apiRef.current = { scheduleDraw, scheduleSettle, onCameraGesture };

  useEffect(() => {
    // App resets camera on place change; adopt that shared view (no local zoom 7).
    zoomRef.current = camera.zoom;
    panRef.current = { ...camera.pan };
    setZoom(camera.zoom);
    setPan({ ...camera.pan });
    contoursRef.current = [];
    fetchedBoundsRef.current = null;
    failureAtRef.current = 0;
    setContourStatusTracked("loading");
    setReady(false);
    scheduleSettle(0);
    return () => {
      settleGen.current += 1;
      window.clearTimeout(settleTimer.current);
      if (drawRaf.current) {
        window.cancelAnimationFrame(drawRaf.current);
        drawRaf.current = 0;
      }
    };
    // camera: only re-seed on place change, not every settle from App
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latitude, longitude]);

  useEffect(() => {
    scheduleSettle(0);
    return () => {
      settleGen.current += 1;
      window.clearTimeout(settleTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [withBasemap, dark, sizeTick]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return undefined;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSizeTick((tick) => tick + 1), 100);
    });
    observer.observe(stage);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const onChange = () => {
      const active = document.fullscreenElement === cardRef.current;
      setFullscreen(active);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => setSizeTick((tick) => tick + 1));
      });
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const originX = event.clientX - rect.left;
      const originY = event.clientY - rect.top;
      const pinchZoom = event.ctrlKey || event.metaKey;
      const mouseWheelZoom =
        !pinchZoom && event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL && event.deltaX === 0;
      if (pinchZoom || mouseWheelZoom) {
        const pixels =
          event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? event.deltaY * 16
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? event.deltaY * rect.height
              : event.deltaY;
        const next = zoomToward(
          zoomRef.current,
          zoomRef.current - pixels * 0.008,
          originX,
          originY,
          stage.clientWidth,
          stage.clientHeight,
          panRef.current,
        );
        zoomRef.current = next.zoom;
        panRef.current = next.pan;
        apiRef.current.onCameraGesture();
        return;
      }
      panRef.current = { x: panRef.current.x - event.deltaX, y: panRef.current.y - event.deltaY };
      apiRef.current.onCameraGesture();
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;

    type Point = { x: number; y: number };
    type Pinch = {
      startSpan: number;
      startZoom: number;
      startPan: { x: number; y: number };
      originX: number;
      originY: number;
    };
    let pinch: Pinch | null = null;
    let touchOwns = false;
    const touchPointers = new Map<number, Point>();
    let mouseDrag: { pointerId: number; x: number; y: number; panX: number; panY: number } | null =
      null;

    const blockedTarget = (target: EventTarget | null) =>
      (target as Element | null)?.closest?.(".zoom-controls, button, input, a");

    const beginPinch = (pts: Point[]) => {
      if (pts.length < 2) return;
      const rect = stage.getBoundingClientRect();
      const center = pointerCenter(pts[0], pts[1]);
      drag.current = null;
      pinch = {
        startSpan: pointerSpan(pts[0], pts[1]),
        startZoom: zoomRef.current,
        startPan: { ...panRef.current },
        originX: center.x - rect.left,
        originY: center.y - rect.top,
      };
    };

    const applyPinch = (pts: Point[]) => {
      if (pts.length < 2) return;
      if (!pinch) beginPinch(pts);
      const active = pinch;
      if (!active || active.startSpan <= 0) return;
      const span = pointerSpan(pts[0], pts[1]);
      const targetZoom = pinchTargetZoom(
        active.startZoom,
        active.startSpan,
        span,
        MIN_ZOOM,
        MAX_ZOOM,
      );
      const next = zoomToward(
        active.startZoom,
        targetZoom,
        active.originX,
        active.originY,
        stage.clientWidth,
        stage.clientHeight,
        active.startPan,
      );
      zoomRef.current = next.zoom;
      panRef.current = next.pan;
      apiRef.current.onCameraGesture();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (blockedTarget(event.target)) return;
      if (event.pointerType === "touch") {
        touchOwns = true;
        touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        stage.setPointerCapture(event.pointerId);
        const pts = [...touchPointers.values()];
        if (pts.length >= 2) beginPinch(pts);
        else if (pts.length === 1) {
          drag.current = {
            x: pts[0].x,
            y: pts[0].y,
            panX: panRef.current.x,
            panY: panRef.current.y,
          };
        }
        return;
      }
      if (touchOwns) return;
      mouseDrag = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        panX: panRef.current.x,
        panY: panRef.current.y,
      };
      stage.setPointerCapture(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch" && touchPointers.has(event.pointerId)) {
        touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const pts = [...touchPointers.values()];
        if (pts.length >= 2) {
          applyPinch(pts);
          return;
        }
        if (pts.length === 1 && drag.current) {
          panRef.current = {
            x: drag.current.panX + (pts[0].x - drag.current.x),
            y: drag.current.panY + (pts[0].y - drag.current.y),
          };
          apiRef.current.onCameraGesture();
        }
        return;
      }
      if (!mouseDrag || mouseDrag.pointerId !== event.pointerId) return;
      panRef.current = {
        x: mouseDrag.panX + (event.clientX - mouseDrag.x),
        y: mouseDrag.panY + (event.clientY - mouseDrag.y),
      };
      apiRef.current.onCameraGesture();
    };

    const endPointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        touchPointers.delete(event.pointerId);
        if (touchPointers.size === 0) {
          touchOwns = false;
          drag.current = null;
          pinch = null;
        } else if (touchPointers.size === 1) {
          pinch = null;
          const pts = [...touchPointers.values()];
          drag.current = {
            x: pts[0].x,
            y: pts[0].y,
            panX: panRef.current.x,
            panY: panRef.current.y,
          };
        }
        return;
      }
      if (mouseDrag?.pointerId === event.pointerId) mouseDrag = null;
    };

    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointermove", onPointerMove);
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);
    return () => {
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", endPointer);
      stage.removeEventListener("pointercancel", endPointer);
    };
  }, []);

  function zoomBy(delta: number) {
    const stage = stageRef.current;
    const target = delta > 0 ? Math.floor(zoomRef.current) + 1 : Math.ceil(zoomRef.current) - 1;
    if (!stage) {
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, target));
      zoomRef.current = next;
      setZoom(next);
      apiRef.current.onCameraGesture();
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
    apiRef.current.onCameraGesture();
  }

  function recenter() {
    panRef.current = { x: 0, y: 0 };
    apiRef.current.onCameraGesture();
    apiRef.current.scheduleSettle(0);
  }

  async function toggleFullscreen() {
    const card = cardRef.current;
    if (!card) return;
    if (document.fullscreenElement === card) {
      await document.exitFullscreen();
      return;
    }
    await card.requestFullscreen();
  }

  const loadingOverlay = !ready ? "Loading air quality map…" : null;
  const contourNote =
    contourStatus === "rateLimited"
      ? "AirNow contour limit reached — try again in a bit"
      : contourStatus === "workerLimited"
        ? "Too many requests — try again shortly"
        : contourStatus === "unavailable"
          ? "Air quality map unavailable"
          : contourStatus === "empty"
            ? "No contours in this view"
            : contourStatus === "loading"
              ? "Loading contours…"
              : null;

  return (
    <section ref={cardRef} className="radar-card" aria-label="Air quality map">
      <div
        ref={stageRef}
        className="radar-stage"
        style={{
          touchAction: RADAR_STAGE_GESTURE.touchAction,
          overscrollBehavior: RADAR_STAGE_GESTURE.overscrollBehavior,
        }}
      >
        <canvas ref={canvasRef} className="radar-overlay" />
        {loadingOverlay ? <div className="radar-placeholder">{loadingOverlay}</div> : null}
        <div ref={pinOverlayRef} className="radar-location-pin" aria-hidden style={{ display: "none" }}>
          <svg width="28" height="36" viewBox="-14 -24 28 24" role="presentation">
            <path
              d="M0 0 C-11 -8 -9 -22 0 -22 C9 -22 11 -8 0 0 Z"
              fill="#e11d48"
              stroke="#fff"
              strokeWidth="4"
              strokeLinejoin="round"
            />
            <circle cx="0" cy="-13" r="3.2" fill="#fff" />
          </svg>
        </div>
        <div className="zoom-controls">
          <button type="button" onClick={() => zoomBy(1)} aria-label="Zoom in">
            +
          </button>
          <button type="button" onClick={() => zoomBy(-1)} aria-label="Zoom out">
            −
          </button>
          <button
            type="button"
            disabled={Math.hypot(pan.x, pan.y) < 0.5}
            onClick={(event) => {
              recenter();
              event.currentTarget.blur();
            }}
            aria-label="Recenter on ZIP"
            title="Recenter on ZIP"
          >
            ⊕
          </button>
          <button
            type="button"
            onClick={() => {
              void toggleFullscreen();
            }}
            aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            title={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          >
            {fullscreen ? "×" : "⛶"}
          </button>
        </div>
      </div>
      <div className="air-map-legend" aria-label="AQI categories">
        {LEGEND_CATEGORIES.map((category) => {
          const [r, g, b] = aqiSwatchRgb(category);
          return (
            <span key={category} className="air-map-legend-item" title={category}>
              <span
                className="air-swatch air-map-legend-swatch"
                style={{ backgroundColor: `rgb(${r}, ${g}, ${b})` }}
                aria-hidden="true"
              />
              <span className="air-map-legend-label">{shortCategory(category)}</span>
            </span>
          );
        })}
      </div>
      <p className="radar-caption">
        Current AirNow combined AQI contours
        {contourNote ? ` · ${contourNote}` : ""}
      </p>
      <p className="radar-note">
        {withBasemap
          ? "Contours © AirNow · Basemap © MapTiler © OpenStreetMap contributors"
          : "Contours © AirNow. Add a MapTiler key to show streets."}
      </p>
    </section>
  );
}

function viewportBounds(view: View): AirMapBounds {
  const nw = mercatorToLonLat(screenToWorld(view, 0, 0).mx, screenToWorld(view, 0, 0).my);
  const ne = mercatorToLonLat(
    screenToWorld(view, view.cssWidth, 0).mx,
    screenToWorld(view, view.cssWidth, 0).my,
  );
  const sw = mercatorToLonLat(
    screenToWorld(view, 0, view.cssHeight).mx,
    screenToWorld(view, 0, view.cssHeight).my,
  );
  const se = mercatorToLonLat(
    screenToWorld(view, view.cssWidth, view.cssHeight).mx,
    screenToWorld(view, view.cssWidth, view.cssHeight).my,
  );
  return {
    west: Math.min(nw.longitude, sw.longitude, ne.longitude, se.longitude),
    east: Math.max(nw.longitude, sw.longitude, ne.longitude, se.longitude),
    south: Math.min(nw.latitude, sw.latitude, ne.latitude, se.latitude),
    north: Math.max(nw.latitude, sw.latitude, ne.latitude, se.latitude),
  };
}

function drawContours(
  context: CanvasRenderingContext2D,
  view: View,
  latitude: number,
  longitude: number,
  zoom: number,
  pan: { x: number; y: number },
  contours: AirContourRing[],
) {
  if (contours.length === 0) return;
  context.save();
  context.globalAlpha = CONTOUR_ALPHA;
  for (const contour of contours) {
    const [r, g, b] = aqiSwatchRgb(contour.category);
    context.beginPath();
    let started = false;
    for (const point of contour.ring) {
      const { mx, my } = pinMercator(point.latitude, point.longitude);
      const screen = worldToScreen(
        latitude,
        longitude,
        zoom,
        pan,
        view.cssWidth,
        view.cssHeight,
        mx,
        my,
      );
      if (!started) {
        context.moveTo(screen.x, screen.y);
        started = true;
      } else {
        context.lineTo(screen.x, screen.y);
      }
    }
    if (!started) continue;
    context.closePath();
    context.fillStyle = `rgb(${r}, ${g}, ${b})`;
    context.fill();
  }
  context.restore();
}

function shortCategory(category: AqiCategoryName): string {
  switch (category) {
    case "Unhealthy for Sensitive Groups":
      return "USG";
    case "Very Unhealthy":
      return "Very";
    default:
      return category;
  }
}
