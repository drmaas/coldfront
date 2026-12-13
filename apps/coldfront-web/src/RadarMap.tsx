import { useEffect, useMemo, useRef, useState } from "react";
import {
  LIVE_TILE_MARGIN,
  mapBackgroundCss,
  nextRadarLookback,
  nextRadarSpeed,
  webRadarFramesFor,
  webRadarIntervalMs,
  type RadarLookback,
  type RadarSpeed,
} from "../lib/domain";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  TILE,
  readView,
  snapshotTransform,
  zoomToward,
  type BoardTransform,
  type Camera,
  type View,
} from "./radarCamera";
import { RadarRelief } from "./RadarRelief";
import {
  pinchTargetZoom,
  pointerCenter,
  pointerSpan,
  RADAR_STAGE_GESTURE,
  touchPoints,
} from "./radarGestures";
import {
  echoGrid,
  sampleEchoes,
  webgl2Available,
  type EchoSample,
  type ReliefScene,
} from "./radarRelief";
import {
  initialRadarPlaying,
  playingAfterMotionChange,
  reducedMotionQuery,
} from "./radarAutoplay";
import {
  allowRadarZoomFallbacks,
  enqueueLookbackMissing,
  playbackWaitTick,
  resolveDeferredFrameIndex,
  revalidateReadyOffsets,
} from "./radarPlayback";
import {
  frameForShownOffset,
  nextFrameAfterShown,
  radarCaptionAndClock,
} from "./radarShownFrame";
import { pinCssAt } from "./radarPin";
import {
  drawPlacedTiles,
  fetchRadarLayers,
  placeCachedTiles,
  prefetchAround,
  requestLiveTiles,
  setRadarTileGesturing,
  offsetPlaybackReady,
  viewRadarReady,
  type PlacedTile,
} from "./radarTiles";

interface RadarMapProps {
  latitude: number;
  longitude: number;
  basemap: "maptiler" | "none";
  /** Resolved color scheme; dark pulls MapTiler `dataviz-v4-dark` tiles. */
  dark?: boolean;
  timeZone?: string | null;
  /** Shared with Air quality; App owns pan/zoom across tab switches. */
  camera: Camera;
  onCameraSettle: (camera: Camera) => void;
}

const SETTLE_MS = 50;
const LIVE_FETCH_MS = 120;
const RELIEF_REBUILD_MS = 100;

type RadarMode = "flat" | "relief";

export function RadarMap({
  latitude,
  longitude,
  basemap,
  dark = false,
  timeZone,
  camera,
  onCameraSettle,
}: RadarMapProps) {
  const cardRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pinOverlayRef = useRef<HTMLDivElement>(null);
  const glOk = useMemo(() => webgl2Available(), []);
  const [lookback, setLookback] = useState<RadarLookback>(1);
  const [speed, setSpeed] = useState<RadarSpeed>(1);
  const frames = useMemo(() => webRadarFramesFor(lookback), [lookback]);
  const [index, setIndex] = useState(() => webRadarFramesFor(1).length - 1);
  const [playing, setPlaying] = useState(initialRadarPlaying);
  const playingRef = useRef(playing);
  const [, setReadyTick] = useState(0);
  const [zoom, setZoom] = useState(() => camera.zoom);
  const [pan, setPan] = useState(() => ({ ...camera.pan }));
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const [lookbackKick, setLookbackKick] = useState(0);
  const [mode, setMode] = useState<RadarMode>("flat");
  const [echoes, setEchoes] = useState<EchoSample[]>([]);
  const [echoCols, setEchoCols] = useState(200);
  const [echoRows, setEchoRows] = useState(120);
  const [ground, setGround] = useState<ImageData | null>(null);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const onCameraSettleRef = useRef(onCameraSettle);
  onCameraSettleRef.current = onCameraSettle;
  const modeRef = useRef(mode);
  const shownOffsetRef = useRef(0);
  const lookbackForIndexRef = useRef(lookback);
  const readyOffsetsRef = useRef(new Set<number>());
  const pendingOffsetsRef = useRef(new Set<number>());
  /** Stall-skipped offsets; lookback must not re-queue them into pending. */
  const abandonedOffsetsRef = useRef(new Set<number>());
  const lookbackFetchGen = useRef(0);
  const lookbackFetchInflight = useRef(false);
  const playbackWaitStartedAt = useRef(0);
  const wheelRaf = useRef(0);
  const drawRaf = useRef(0);
  const settleTimer = useRef(0);
  const settleGen = useRef(0);
  const gesturingRef = useRef(false);
  const deferredOffsetRef = useRef<number | null>(null);
  const framesRef = useRef(frames);
  const lastGestureAt = useRef(0);
  const lastLiveFetchAt = useRef(0);
  const lastReliefRebuildAt = useRef(0);
  const reliefRebuildInflight = useRef(false);
  const reliefBoardCamera = useRef<Camera | null>(null);
  const flatReadyRef = useRef(false);
  const boardTransformRef = useRef<BoardTransform>({ scale: 1, tx: 0, ty: 0 });
  const reliefBufferRef = useRef<HTMLCanvasElement | null>(null);
  const reliefSceneRef = useRef<ReliefScene | null>(null);
  const reliefRecenter = useRef<(() => void) | null>(null);
  const zoomPrefetchFloor = useRef<number | null>(null);
  // Keep shown offset across lookback changes. Do not sample frames[oldIndex]
  // after the list swaps — that would pick the wrong minute.
  framesRef.current = frames;
  if (lookbackForIndexRef.current === lookback && frames[index]) {
    shownOffsetRef.current = frames[index].offsetMinutes;
  }
  const shownFrame = frameForShownOffset(frames, shownOffsetRef.current);
  const shownLayerRef = useRef(shownFrame.layer);
  shownLayerRef.current = shownFrame.layer;
  const nextFrame = nextFrameAfterShown(frames, shownOffsetRef.current);
  const { caption: shownCaption, clock: clockLabel } = radarCaptionAndClock(
    frames,
    shownOffsetRef.current,
    timeZone,
  );
  const oldestLabel = frames[0]?.label ?? "55 min ago";
  const intervalMs = webRadarIntervalMs(speed);
  const withBasemap = basemap === "maptiler";
  const relief = mode === "relief" && glOk;
  const settleArgsRef = useRef({
    latitude,
    longitude,
    withBasemap,
    dark,
    stageFill: mapBackgroundCss(dark),
    layer: shownFrame.layer,
    offsetMinutes: shownFrame.offsetMinutes,
    nextLayer: nextFrame.layer,
    glOk,
  });
  const apiRef = useRef<{
    scheduleDraw: () => void;
    scheduleSettle: (ms?: number) => void;
    onCameraGesture: () => void;
  }>({
    scheduleDraw: () => {},
    scheduleSettle: () => {},
    onCameraGesture: () => {},
  });
  // zoomRef/panRef are the live camera during gestures. Do not write them from
  // React state here — a stale setState would yank the map back mid-pan.
  modeRef.current = mode;
  settleArgsRef.current = {
    latitude,
    longitude,
    withBasemap,
    dark,
    stageFill: mapBackgroundCss(dark),
    layer: shownFrame.layer,
    offsetMinutes: shownFrame.offsetMinutes,
    nextLayer: nextFrame.layer,
    glOk,
  };

  const syncReactCamera = () => {
    const next: Camera = { zoom: zoomRef.current, pan: { ...panRef.current } };
    setZoom(next.zoom);
    setPan(next.pan);
    onCameraSettleRef.current(next);
  };

  playingRef.current = playing;

  const applyReliefBoardTransform = () => {
    const board = reliefBoardCamera.current;
    const stage = stageRef.current;
    if (!board || !stage) {
      boardTransformRef.current = { scale: 1, tx: 0, ty: 0 };
      return;
    }
    boardTransformRef.current = snapshotTransform(
      board,
      { zoom: zoomRef.current, pan: panRef.current },
      stage.clientWidth,
      stage.clientHeight,
    );
  };

  const syncPinOverlay = () => {
    const pinEl = pinOverlayRef.current;
    const stage = stageRef.current;
    if (!pinEl || !stage || modeRef.current === "relief") {
      if (pinEl) pinEl.style.display = "none";
      return;
    }
    const pinCss = pinCssAt(
      settleArgsRef.current.latitude,
      settleArgsRef.current.longitude,
      zoomRef.current,
      panRef.current,
      stage.clientWidth,
      stage.clientHeight,
    );
    pinEl.style.display = "block";
    pinEl.style.transform = `translate(${pinCss.x}px, ${pinCss.y}px) translate(-50%, -100%)`;
  };

  const ensureBuffer = (
    slot: { current: HTMLCanvasElement | null },
    width: number,
    height: number,
  ): HTMLCanvasElement => {
    let canvas = slot.current;
    if (!canvas) {
      canvas = document.createElement("canvas");
      slot.current = canvas;
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return canvas;
  };

  const liveView = (): View | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    return readView(
      stage.clientWidth,
      stage.clientHeight,
      settleArgsRef.current.latitude,
      settleArgsRef.current.longitude,
      zoomRef.current,
      panRef.current,
      window.devicePixelRatio || 1,
    );
  };

  const kickLiveFetch = (view: View) => {
    const now = performance.now();
    if (now - lastLiveFetchAt.current < LIVE_FETCH_MS) return;
    lastLiveFetchAt.current = now;
    const args = settleArgsRef.current;
    requestLiveTiles(
      view,
      args.withBasemap,
      args.layer,
      () => {
        apiRef.current.scheduleDraw();
      },
      LIVE_TILE_MARGIN,
      args.dark,
    );
  };

  const maybePrefetchZoomNeighbors = () => {
    const stage = stageRef.current;
    if (!stage) return;
    const floor = Math.floor(zoomRef.current);
    if (zoomPrefetchFloor.current === floor) return;
    zoomPrefetchFloor.current = floor;
    const args = settleArgsRef.current;
    prefetchAround(
      stage.clientWidth,
      stage.clientHeight,
      args.latitude,
      args.longitude,
      zoomRef.current,
      panRef.current,
      args.withBasemap,
      args.layer,
      args.nextLayer,
      window.devicePixelRatio || 1,
      args.dark,
    );
  };

  const rebuildRelief = (view: View, camera: Camera, force: boolean) => {
    const now = performance.now();
    if (!force && reliefRebuildInflight.current) return;
    if (!force && now - lastReliefRebuildAt.current < RELIEF_REBUILD_MS) {
      applyReliefBoardTransform();
      return;
    }
    lastReliefRebuildAt.current = now;
    reliefRebuildInflight.current = true;
    const args = settleArgsRef.current;
    const overscan: View = {
      ...view,
      left: view.left - LIVE_TILE_MARGIN,
      top: view.top - LIVE_TILE_MARGIN,
      viewWidth: view.viewWidth + 2 * LIVE_TILE_MARGIN * TILE,
      viewHeight: view.viewHeight + 2 * LIVE_TILE_MARGIN * TILE,
      cssWidth: view.cssWidth + 2 * LIVE_TILE_MARGIN * TILE * view.scale,
      cssHeight: view.cssHeight + 2 * LIVE_TILE_MARGIN * TILE * view.scale,
    };
    const offsetReady = viewRadarReady(view, args.layer);
    const placed = placeCachedTiles(overscan, args.withBasemap, args.layer, {
      radarFallbacks: allowRadarZoomFallbacks(gesturingRef.current, offsetReady),
      dark: args.dark,
    });
    const overW = Math.round(overscan.cssWidth * overscan.ratio);
    const overH = Math.round(overscan.cssHeight * overscan.ratio);
    const viewW = Math.round(view.cssWidth * view.ratio);
    const viewH = Math.round(view.cssHeight * view.ratio);
    const buffer = ensureBuffer(reliefBufferRef, overW, overH);
    const context = buffer.getContext("2d", { willReadFrequently: true });
    if (!context) {
      reliefRebuildInflight.current = false;
      return;
    }
    context.setTransform(overscan.ratio * overscan.scale, 0, 0, overscan.ratio * overscan.scale, 0, 0);
    context.imageSmoothingEnabled = Math.abs(overscan.scale - 1) > 0.001;
    context.fillStyle = args.stageFill;
    context.fillRect(0, 0, overscan.viewWidth, overscan.viewHeight);
    drawPlacedTiles(context, placed, "base");
    context.setTransform(1, 0, 0, 1, 0, 0);
    // Paint with margin for edge coverage between rebuilds, then crop to the stage.
    const cropX = Math.max(0, Math.round((overW - viewW) / 2));
    const cropY = Math.max(0, Math.round((overH - viewH) / 2));
    const ground = context.getImageData(cropX, cropY, viewW, viewH);
    const radarFull = mosaicRadar(placed, overscan);
    let echoes: EchoSample[] = [];
    let cols = 200;
    let rows = 120;
    if (radarFull) {
      const radarCrop = document.createElement("canvas");
      radarCrop.width = viewW;
      radarCrop.height = viewH;
      const radarCtx = radarCrop.getContext("2d", { willReadFrequently: true });
      if (radarCtx) {
        radarCtx.drawImage(radarFull.canvas, cropX, cropY, viewW, viewH, 0, 0, viewW, viewH);
        const radarImage = radarCtx.getImageData(0, 0, viewW, viewH);
        const grid = echoGrid(radarImage.width, radarImage.height);
        cols = grid.cols;
        rows = grid.rows;
        echoes = sampleEchoes(radarImage, cols, rows);
      }
    }
    const drewRadar = placed.some((tile) => tile.kind === "radar" && tile.source);
    reliefSceneRef.current = {
      ground,
      echoes,
      cols,
      rows,
    };
    reliefBoardCamera.current = { zoom: camera.zoom, pan: { ...camera.pan } };
    boardTransformRef.current = { scale: 1, tx: 0, ty: 0 };
    setEchoes(echoes);
    setEchoCols(cols);
    setEchoRows(rows);
    setGround(ground);
    if (drewRadar) {
      if (offsetPlaybackReady(true, view, args.layer)) {
        if (!flatReadyRef.current) {
          flatReadyRef.current = true;
          setReady(true);
          setFailed(false);
        }
        readyOffsetsRef.current.add(args.offsetMinutes);
        pendingOffsetsRef.current.delete(args.offsetMinutes);
        abandonedOffsetsRef.current.delete(args.offsetMinutes);
      } else {
        readyOffsetsRef.current.delete(args.offsetMinutes);
        if (!abandonedOffsetsRef.current.has(args.offsetMinutes)) {
          pendingOffsetsRef.current.add(args.offsetMinutes);
        }
        if (gesturingRef.current && !flatReadyRef.current) {
          flatReadyRef.current = true;
          setReady(true);
          setFailed(false);
        }
      }
    } else if (!flatReadyRef.current) {
      setFailed(true);
    }
    reliefRebuildInflight.current = false;
  };

  const drawLive = () => {
    drawRaf.current = 0;
    const args = settleArgsRef.current;
    const view = liveView();
    if (!view) return;
    const camera: Camera = { zoom: zoomRef.current, pan: { ...panRef.current } };
    kickLiveFetch(view);
    maybePrefetchZoomNeighbors();

    if (modeRef.current === "relief" && args.glOk) {
      rebuildRelief(view, camera, !gesturingRef.current);
      syncPinOverlay();
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = Math.round(view.cssWidth * view.ratio);
    const height = Math.round(view.cssHeight * view.ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const offsetReady = viewRadarReady(view, args.layer);
    const radarFallbacks = allowRadarZoomFallbacks(gesturingRef.current, offsetReady);
    // First load: wait for full coverage before radar is the picture.
    // After a prior ready frame (or during gesture): paint exact tiles only when pending.
    const paintRadar = gesturingRef.current || offsetReady || flatReadyRef.current;
    const placed = placeCachedTiles(view, args.withBasemap, args.layer, {
      radarFallbacks,
      dark: args.dark,
    });
    context.setTransform(view.ratio * view.scale, 0, 0, view.ratio * view.scale, 0, 0);
    context.imageSmoothingEnabled = Math.abs(view.scale - 1) > 0.001;
    context.fillStyle = args.stageFill;
    context.fillRect(0, 0, view.viewWidth, view.viewHeight);
    drawPlacedTiles(context, placed, "base");
    // Echoes blend onto the light fill, so dark mode cannot dim the colours.
    const drewRadar = paintRadar ? drawPlacedTiles(context, placed, "radar", true) : false;
    if (offsetReady) {
      if (!flatReadyRef.current) {
        flatReadyRef.current = true;
        setReady(true);
        setFailed(false);
      }
      readyOffsetsRef.current.add(args.offsetMinutes);
      pendingOffsetsRef.current.delete(args.offsetMinutes);
      abandonedOffsetsRef.current.delete(args.offsetMinutes);
    } else {
      readyOffsetsRef.current.delete(args.offsetMinutes);
      if (!abandonedOffsetsRef.current.has(args.offsetMinutes)) {
        pendingOffsetsRef.current.add(args.offsetMinutes);
      }
      if (gesturingRef.current && drewRadar && !flatReadyRef.current) {
        flatReadyRef.current = true;
        setReady(true);
        setFailed(false);
      }
    }
    syncPinOverlay();
  };

  const scheduleDraw = () => {
    if (!drawRaf.current) drawRaf.current = window.requestAnimationFrame(drawLive);
  };

  const runSettle = () => {
    const stage = stageRef.current;
    if (!stage) return;
    if (gesturingRef.current || performance.now() - lastGestureAt.current < SETTLE_MS) {
      scheduleSettle();
      return;
    }
    const args = settleArgsRef.current;
    const gen = ++settleGen.current;
    gesturingRef.current = false;
    setRadarTileGesturing(false);
    zoomPrefetchFloor.current = null;
    const deferredIndex = resolveDeferredFrameIndex(
      framesRef.current,
      playingRef.current,
      deferredOffsetRef.current,
    );
    if (deferredIndex !== null) {
      setIndex(deferredIndex);
    }
    deferredOffsetRef.current = null;
    syncReactCamera();
    scheduleDraw();
    if (gen !== settleGen.current) return;
    prefetchAround(
      stage.clientWidth,
      stage.clientHeight,
      args.latitude,
      args.longitude,
      zoomRef.current,
      panRef.current,
      args.withBasemap,
      args.layer,
      args.nextLayer,
      window.devicePixelRatio || 1,
      args.dark,
    );
  };

  const scheduleSettle = (ms = SETTLE_MS) => {
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      const quiet = performance.now() - lastGestureAt.current;
      if (quiet < ms) {
        scheduleSettle(ms);
        return;
      }
      gesturingRef.current = false;
      runSettle();
    }, ms);
  };

  const onCameraGesture = () => {
    gesturingRef.current = true;
    setRadarTileGesturing(true);
    lastGestureAt.current = performance.now();
    scheduleDraw();
    if (!wheelRaf.current) {
      wheelRaf.current = window.requestAnimationFrame(() => {
        wheelRaf.current = 0;
      });
    }
    scheduleSettle();
  };

  apiRef.current = { scheduleDraw, scheduleSettle, onCameraGesture };

  useEffect(() => {
    setReady(false);
    setFailed(false);
    flatReadyRef.current = false;
    // App resets camera on place change; adopt that shared view.
    zoomRef.current = camera.zoom;
    panRef.current = { ...camera.pan };
    setZoom(camera.zoom);
    setPan({ ...camera.pan });
    setEchoes([]);
    setGround(null);
    reliefSceneRef.current = null;
    reliefBoardCamera.current = null;
    boardTransformRef.current = { scale: 1, tx: 0, ty: 0 };
    zoomPrefetchFloor.current = null;
    readyOffsetsRef.current.clear();
    pendingOffsetsRef.current.clear();
    abandonedOffsetsRef.current.clear();
    playbackWaitStartedAt.current = 0;
    lookbackFetchGen.current += 1;
    lookbackFetchInflight.current = false;
    // camera: only re-seed on place/theme change, not every settle from App
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latitude, longitude, basemap, dark]);

  useEffect(() => {
    // New camera or frame list: allow previously stalled offsets to be fetched again.
    abandonedOffsetsRef.current.clear();
  }, [zoom, pan, sizeTick, lookback, frames]);

  useEffect(
    () => () => {
      setRadarTileGesturing(false);
    },
    [],
  );

  useEffect(() => {
    if (!glOk && mode === "relief") setMode("flat");
  }, [glOk, mode]);

  useEffect(() => {
    syncPinOverlay();
  }, [mode, pan, zoom, ready, sizeTick]);

  useEffect(() => {
    const allowed = new Set(frames.map((item) => item.offsetMinutes));
    for (const offset of [...readyOffsetsRef.current]) {
      if (!allowed.has(offset)) readyOffsetsRef.current.delete(offset);
    }
    for (const offset of [...pendingOffsetsRef.current]) {
      if (!allowed.has(offset)) pendingOffsetsRef.current.delete(offset);
    }
    if (lookbackForIndexRef.current !== lookback) {
      lookbackForIndexRef.current = lookback;
      const nextIndex = frames.findIndex((item) => item.offsetMinutes === shownOffsetRef.current);
      setIndex(nextIndex >= 0 ? nextIndex : frames.length - 1);
    }
    const stage = stageRef.current;
    if (!stage) return undefined;
    const view = readView(
      stage.clientWidth,
      stage.clientHeight,
      latitude,
      longitude,
      zoomRef.current,
      panRef.current,
      window.devicePixelRatio || 1,
    );
    if (!view) return undefined;
    // Zoom/pan settle updates React camera; drop stale ready offsets at the new view.
    const layerByOffset = new Map(frames.map((item) => [item.offsetMinutes, item.layer]));
    revalidateReadyOffsets(
      readyOffsetsRef.current,
      pendingOffsetsRef.current,
      frames.map((item) => item.offsetMinutes),
      (offsetMinutes) => {
        const layer = layerByOffset.get(offsetMinutes);
        return layer !== undefined && viewRadarReady(view, layer);
      },
    );
    for (const item of frames) {
      if (viewRadarReady(view, item.layer)) {
        readyOffsetsRef.current.add(item.offsetMinutes);
        pendingOffsetsRef.current.delete(item.offsetMinutes);
        abandonedOffsetsRef.current.delete(item.offsetMinutes);
      }
    }
    const missing = frames.filter((item) => {
      if (readyOffsetsRef.current.has(item.offsetMinutes)) return false;
      return !viewRadarReady(view, item.layer);
    });
    if (missing.length === 0) {
      setReadyTick((tick) => tick + 1);
      return undefined;
    }
    // Stall-abandoned offsets stay out of pending so Play can skip a multi-frame gap.
    enqueueLookbackMissing(
      pendingOffsetsRef.current,
      missing.map((item) => item.offsetMinutes),
      abandonedOffsetsRef.current,
    );
    const fetchLayers = missing
      .filter((item) => !abandonedOffsetsRef.current.has(item.offsetMinutes))
      .map((item) => item.layer);
    if (fetchLayers.length === 0) {
      setReadyTick((tick) => tick + 1);
      return undefined;
    }
    const gen = ++lookbackFetchGen.current;
    lookbackFetchInflight.current = true;
    void fetchRadarLayers(view, fetchLayers, shownLayerRef.current).then(() => {
      if (gen !== lookbackFetchGen.current) return;
      lookbackFetchInflight.current = false;
      // Re-read camera: pan/zoom/resize may have moved while tiles downloaded.
      const liveStage = stageRef.current;
      const liveView = liveStage
        ? readView(
            liveStage.clientWidth,
            liveStage.clientHeight,
            latitude,
            longitude,
            zoomRef.current,
            panRef.current,
            window.devicePixelRatio || 1,
          )
        : null;
      const check = liveView ?? view;
      for (const item of missing) {
        if (viewRadarReady(check, item.layer)) {
          readyOffsetsRef.current.add(item.offsetMinutes);
          pendingOffsetsRef.current.delete(item.offsetMinutes);
          abandonedOffsetsRef.current.delete(item.offsetMinutes);
        }
        // else leave in pending (unless abandoned) so Wait can kick another pass
      }
      setReadyTick((tick) => tick + 1);
      apiRef.current.scheduleDraw();
    });
    return undefined;
    // zoom/pan: invalidate stale ready after settle (camera React state updates then).
  }, [lookback, frames, latitude, longitude, basemap, dark, sizeTick, lookbackKick, zoom, pan]);

  useEffect(() => {
    const query = reducedMotionQuery();
    if (!query) return undefined;
    const onMotionChange = () => {
      setPlaying((current) => playingAfterMotionChange(current, query));
    };
    onMotionChange();
    query.addEventListener("change", onMotionChange);
    return () => query.removeEventListener("change", onMotionChange);
  }, []);

  useEffect(() => {
    if (!playing) {
      playbackWaitStartedAt.current = 0;
      return undefined;
    }
    const offsets = frames.map((item) => item.offsetMinutes);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      let kickLookback = false;
      const runWaitTick = (shown: number) => {
        const waitedMs =
          playbackWaitStartedAt.current > 0 ? performance.now() - playbackWaitStartedAt.current : 0;
        const tick = playbackWaitTick(
          offsets,
          readyOffsetsRef.current,
          pendingOffsetsRef.current,
          abandonedOffsetsRef.current,
          shown,
          waitedMs,
          lookbackFetchInflight.current,
        );
        if (tick.resetWaitClock) {
          playbackWaitStartedAt.current =
            tick.step.kind === "wait" ? performance.now() : 0;
        }
        if (tick.kickLookback) kickLookback = true;
        return tick.step;
      };
      const advance = () => {
        setIndex((current) => {
          const shown = frames[current]?.offsetMinutes ?? offsets[offsets.length - 1] ?? 0;
          const step = runWaitTick(shown);
          if (step.kind === "wait" || step.kind === "stay") return current;
          const next = frames.findIndex((item) => item.offsetMinutes === step.offsetMinutes);
          return next >= 0 ? next : current;
        });
      };
      if (gesturingRef.current) {
        const current = frames.findIndex((item) => item.offsetMinutes === shownOffsetRef.current);
        const shown = frames[current >= 0 ? current : frames.length - 1]?.offsetMinutes ?? 0;
        const step = runWaitTick(shown);
        if (step.kind === "advance") {
          deferredOffsetRef.current = step.offsetMinutes;
        }
        if (kickLookback) setLookbackKick((kick) => kick + 1);
        return;
      }
      advance();
      if (kickLookback) setLookbackKick((kick) => kick + 1);
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [playing, frames, intervalMs]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return undefined;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setSizeTick((tick) => tick + 1);
      }, 100);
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
        requestAnimationFrame(() => {
          setSizeTick((tick) => tick + 1);
        });
      });
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Settle on place, frame, size, mode — not on every pan/zoom tick.
  useEffect(() => {
    window.clearTimeout(settleTimer.current);
    if (gesturingRef.current) {
      scheduleSettle();
      return undefined;
    }
    void runSettle();
    return () => {
      settleGen.current += 1;
      window.clearTimeout(settleTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- gesture settle uses scheduleSettle
  }, [latitude, longitude, shownFrame.layer, shownFrame.offsetMinutes, withBasemap, dark, sizeTick, relief]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const originX = event.clientX - rect.left;
      const originY = event.clientY - rect.top;
      const pinchZoom = event.ctrlKey || event.metaKey;
      const mouseWheelZoom = !pinchZoom && event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL && event.deltaX === 0;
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
    return () => {
      stage.removeEventListener("wheel", onWheel);
    };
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
    let gestureRaf = 0;
    let touchOwns = false;
    const touchPointers = new Map<number, Point>();
    let mouseDrag: { pointerId: number; x: number; y: number; panX: number; panY: number } | null =
      null;

    const blockedTarget = (target: EventTarget | null) =>
      (target as Element | null)?.closest?.(".zoom-controls, button, input, a");

    const flushPanZoom = () => {
      gestureRaf = 0;
    };

    const scheduleFlush = () => {
      gesturingRef.current = true;
      setRadarTileGesturing(true);
      lastGestureAt.current = performance.now();
      if (!gestureRaf) gestureRaf = window.requestAnimationFrame(flushPanZoom);
      apiRef.current.scheduleDraw();
      apiRef.current.scheduleSettle();
    };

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
      scheduleFlush();
    };

    const beginOneFingerPan = (pt: Point) => {
      pinch = null;
      drag.current = { x: pt.x, y: pt.y, panX: panRef.current.x, panY: panRef.current.y };
    };

    const applyOneFingerPan = (pt: Point) => {
      const start = drag.current;
      if (!start) return;
      panRef.current = {
        x: start.panX + pt.x - start.x,
        y: start.panY + pt.y - start.y,
      };
      scheduleFlush();
    };

    const syncTouchPointerGesture = () => {
      const pts = [...touchPointers.values()];
      if (pts.length >= 2) {
        applyPinch(pts);
        return;
      }
      if (pts.length === 1) {
        if (!drag.current || pinch) beginOneFingerPan(pts[0]);
        else applyOneFingerPan(pts[0]);
        return;
      }
      pinch = null;
      drag.current = null;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (blockedTarget(event.target)) return;
      touchOwns = true;
      touchPointers.clear();
      const pts = touchPoints(event.touches);
      if (pts.length >= 2) {
        event.preventDefault();
        beginPinch(pts);
        return;
      }
      if (pts.length === 1) beginOneFingerPan(pts[0]);
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!touchOwns) return;
      if (blockedTarget(event.target) && !drag.current && !pinch) return;
      const pts = touchPoints(event.touches);
      if (pts.length >= 2) {
        event.preventDefault();
        applyPinch(pts);
        return;
      }
      if (pts.length === 1 && drag.current) {
        event.preventDefault();
        applyOneFingerPan(pts[0]);
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (!touchOwns) return;
      const pts = touchPoints(event.touches);
      if (pts.length >= 2) {
        beginPinch(pts);
        return;
      }
      pinch = null;
      if (pts.length === 1) beginOneFingerPan(pts[0]);
      else {
        drag.current = null;
        touchOwns = false;
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || event.shiftKey) return;
      if (blockedTarget(event.target)) return;

      if (event.pointerType === "touch") {
        if (touchOwns) return;
        touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (touchPointers.size === 1) beginOneFingerPan({ x: event.clientX, y: event.clientY });
        else if (touchPointers.size >= 2) beginPinch([...touchPointers.values()]);
        return;
      }

      mouseDrag = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        panX: panRef.current.x,
        panY: panRef.current.y,
      };
      drag.current = { x: event.clientX, y: event.clientY, panX: panRef.current.x, panY: panRef.current.y };
      try {
        stage.setPointerCapture(event.pointerId);
      } catch {
        // Some browsers reject capture on unsupported targets.
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        if (touchOwns || !touchPointers.has(event.pointerId)) return;
        event.preventDefault();
        touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        syncTouchPointerGesture();
        return;
      }
      if (!mouseDrag || mouseDrag.pointerId !== event.pointerId) return;
      panRef.current = {
        x: mouseDrag.panX + event.clientX - mouseDrag.x,
        y: mouseDrag.panY + event.clientY - mouseDrag.y,
      };
      scheduleFlush();
    };

    const endPointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        if (touchOwns || !touchPointers.has(event.pointerId)) return;
        touchPointers.delete(event.pointerId);
        const pts = [...touchPointers.values()];
        if (pts.length >= 2) beginPinch(pts);
        else if (pts.length === 1) beginOneFingerPan(pts[0]);
        else {
          pinch = null;
          drag.current = null;
        }
        return;
      }
      if (!mouseDrag || mouseDrag.pointerId !== event.pointerId) return;
      mouseDrag = null;
      drag.current = null;
      try {
        if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release failures.
      }
    };

    stage.addEventListener("touchstart", onTouchStart, { passive: false });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd);
    stage.addEventListener("touchcancel", onTouchEnd);
    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointermove", onPointerMove, { passive: false });
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);
    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchEnd);
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", endPointer);
      stage.removeEventListener("pointercancel", endPointer);
      if (gestureRaf) window.cancelAnimationFrame(gestureRaf);
      // Must clear the ref after cancel. Strict Mode remounts reuse the ref; a
      // leftover id makes scheduleDraw think a frame is pending and never paints.
      if (drawRaf.current) {
        window.cancelAnimationFrame(drawRaf.current);
        drawRaf.current = 0;
      }
      pinch = null;
      mouseDrag = null;
      touchOwns = false;
      touchPointers.clear();
      drag.current = null;
    };
  }, []);

  async function toggleFullscreen() {
    const card = cardRef.current;
    if (!card) return;
    try {
      if (document.fullscreenElement === card) await document.exitFullscreen();
      else await card.requestFullscreen();
    } catch {
      // Browser may deny fullscreen without a user gesture or support.
    }
  }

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
    reliefRecenter.current?.();
    apiRef.current.onCameraGesture();
    apiRef.current.scheduleSettle(0);
  }

  return (
    <section ref={cardRef} className="radar-card" aria-label="Radar">
      <div
        ref={stageRef}
        className="radar-stage"
        style={{
          touchAction: RADAR_STAGE_GESTURE.touchAction,
          overscrollBehavior: RADAR_STAGE_GESTURE.overscrollBehavior,
        }}
      >
        <canvas
          ref={canvasRef}
          className={`radar-overlay${relief ? " radar-overlay-hidden" : ""}`}
          aria-hidden={relief}
        />
        {relief && ready && ground && (
          <RadarRelief
            echoes={echoes}
            cols={echoCols}
            rows={echoRows}
            ground={ground}
            empty={echoes.length === 0}
            boardTransformRef={boardTransformRef}
            sceneRef={reliefSceneRef}
            onRecenterRef={(fn) => {
              reliefRecenter.current = fn;
            }}
          />
        )}
        {(!ready || (relief && !ground)) && (
          <div className="radar-placeholder">{failed ? "Radar tiles unavailable" : "Loading radar…"}</div>
        )}
        <div
          ref={pinOverlayRef}
          className="radar-location-pin"
          aria-hidden
          style={{ display: "none" }}
        >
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
        <div className="radar-clock" aria-live="polite">
          {clockLabel}
        </div>
        <div className="zoom-controls">
          {glOk && (
            <button
              type="button"
              className="mode-toggle"
              aria-pressed={relief}
              aria-label={relief ? "Switch to flat radar" : "Switch to relief radar"}
              title={relief ? "Flat" : "Relief"}
              onClick={() => setMode((current) => (current === "flat" ? "relief" : "flat"))}
            >
              {relief ? "3D" : "2D"}
            </button>
          )}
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
      <div className="radar-controls">
        <button
          type="button"
          className="radar-meta"
          aria-label={`Lookback ${lookback}h. Click to change.`}
          title={`Lookback ${lookback}h · ${oldestLabel}`}
          onClick={() => setLookback((current) => nextRadarLookback(current))}
        >
          {lookback}h
        </button>
        <input
          type="range"
          min={0}
          max={frames.length - 1}
          value={index}
          aria-label="Radar time"
          onChange={(event) => {
            setPlaying(false);
            deferredOffsetRef.current = null;
            setIndex(Number(event.target.value));
          }}
        />
        <span>Now</span>
        <button
          type="button"
          className="pause"
          onClick={() => {
            setPlaying((value) => {
              if (value) {
                deferredOffsetRef.current = null;
              }
              return !value;
            });
          }}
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
      </div>
      <p className="radar-caption">
        {shownCaption} · MRMS hybrid-scan reflectivity
        {relief ? " · Relief" : ""}
      </p>
      <p className="radar-note">
        {withBasemap
          ? "Basemap © MapTiler © OpenStreetMap contributors"
          : "Radar only. Add a MapTiler key to show streets."}
      </p>
    </section>
  );
}

/** Device-pixel radar mosaic for echo sampling (relief). */
function mosaicRadar(
  placed: PlacedTile[],
  view: View,
): { canvas: HTMLCanvasElement; image: ImageData } | null {
  const width = Math.max(1, Math.round(view.cssWidth * view.ratio));
  const height = Math.max(1, Math.round(view.cssHeight * view.ratio));
  const radarCanvas = document.createElement("canvas");
  radarCanvas.width = width;
  radarCanvas.height = height;
  const radarContext = radarCanvas.getContext("2d", { willReadFrequently: true });
  if (!radarContext) return null;
  radarContext.setTransform(view.ratio * view.scale, 0, 0, view.ratio * view.scale, 0, 0);
  radarContext.imageSmoothingEnabled = Math.abs(view.scale - 1) > 0.001;
  radarContext.clearRect(0, 0, view.viewWidth, view.viewHeight);
  const drew = drawPlacedTiles(radarContext, placed, "radar");
  if (!drew) return null;
  radarContext.setTransform(1, 0, 0, 1, 0, 0);
  const image = radarContext.getImageData(0, 0, width, height);
  return { canvas: radarCanvas, image };
}

