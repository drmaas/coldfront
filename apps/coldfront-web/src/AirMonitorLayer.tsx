/** SPDX-License-Identifier: GPL-3.0-only */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { parseAirStations, type AirStation } from "../lib/airStations";
import { viewportBounds, type View } from "./radarCamera";
import {
  AIR_STATION_DIALOG_DESC_ID,
  AIR_STATION_DIALOG_TITLE_ID,
  airStationDialogDescription,
  airStationListButtonLabel,
  restoreStationDetailFocus,
  shouldRestoreStationDetailFocus,
} from "./airStationA11y";
import {
  airStationSiteKey,
  nearestStationHit,
  stationHitsForView,
  type StationHit,
} from "./airStationMap";

/** Ring markers, never filled: a filled marker would fight the band under it. */
const STATION_RADIUS = 4;
/** A click this close to a ring opens its popover. */
const STATION_HIT_PX = 12;
/** One observation request per viewport, refreshed no more than every ten minutes. */
const STATION_REFRESH_MS = 10 * 60 * 1000;

export interface AirMonitorLayerControls {
  loadStations: (view: View) => void;
  closeDetail: () => void;
  drawStations: (
    context: CanvasRenderingContext2D,
    view: View,
    zoom: number,
    pan: { x: number; y: number },
  ) => void;
}

interface AirMonitorLayerProps {
  latitude: number;
  longitude: number;
  zoom: number;
  pan: { x: number; y: number };
  stageSize: { width: number; height: number };
  stageRef: RefObject<HTMLDivElement | null>;
  dialogMountRef: RefObject<HTMLDivElement | null>;
  lastGestureAtRef: RefObject<number>;
  controlsRef: RefObject<AirMonitorLayerControls | null>;
  onDrawRequest: () => void;
}

export function AirMonitorLayer({
  latitude,
  longitude,
  zoom,
  pan,
  stageSize,
  stageRef,
  dialogMountRef,
  lastGestureAtRef,
  controlsRef,
  onDrawRequest,
}: AirMonitorLayerProps) {
  const [stations, setStations] = useState<AirStation[]>([]);
  const [stationDetail, setStationDetail] = useState<{
    station: AirStation;
    x: number | null;
    y: number | null;
  } | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const stationsRef = useRef<AirStation[]>([]);
  const stationHitsRef = useRef<StationHit[]>([]);
  const stationsKeyRef = useRef("");
  const stationsFetchedAtRef = useRef(0);
  const stationsLoadingRef = useRef(false);
  const stationDetailTriggerRef = useRef<HTMLElement | null>(null);
  const stationDialogRef = useRef<HTMLDivElement>(null);
  const stationDialogCloseRef = useRef<HTMLButtonElement>(null);
  const monitorsSummaryRef = useRef<HTMLElement>(null);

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
    [stageRef],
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

  /** Rings for the monitors behind the heatmap, after the frame and under the pin. */
  const drawStations = (
    context: CanvasRenderingContext2D,
    view: View,
    liveZoom: number,
    livePan: { x: number; y: number },
  ) => {
    const hits = stationHitsForView(
      stationsRef.current,
      latitude,
      longitude,
      liveZoom,
      livePan,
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
      onDrawRequest();
    } catch {
      // Keep the last markers; the heatmap still works without them.
    } finally {
      stationsLoadingRef.current = false;
    }
  };

  controlsRef.current = {
    loadStations: (view) => {
      void loadStations(view);
    },
    closeDetail: () => closeStationDetail(),
    drawStations,
  };

  useEffect(() => {
    setPortalTarget(dialogMountRef.current);
  }, [dialogMountRef]);

  useEffect(() => {
    stationsKeyRef.current = "";
    stationsRef.current = [];
    stationsFetchedAtRef.current = 0;
    setStations([]);
    closeStationDetail();
  }, [latitude, longitude, closeStationDetail]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.(".air-station-dialog")) return;
      // A drag ends with a click; only a tap picks a marker.
      if (performance.now() - lastGestureAtRef.current < 150) return;
      const rect = stage.getBoundingClientRect();
      const nearest = nearestStationHit(
        stationHitsRef.current,
        event.clientX - rect.left,
        event.clientY - rect.top,
        STATION_HIT_PX,
      );
      if (nearest) {
        openStationDetail(nearest.station, {
          x: nearest.x,
          y: nearest.y,
          trigger: stage,
        });
      } else {
        closeStationDetail();
      }
    };
    stage.addEventListener("click", onClick);
    return () => stage.removeEventListener("click", onClick);
  }, [stageRef, lastGestureAtRef, closeStationDetail, openStationDetail]);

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

  const mapDialog = portalTarget ? renderStationDialog(true) : null;

  return (
    <>
      {mapDialog && portalTarget ? createPortal(mapDialog, portalTarget) : null}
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
    </>
  );
}
