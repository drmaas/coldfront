import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { airArchiveHourLabel, airArchiveStamp } from "../lib/airArchive";
import {
  airFrameHourLabel,
  airFrameKindLabel,
  airPollutantLabel,
  AIR_FRAME_KINDS,
  AIR_POLLUTANTS,
  aqiForBucket,
  readAirFrame,
  type AirFrame,
  type AirFrameKind,
  type AirPollutant,
} from "../lib/airFrame";
import { shiftUtcDate, utcDate } from "../lib/airFrameSource";
import {
  parseAirStations,
  type AirStation,
} from "../lib/airStations";
import {
  aqiCategory,
  aqiSwatchRgb,
  mapBackgroundCss,
  nextRadarSpeed,
  webAirIntervalMs,
  type AqiCategoryName,
  type RadarSpeed,
} from "../lib/domain";
import { aqiShortLabel } from "./aqiShortLabel";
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
import {
  AIR_STATION_DIALOG_DESC_ID,
  AIR_STATION_DIALOG_TITLE_ID,
  airArchiveSliderAriaValueText,
  airStationDialogDescription,
  airStationListButtonLabel,
  restoreStationDetailFocus,
  shouldRestoreStationDetailFocus,
} from "./airStationA11y";
import { airStationSiteKey, stationHitsForView } from "./airStationMap";
import { playingAfterMotionChange, reducedMotionQuery } from "./radarAutoplay";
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
/** Wait before retrying a failed frame fetch. */
const FRAME_RETRY_MS = 5 * 60 * 1000;
/** Hold one frame for an hour, then ask for the next data hour. */
const FRAME_MAX_AGE_MS = 60 * 60 * 1000;
/**
 * Per-band strength of the wash. The wash blends onto the fixed light stage
 * fill, not the basemap, so each band reads the same in both themes. Clean air
 * stays pale; only the bands that carry a warning paint at full strength.
 */
const FRAME_ALPHA: Record<AqiCategoryName, number> = {
  Good: 0.28,
  Moderate: 0.45,
  "Unhealthy for Sensitive Groups": 0.52,
  Unhealthy: 0.56,
  "Very Unhealthy": 0.58,
  Hazardous: 0.6,
};
/** Ring markers, never filled: a filled marker would fight the band under it. */
const STATION_RADIUS = 4;
/** A click this close to a ring opens its popover. */
const STATION_HIT_PX = 12;
/** One observation request per viewport, refreshed no more than every ten minutes. */
const STATION_REFRESH_MS = 10 * 60 * 1000;

const LEGEND_CATEGORIES: AqiCategoryName[] = [
  "Good",
  "Moderate",
  "Unhealthy for Sensitive Groups",
  "Unhealthy",
  "Very Unhealthy",
  "Hazardous",
];

type FrameStatus = "loading" | "ready" | "unavailable";

/** One fetched layer, kept so switching back to a pollutant does not refetch it. */
type FrameEntry = {
  frame: AirFrame;
  image: HTMLCanvasElement | null;
  fetchedAt: number;
};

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
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pinOverlayRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(() => camera.zoom);
  const [pan, setPan] = useState(() => ({ ...camera.pan }));
  const [fullscreen, setFullscreen] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const [frameStatus, setFrameStatus] = useState<FrameStatus>("loading");
  const [frameHour, setFrameHour] = useState<number | null>(null);
  const [pollutant, setPollutant] = useState<AirPollutant>("combined");
  const [shownPollutant, setShownPollutant] = useState<AirPollutant>("combined");
  const [kind, setKind] = useState<AirFrameKind>("current");
  const [shownKind, setShownKind] = useState<AirFrameKind>("current");
  const [dailyDate, setDailyDate] = useState<string | null>(maxDate);
  const [frameNote, setFrameNote] = useState<string | null>(null);
  /** Archived hours, oldest first. Empty hides the timeline (nothing archived yet). */
  const [archiveHours, setArchiveHours] = useState<number[]>([]);
  /** The archived hour on screen; null means the live frame. */
  const [shownHour, setShownHour] = useState<number | null>(null);
  const shownHourRef = useRef<number | null>(null);
  /** Archived-hour playback loops only over the hours Coldfront kept. */
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<RadarSpeed>(1);
  /** Bumped per frame request so a slow reply cannot override a newer choice. */
  const requestTokenRef = useRef(0);
  const [stations, setStations] = useState<AirStation[]>([]);
  const [stationDetail, setStationDetail] = useState<{
    station: AirStation;
    x: number | null;
    y: number | null;
  } | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const stationDetailTriggerRef = useRef<HTMLElement | null>(null);
  const stationDialogRef = useRef<HTMLDivElement>(null);
  const stationDialogCloseRef = useRef<HTMLButtonElement>(null);
  const monitorsSummaryRef = useRef<HTMLElement>(null);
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
  const frameRef = useRef<AirFrame | null>(null);
  const frameImageRef = useRef<HTMLCanvasElement | null>(null);
  const framesRef = useRef(new Map<string, FrameEntry>());
  const pollutantRef = useRef(pollutant);
  pollutantRef.current = pollutant;
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const dailyDateRef = useRef<string | null>(maxDate);
  const stationsRef = useRef<AirStation[]>([]);
  const stationHitsRef = useRef<Array<{ station: AirStation; x: number; y: number }>>([]);
  const stationsKeyRef = useRef("");
  const stationsFetchedAtRef = useRef(0);
  const stationsLoadingRef = useRef(false);
  const frameStatusRef = useRef<FrameStatus>("loading");
  const frameLoadingRef = useRef(false);
  const frameFetchedAtRef = useRef(0);
  const frameRetryAtRef = useRef(0);
  const withBasemap = basemap === "maptiler";
  const stageFill = mapBackgroundCss(dark);

  const setFrameStatusTracked = (status: FrameStatus) => {
    frameStatusRef.current = status;
    setFrameStatus(status);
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
    drawStations(context, view);
    updatePinOverlay(view);
    setReady(true);
  };

  /** Rings for the monitors behind the heatmap, after the frame and under the pin. */
  const drawStations = (context: CanvasRenderingContext2D, view: View) => {
    const hits = stationHitsForView(
      stationsRef.current,
      latitude,
      longitude,
      zoomRef.current,
      panRef.current,
      view.cssWidth,
      view.cssHeight,
    );
    stationHitsRef.current = hits;
    if (hits.length === 0) return;
    context.save();
    context.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
    for (const hit of hits) {
      context.beginPath();
      context.arc(hit.x, hit.y, STATION_RADIUS + 1, 0, Math.PI * 2);
      context.strokeStyle = "rgba(255, 255, 255, 0.95)";
      context.lineWidth = 2;
      context.stroke();
      context.beginPath();
      context.arc(hit.x, hit.y, STATION_RADIUS, 0, Math.PI * 2);
      context.strokeStyle = "rgba(23, 37, 84, 0.9)";
      context.lineWidth = 1;
      context.stroke();
    }
    context.restore();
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

  const closeStationDetail = useCallback(
    (options?: { restoreFocus?: boolean; preferSummary?: boolean }) => {
      const restoreFocus = options?.restoreFocus ?? false;
      const trigger = stationDetailTriggerRef.current;
      const dialog = stationDialogRef.current;
      if (shouldRestoreStationDetailFocus(restoreFocus, dialog, document.activeElement)) {
        restoreStationDetailFocus(
          trigger,
          {
            listSummary: monitorsSummaryRef.current,
            mapStage: stageRef.current,
          },
          { preferSummary: options?.preferSummary },
        );
      }
      setStationDetail(null);
      stationDetailTriggerRef.current = null;
    },
    [],
  );

  const openStationDetail = useCallback(
    (
      station: AirStation,
      options: { x?: number; y?: number; trigger?: HTMLElement | null } = {},
    ) => {
      stationDetailTriggerRef.current = options.trigger ?? null;
      setStationDetail({
        station,
        x: options.x ?? null,
        y: options.y ?? null,
      });
    },
    [],
  );

  const onCameraGesture = () => {
    gesturingRef.current = true;
    // A popover pinned to screen coordinates cannot survive a camera move.
    closeStationDetail();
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
    setFrameCoverage(frameInView(view, frameRef.current));
    void ensureFrame();
    void loadStations(view);
  };

  /**
   * One observations request per viewport. A missing key is a 404 and hides the
   * layer; a failed request keeps the last markers rather than clearing them.
   */
  const loadStations = async (view: View) => {
    if (stationsLoadingRef.current) return;
    const bounds = viewportBounds(view);
    if (bounds.east - bounds.west > 80 || bounds.north - bounds.south > 45) return;
    const bbox = [bounds.west, bounds.south, bounds.east, bounds.north]
      .map((value) => value.toFixed(3))
      .join(",");
    const key = [bounds.west, bounds.south, bounds.east, bounds.north]
      .map((value) => value.toFixed(1))
      .join(",");
    if (key === stationsKeyRef.current && Date.now() - stationsFetchedAtRef.current < STATION_REFRESH_MS) {
      return;
    }
    stationsKeyRef.current = key;
    // Count the attempt, not only the success, so a failing route is not retried on every settle.
    stationsFetchedAtRef.current = Date.now();
    stationsLoadingRef.current = true;
    try {
      const response = await fetch(`/api/air-stations?bbox=${bbox}`);
      if (!response.ok) {
        if (response.status === 404) {
          stationsRef.current = [];
          setStations([]);
        }
        return;
      }
      const payload = (await response.json()) as { stations?: unknown };
      const parsed = parseAirStations(payload.stations);
      stationsRef.current = parsed;
      setStations(parsed);
      scheduleDraw();
    } catch {
      // Keep the last markers; the heatmap still works without them.
    } finally {
      stationsLoadingRef.current = false;
    }
  };

  const showFrameEntry = (entry: FrameEntry, hourSec: number | null = null) => {
    frameRef.current = entry.frame;
    frameImageRef.current = entry.image;
    frameFetchedAtRef.current = entry.fetchedAt;
    setFrameHour(entry.frame.hourSec);
    setShownPollutant(entry.frame.pollutant);
    setShownKind(entry.frame.kind);
    shownHourRef.current = hourSec;
    setShownHour(hourSec);
    setFrameStatusTracked("ready");
    scheduleDraw();
  };

  /** Valid date requested for a kind; null lets the Worker use its own default. */
  const dateForKind = (wanted: AirFrameKind): string | null => {
    if (wanted === "daily-max") return dailyDateRef.current ?? shiftUtcDate(utcDate(), -1);
    if (wanted === "forecast-today") return utcDate();
    if (wanted === "forecast-tomorrow") return shiftUtcDate(utcDate(), 1);
    return null;
  };

  /**
   * One frame serves the whole national grid, so each layer is fetched once an
   * hour. An archived hour or a dated forecast is immutable and kept under its
   * own key.
   */
  const fetchFrameEntry = async (
    wantedKind: AirFrameKind,
    wanted: AirPollutant,
    date: string | null,
    hourSec: number | null = null,
  ): Promise<FrameEntry | "missing" | null> => {
    const params = new URLSearchParams({ kind: wantedKind });
    // Forecast and daily-max grids are combined only.
    if (wantedKind === "current") params.set("pollutant", wanted);
    else if (date) params.set("date", date);
    if (hourSec !== null) params.set("hour", airArchiveStamp(hourSec));
    try {
      const response = await fetch(`/api/air-frame?${params.toString()}`);
      // A missing archived hour or an unpublished grid is its own state.
      if (response.status === 404) return "missing";
      if (!response.ok) throw new Error(`air frame ${response.status}`);
      const frame = await readAirFrame(await response.arrayBuffer());
      const entry: FrameEntry = {
        frame,
        image: smoothFrameCanvas(renderFrameCanvas(frame)),
        fetchedAt: Date.now(),
      };
      framesRef.current.set(frameKey(wantedKind, wanted, date, hourSec), entry);
      return entry;
    } catch {
      return null;
    }
  };

  /** Retained hours come from the archive index; without one the timeline stays hidden. */
  const loadArchiveHours = async (wanted: AirPollutant) => {
    try {
      const response = await fetch(`/api/air-frame/hours?pollutant=${wanted}`);
      if (!response.ok) return;
      const payload = (await response.json()) as { hours?: unknown };
      if (pollutantRef.current !== wanted) return;
      const hours = Array.isArray(payload.hours)
        ? payload.hours
            .filter((value): value is number => typeof value === "number" && Number.isFinite(value))
            .sort((a, b) => a - b)
        : [];
      setArchiveHours(hours);
    } catch {
      // Keep the live frame; a missing index only means no timeline.
    }
  };

  const ensureFrame = async () => {
    if (frameLoadingRef.current) return;
    // A camera settle must not pull a reader back to the live frame mid-scrub.
    if (shownHourRef.current !== null) return;
    // Forecast and daily-max layers load through selectKind.
    if (kindRef.current !== "current") return;
    const wanted = pollutantRef.current;
    const cached = framesRef.current.get(frameKey("current", wanted, null));
    if (cached && Date.now() - cached.fetchedAt < FRAME_MAX_AGE_MS) {
      if (frameRef.current !== cached.frame) showFrameEntry(cached);
      return;
    }
    if (!frameRef.current && performance.now() < frameRetryAtRef.current) return;
    // A scrub or a layer switch while this fetch runs must win over the live frame.
    const token = requestTokenRef.current;
    frameLoadingRef.current = true;
    try {
      const entry = await fetchFrameEntry("current", wanted, null, null);
      if (!entry || entry === "missing") {
        frameRetryAtRef.current = performance.now() + FRAME_RETRY_MS;
        if (!frameRef.current) setFrameStatusTracked("unavailable");
        return;
      }
      if (requestTokenRef.current === token) showFrameEntry(entry);
    } finally {
      frameLoadingRef.current = false;
    }
  };

  /**
   * Show one archived hour, or the live frame again with `null`.
   * A missing hour keeps the frame on screen and says so; it is never reported
   * as the map being unavailable.
   */
  const selectHour = async (hourSec: number | null) => {
    const wanted = pollutantRef.current;
    const token = ++requestTokenRef.current;
    setFrameNote(null);
    const cached = framesRef.current.get(frameKey("current", wanted, null, hourSec));
    if (cached) {
      showFrameEntry(cached, hourSec);
      return;
    }
    const result = await fetchFrameEntry("current", wanted, null, hourSec);
    if (requestTokenRef.current !== token) return;
    if (result && result !== "missing") {
      showFrameEntry(result, hourSec);
      return;
    }
    if (result === "missing") {
      setFrameNote(
        hourSec === null
          ? "The live grid is not archived · showing the last frame"
          : `${airArchiveHourLabel(hourSec)} is not archived · showing the last frame`,
      );
      return;
    }
    setFrameNote("Could not load that hour · showing the last frame");
  };

  /**
   * A failed pollutant never blanks a usable layer: the selector falls back to
   * the combined grid with a visible note. A failed combined frame keeps the
   * last frame on screen.
   */
  const selectPollutant = async (next: AirPollutant) => {
    if (next === pollutantRef.current) return;
    const token = ++requestTokenRef.current;
    setPlaying(false);
    setPollutant(next);
    pollutantRef.current = next;
    setFrameNote(null);
    shownHourRef.current = null;
    setShownHour(null);
    void loadArchiveHours(next);
    const cached = framesRef.current.get(frameKey("current", next, null));
    if (cached && Date.now() - cached.fetchedAt < FRAME_MAX_AGE_MS) {
      showFrameEntry(cached);
      return;
    }
    const entry = await fetchFrameEntry("current", next, null, null);
    if (requestTokenRef.current !== token) return;
    if (entry && entry !== "missing") {
      showFrameEntry(entry);
      return;
    }
    if (next !== "combined") {
      const label = airPollutantLabel(next);
      setPollutant("combined");
      pollutantRef.current = "combined";
      const combined = framesRef.current.get(frameKey("current", "combined", null));
      if (combined) {
        showFrameEntry(combined);
        setFrameNote(`${label} grid unavailable · showing combined`);
      } else {
        setFrameNote(`${label} grid unavailable · showing the last frame`);
      }
      return;
    }
    if (frameRef.current) {
      setFrameNote("Combined grid unavailable · showing the last frame");
    } else {
      setFrameStatusTracked("unavailable");
    }
  };

  /**
   * Switch the grid the map draws. Forecast and daily-max grids are combined
   * only, so the pollutant selector disables while one of them is shown. A
   * missing grid keeps the layer on screen and says which grid is missing.
   */
  const selectKind = async (next: AirFrameKind, force = false) => {
    if (next === kindRef.current && !force) return;
    const token = ++requestTokenRef.current;
    setPlaying(false);
    kindRef.current = next;
    setKind(next);
    setFrameNote(null);
    shownHourRef.current = null;
    setShownHour(null);
    const date = dateForKind(next);
    const cached = framesRef.current.get(frameKey(next, "combined", date));
    if (cached && Date.now() - cached.fetchedAt < FRAME_MAX_AGE_MS) {
      showFrameEntry(cached);
      return;
    }
    const result = await fetchFrameEntry(next, "combined", date);
    if (requestTokenRef.current !== token) return;
    if (result && result !== "missing") {
      showFrameEntry(result);
      return;
    }
    if (result === "missing") {
      setFrameNote(`${airFrameKindLabel(next)} grid is not published · showing the last frame`);
      return;
    }
    setFrameNote(`${airFrameKindLabel(next)} grid unavailable · showing the last frame`);
  };

  apiRef.current = { scheduleDraw, scheduleSettle, onCameraGesture };

  const selectHourRef = useRef(selectHour);
  selectHourRef.current = selectHour;

  /**
   * Play steps oldest to newest through the archived hours, then loops. Each
   * step waits for its frame, so a slow hour never lands out of order. Archived
   * hours stay cached, so later loops run at the chosen speed.
   */
  useEffect(() => {
    if (!playing) return undefined;
    if (archiveHours.length < 2) {
      setPlaying(false);
      return undefined;
    }
    const hours = archiveHours;
    const interval = webAirIntervalMs(speed);
    let cancelled = false;
    let timer = 0;
    const step = async () => {
      if (cancelled) return;
      const shown = shownHourRef.current;
      const index = shown === null ? -1 : hours.indexOf(shown);
      const next = hours[(index + 1) % hours.length];
      await selectHourRef.current(next);
      if (cancelled) return;
      timer = window.setTimeout(() => void step(), interval);
    };
    timer = window.setTimeout(() => void step(), interval);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [playing, speed, archiveHours]);

  useEffect(() => {
    const query = reducedMotionQuery();
    if (!query) return undefined;
    const onChange = () => setPlaying((current) => playingAfterMotionChange(current, query));
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    // A day picked in the daily-peak list shows that day's max grid.
    if (!maxDate) return;
    dailyDateRef.current = maxDate;
    setDailyDate(maxDate);
    void selectKind("daily-max", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxDate]);

  useEffect(() => {
    // App resets camera on place change; adopt that shared view (no local zoom 7).
    zoomRef.current = camera.zoom;
    panRef.current = { ...camera.pan };
    setZoom(camera.zoom);
    setPan({ ...camera.pan });
    frameRetryAtRef.current = 0;
    stationsKeyRef.current = "";
    stationsRef.current = [];
    stationsFetchedAtRef.current = 0;
    setStations([]);
    closeStationDetail();
    setFrameCoverage(true);
    setReady(false);
    shownHourRef.current = null;
    setShownHour(null);
    setPlaying(false);
    requestTokenRef.current += 1;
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
    // Warm the frame while the tab is idle so opening the map does not start it.
    const connection = (
      navigator as Navigator & { connection?: { saveData?: boolean } }
    ).connection;
    if (connection?.saveData) return undefined;
    let cancelled = false;
    const start = () => {
      if (cancelled) return;
      void loadArchiveHours(pollutantRef.current);
      void ensureFrame();
    };
    let cancel: () => void;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(start, { timeout: 2000 });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(start, 400);
      cancel = () => window.clearTimeout(id);
    }
    return () => {
      cancelled = true;
      cancel();
    };
    // Prefetch once per mount; ensureFrame guards repeats.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.(".air-station-dialog")) return;
      // A drag ends with a click; only a tap picks a marker.
      if (performance.now() - lastGestureAt.current < 150) return;
      const rect = stage.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      let nearest: { station: AirStation; x: number; y: number } | null = null;
      let best = STATION_HIT_PX;
      for (const hit of stationHitsRef.current) {
        const distance = Math.hypot(hit.x - x, hit.y - y);
        if (distance < best) {
          best = distance;
          nearest = hit;
        }
      }
      if (nearest) {
        openStationDetail(nearest.station, { x: nearest.x, y: nearest.y, trigger: stage });
      } else {
        closeStationDetail();
      }
    };
    stage.addEventListener("click", onClick);
    return () => stage.removeEventListener("click", onClick);
  }, [closeStationDetail, openStationDetail]);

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

  const monitorsInView = useMemo(
    () =>
      stationHitsForView(
        stations,
        latitude,
        longitude,
        zoom,
        pan,
        stageSize.width,
        stageSize.height,
      ).map((hit) => hit.station),
    [stations, latitude, longitude, zoom, pan, stageSize.width, stageSize.height],
  );

  const archiveSliderValueText = airArchiveSliderAriaValueText(shownHour, archiveHours);

  useEffect(() => {
    if (!stationDetail) return undefined;
    stationDialogCloseRef.current?.focus();
    const dialog = stationDialogRef.current;
    if (!dialog) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented) return;
      if (!dialog.contains(document.activeElement)) return;
      event.preventDefault();
      closeStationDetail({ restoreFocus: true });
    };
    dialog.addEventListener("keydown", onKeyDown);
    return () => dialog.removeEventListener("keydown", onKeyDown);
  }, [stationDetail, closeStationDetail]);

  const renderStationDialog = (positioned: boolean) => {
    if (!stationDetail) return null;
    const { station, x, y } = stationDetail;
    const onMap = positioned && x !== null && y !== null;
    const inList = !positioned && x === null && y === null;
    if (!onMap && !inList) return null;
    const detailLine = airStationDialogDescription(station);
    return (
      <div
        ref={stationDialogRef}
        role="dialog"
        aria-labelledby={AIR_STATION_DIALOG_TITLE_ID}
        aria-describedby={AIR_STATION_DIALOG_DESC_ID}
        className={
          onMap
            ? "air-station-popover air-station-dialog"
            : "air-station-popover air-station-dialog air-station-dialog-inline"
        }
        style={onMap ? { left: `${x}px`, top: `${y}px` } : undefined}
      >
        <button
          ref={stationDialogCloseRef}
          type="button"
          className="air-station-close"
          aria-label="Close monitor details"
          onClick={() => closeStationDetail({ restoreFocus: true })}
        >
          ×
        </button>
        <strong id={AIR_STATION_DIALOG_TITLE_ID}>{station.name}</strong>
        <span id={AIR_STATION_DIALOG_DESC_ID}>{detailLine}</span>
      </div>
    );
  };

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
        {renderStationDialog(true)}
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
      {stations.length > 0 ? (
        <details
          className="air-monitors"
          onToggle={(event) => {
            if (!event.currentTarget.open) {
              closeStationDetail({ restoreFocus: true, preferSummary: true });
            }
          }}
        >
          <summary ref={monitorsSummaryRef} className="air-monitors-summary">
            Monitors in view ({monitorsInView.length})
          </summary>
          <ul className="air-monitors-list">
            {monitorsInView.map((station) => (
              <li key={airStationSiteKey(station)}>
                <button
                  type="button"
                  className="air-monitor-row"
                  onClick={(event) => {
                    openStationDetail(station, { trigger: event.currentTarget });
                  }}
                >
                  {airStationListButtonLabel(station)}
                </button>
              </li>
            ))}
          </ul>
          {renderStationDialog(false)}
        </details>
      ) : null}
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

/** One cached layer per grid kind, pollutant, valid date, and archived hour. */
function frameKey(
  kind: AirFrameKind,
  pollutant: AirPollutant,
  date: string | null,
  hourSec: number | null = null,
): string {
  return `${kind}|${pollutant}|${date ?? ""}|${hourSec ?? ""}`;
}

/** Light stage fill that painted cells blend onto; see `FRAME_ALPHA`. */
const FRAME_BASE = (() => {
  const hex = mapBackgroundCss(false);
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ] as const;
})();

/** Painted AQI tiles, one byte per cell, mapped through the shared legend palette. */
function renderFrameCanvas(frame: AirFrame): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(frame.width, frame.height);
  const swatches = new Uint8Array(256 * 3);
  for (let bucket = 1; bucket < 256; bucket += 1) {
    const [r, g, b] = aqiSwatchRgb(aqiCategory(aqiForBucket(bucket, frame.aqiMax)));
    const alpha = Math.round(FRAME_ALPHA[aqiCategory(aqiForBucket(bucket, frame.aqiMax))] * 255);
    const under = 255 - alpha;
    swatches[bucket * 3] = Math.round((r * alpha + FRAME_BASE[0] * under) / 255);
    swatches[bucket * 3 + 1] = Math.round((g * alpha + FRAME_BASE[1] * under) / 255);
    swatches[bucket * 3 + 2] = Math.round((b * alpha + FRAME_BASE[2] * under) / 255);
  }
  const data = image.data;
  for (let index = 0; index < frame.cells.length; index += 1) {
    const bucket = frame.cells[index];
    if (bucket === 0) continue;
    const offset = index * 4;
    data[offset] = swatches[bucket * 3];
    data[offset + 1] = swatches[bucket * 3 + 1];
    data[offset + 2] = swatches[bucket * 3 + 2];
    data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Bilinear upscale of the painted cell grid. A GRIB cell is roughly 11 km wide
 * and covers a whole block of pixels, so drawing the packed frame raw shows
 * hard steps at every cell edge. One hardware-smoothed upscale turns those
 * steps into the ramps a continuous field should have. Cells with no reading
 * stay transparent through the interpolation, so the wash fades out at the
 * edge of monitor coverage instead of painting colour over it.
 */
const FRAME_SMOOTH_SCALE = 4;

function smoothFrameCanvas(source: HTMLCanvasElement | null): HTMLCanvasElement | null {
  if (!source) return null;
  const canvas = document.createElement("canvas");
  canvas.width = source.width * FRAME_SMOOTH_SCALE;
  canvas.height = source.height * FRAME_SMOOTH_SCALE;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  flattenFrameEdges(canvas);
  return canvas;
}

/**
 * Drop the semi-transparent rim the upscale leaves at the edge of coverage.
 * Such a pixel would blend the band with the basemap under it, which differs by
 * theme; resolve it against the same light fill as the cells instead.
 */
function flattenFrameEdges(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3] ?? 0;
    if (alpha === 0 || alpha === 255) continue;
    const under = 255 - alpha;
    for (let channel = 0; channel < 3; channel += 1) {
      data[offset + channel] = Math.round(
        ((data[offset + channel] ?? 0) * alpha + FRAME_BASE[channel] * under) / 255,
      );
    }
    data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

/** Reused layer that rows are composed into before one composite onto the map. */
let frameScratch: HTMLCanvasElement | null = null;

function scratchLayer(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const canvas = frameScratch ?? (frameScratch = document.createElement("canvas"));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas;
}

/**
 * Draw the AQI grid. Rows are evenly spaced in latitude, not in Mercator y, so
 * each row is projected on its own; one stretched drawImage would smear the
 * field by many kilometres between 20°N and 60°N.
 *
 * Rows land on whole device pixels and share one boundary, then the whole
 * layer composites once. The former half-pixel overlap doubled the alpha where
 * neighbouring rows met, which striped the field with brighter seams.
 */
function drawAirFrame(
  context: CanvasRenderingContext2D,
  view: View,
  latitude: number,
  longitude: number,
  zoom: number,
  pan: { x: number; y: number },
  frame: AirFrame | null,
  image: HTMLCanvasElement | null,
): void {
  if (!frame || !image) return;
  const northWest = pinMercator(frame.north, frame.west);
  const southEast = pinMercator(frame.south, frame.east);
  const topLeft = worldToScreen(
    latitude,
    longitude,
    zoom,
    pan,
    view.cssWidth,
    view.cssHeight,
    northWest.mx,
    northWest.my,
  );
  const bottomRight = worldToScreen(
    latitude,
    longitude,
    zoom,
    pan,
    view.cssWidth,
    view.cssHeight,
    southEast.mx,
    southEast.my,
  );
  const width = bottomRight.x - topLeft.x;
  const degrees = frame.north - frame.south;
  if (!(width > 0) || !(degrees > 0)) return;
  const screenY = (rowLatitude: number) => {
    const point = pinMercator(rowLatitude, longitude);
    return worldToScreen(
      latitude,
      longitude,
      zoom,
      pan,
      view.cssWidth,
      view.cssHeight,
      point.mx,
      point.my,
    ).y;
  };
  const ratio = view.ratio;
  const layerWidth = Math.max(1, Math.round(view.cssWidth * ratio));
  const layerHeight = Math.max(1, Math.round(view.cssHeight * ratio));
  const layer = scratchLayer(layerWidth, layerHeight);
  const layerContext = layer?.getContext("2d");
  if (!layer || !layerContext) return;
  layerContext.setTransform(1, 0, 0, 1, 0, 0);
  layerContext.clearRect(0, 0, layerWidth, layerHeight);
  layerContext.imageSmoothingEnabled = true;
  layerContext.imageSmoothingQuality = "high";
  const left = Math.round(topLeft.x * ratio);
  const right = Math.round((topLeft.x + width) * ratio);
  if (right <= left) return;
  const bandHeight = image.height / frame.height;
  for (let row = 0; row < frame.height; row += 1) {
    const rowNorth = frame.north - (degrees * row) / frame.height;
    const rowSouth = frame.north - (degrees * (row + 1)) / frame.height;
    const top = Math.round(screenY(rowNorth) * ratio);
    const bottom = Math.round(screenY(rowSouth) * ratio);
    if (bottom <= top || bottom < 0 || top > layerHeight) continue;
    layerContext.drawImage(
      image,
      0,
      row * bandHeight,
      image.width,
      bandHeight,
      left,
      top,
      right - left,
      bottom - top,
    );
  }
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(layer, 0, 0);
  context.restore();
}

function frameInView(view: View, frame: AirFrame | null): boolean {
  if (!frame) return false;
  const bounds = viewportBounds(view);
  return (
    bounds.west < frame.east &&
    bounds.east > frame.west &&
    bounds.south < frame.north &&
    bounds.north > frame.south
  );
}

function viewportBounds(view: View): {
  west: number;
  south: number;
  east: number;
  north: number;
} {
  const nw = screenToWorld(view, 0, 0);
  const ne = screenToWorld(view, view.cssWidth, 0);
  const sw = screenToWorld(view, 0, view.cssHeight);
  const se = screenToWorld(view, view.cssWidth, view.cssHeight);
  const corners = [nw, ne, sw, se].map((point) => mercatorToLonLat(point.mx, point.my));
  return {
    west: Math.min(...corners.map((corner) => corner.longitude)),
    east: Math.max(...corners.map((corner) => corner.longitude)),
    south: Math.min(...corners.map((corner) => corner.latitude)),
    north: Math.max(...corners.map((corner) => corner.latitude)),
  };
}

function mercatorToLonLat(mx: number, my: number): { longitude: number; latitude: number } {
  const longitude = mx * 360 - 180;
  const n = Math.PI - 2 * Math.PI * my;
  const latitude = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { longitude, latitude };
}
