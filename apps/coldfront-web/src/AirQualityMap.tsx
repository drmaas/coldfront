import { useEffect, useRef, useState } from "react";
import { airArchiveHourLabel } from "../lib/airArchive";
import {
  airFrameHourLabel,
  airFrameKindLabel,
  airPollutantLabel,
  AIR_FRAME_KINDS,
  AIR_POLLUTANTS,
} from "../lib/airFrame";
import {
  aqiSwatchRgb,
  mapBackgroundCss,
  nextRadarSpeed,
  type AqiCategoryName,
} from "../lib/domain";
import { aqiShortLabel } from "./aqiShortLabel";
import { useAirArchivePlayback } from "./airArchivePlayback";
import { drawAirFrame, frameInView } from "./airFrameRender";
import { AirMonitorLayer, type AirMonitorLayerControls } from "./AirMonitorLayer";
import { airArchiveSliderAriaValueText } from "./airStationA11y";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  readView,
  zoomToward,
  type Camera,
  type View,
} from "./radarCamera";
import {
  pinchCamera,
  pointerCenter,
  pointerSpan,
  RADAR_STAGE_GESTURE,
  toggleCardFullscreen,
  wheelCameraGesture,
  zoomControlTarget,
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
  /** Day picked in the daily-peak list; selects that day's max grid. */
  maxDate?: string | null;
}

const SETTLE_MS = 50;

const LEGEND_CATEGORIES: AqiCategoryName[] = [
  "Good",
  "Moderate",
  "Unhealthy for Sensitive Groups",
  "Unhealthy",
  "Very Unhealthy",
  "Hazardous",
];

export function AirQualityMap({
  latitude,
  longitude,
  basemap,
  dark = false,
  camera,
  onCameraSettle,
  maxDate = null,
}: AirQualityMapProps) {
  const cardRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dialogMountRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pinOverlayRef = useRef<HTMLDivElement>(null);
  const monitorsRef = useRef<AirMonitorLayerControls | null>(null);
  const [zoom, setZoom] = useState(() => camera.zoom);
  const [pan, setPan] = useState(() => ({ ...camera.pan }));
  const [fullscreen, setFullscreen] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [frameCoverage, setFrameCoverage] = useState(true);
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
  const lastGestureAt = useRef(0);
  const withBasemap = basemap === "maptiler";
  const stageFill = mapBackgroundCss(dark);
  const scheduleDrawRef = useRef<() => void>(() => {});
  const playback = useAirArchivePlayback({
    latitude,
    longitude,
    maxDate,
    onDraw: () => scheduleDrawRef.current(),
  });
  const {
    frameStatus,
    frameHour,
    pollutant,
    shownPollutant,
    kind,
    shownKind,
    dailyDate,
    frameNote,
    archiveHours,
    shownHour,
    playing,
    setPlaying,
    speed,
    setSpeed,
    frameRef,
    frameImageRef,
    ensureFrame,
    selectHour,
    selectPollutant,
    selectKind,
  } = playback;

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
    drawAirFrame(
      context,
      view,
      latitude,
      longitude,
      zoomRef.current,
      panRef.current,
      frameRef.current,
      frameImageRef.current,
    );
    monitorsRef.current?.drawStations(context, view, zoomRef.current, panRef.current);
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
  scheduleDrawRef.current = scheduleDraw;

  const scheduleSettle = (ms = SETTLE_MS) => {
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      void runSettle();
    }, ms);
  };

  const onCameraGesture = () => {
    gesturingRef.current = true;
    // A popover pinned to screen coordinates cannot survive a camera move.
    monitorsRef.current?.closeDetail();
    lastGestureAt.current = performance.now();
    scheduleDraw();
    scheduleSettle();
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
    setFrameCoverage(frameInView(view, frameRef.current));
    void ensureFrame();
    monitorsRef.current?.loadStations(view);
  };

  apiRef.current = { scheduleDraw, scheduleSettle, onCameraGesture };

  useEffect(() => {
    // App resets camera on place change; adopt that shared view (no local zoom 7).
    zoomRef.current = camera.zoom;
    panRef.current = { ...camera.pan };
    setZoom(camera.zoom);
    setPan({ ...camera.pan });
    setFrameCoverage(true);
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
      timer = window.setTimeout(() => {
        setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
        setSizeTick((tick) => tick + 1);
      }, 100);
    });
    setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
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
      const next = wheelCameraGesture(
        event,
        rect,
        zoomRef.current,
        panRef.current,
        stage.clientWidth,
        stage.clientHeight,
      );
      zoomRef.current = next.zoom;
      panRef.current = next.pan;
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
      const next = pinchCamera(
        active,
        pointerSpan(pts[0], pts[1]),
        stage.clientWidth,
        stage.clientHeight,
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
    const target = zoomControlTarget(zoomRef.current, delta);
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
    await toggleCardFullscreen(cardRef.current);
  }

  const loadingOverlay = !ready ? "Loading air quality map…" : null;
  const shownLabel = airPollutantLabel(shownPollutant);
  const kindPrefix =
    shownKind === "current"
      ? ""
      : `${airFrameKindLabel(shownKind)}${shownKind === "daily-max" && dailyDate ? ` ${dailyDate}` : ""} · `;
  const caption =
    frameStatus === "unavailable"
      ? "Air quality map unavailable"
      : frameStatus === "loading"
        ? "Loading air quality map…"
        : !frameCoverage
          ? "No AQI coverage in this view"
          : frameHour !== null
            ? `AirNow AQI · ${kindPrefix}${shownLabel} · ${airFrameHourLabel(frameHour)}`
            : `AirNow AQI · ${kindPrefix}${shownLabel}`;

  const archiveSliderValueText = airArchiveSliderAriaValueText(shownHour, archiveHours);

  return (
    <section ref={cardRef} className="radar-card" aria-label="Air quality map">
      <div
        ref={stageRef}
        className="radar-stage"
        tabIndex={-1}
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
        <div ref={dialogMountRef} />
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
      <div className="air-frame-kinds" role="group" aria-label="AQI grid">
        {AIR_FRAME_KINDS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={kind === option}
            onClick={() => {
              void selectKind(option);
            }}
          >
            {airFrameKindLabel(option)}
          </button>
        ))}
      </div>
      <div className="air-frame-sources" role="group" aria-label="AQI layer">
        {AIR_POLLUTANTS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={pollutant === option}
            disabled={kind !== "current"}
            onClick={() => {
              void selectPollutant(option);
            }}
          >
            {airPollutantLabel(option)}
          </button>
        ))}
      </div>
      {kind === "current" && archiveHours.length > 0 ? (
        <div className="air-hours" role="group" aria-label="Archived AQI hours">
          <input
            type="range"
            min={0}
            max={archiveHours.length}
            value={
              shownHour === null
                ? archiveHours.length
                : Math.max(0, archiveHours.indexOf(shownHour))
            }
            aria-label="Archived AQI hour"
            aria-valuetext={archiveSliderValueText}
            onChange={(event) => {
              setPlaying(false);
              const index = Number(event.target.value);
              void selectHour(index >= archiveHours.length ? null : archiveHours[index]);
            }}
          />
          <span>{shownHour === null ? "Now" : airArchiveHourLabel(shownHour)}</span>
          {archiveHours.length >= 2 ? (
            <>
              <button
                type="button"
                className="pause"
                onClick={() => setPlaying((value) => !value)}
              >
                {playing ? "Pause" : "Play"}
              </button>
              <button
                type="button"
                className="radar-meta"
                aria-label={`Playback speed ${speed}×. Click to change.`}
                title="Playback speed"
                onClick={() => setSpeed((current) => nextRadarSpeed(current))}
              >
                {speed}×
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <AirMonitorLayer
        latitude={latitude}
        longitude={longitude}
        zoom={zoom}
        pan={pan}
        stageSize={stageSize}
        stageRef={stageRef}
        dialogMountRef={dialogMountRef}
        lastGestureAtRef={lastGestureAt}
        controlsRef={monitorsRef}
        onDrawRequest={scheduleDraw}
      />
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
              <span className="air-map-legend-label">{aqiShortLabel(category)}</span>
            </span>
          );
        })}
      </div>
      <p className="radar-caption">{caption}</p>
      {frameNote ? <p className="radar-caption air-frame-note">{frameNote}</p> : null}
      <p className="radar-note">
        {withBasemap
          ? "AirNow · EPA and state/local/tribal agencies · Basemap © MapTiler © OpenStreetMap contributors"
          : "AirNow · EPA and state/local/tribal agencies. Add a MapTiler key to show streets."}
      </p>
    </section>
  );
}
