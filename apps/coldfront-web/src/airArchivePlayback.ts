/** SPDX-License-Identifier: GPL-3.0-only */

import { useEffect, useRef, useState } from "react";
import { airArchiveHourLabel, airArchiveStamp } from "../lib/airArchive";
import {
  airFrameKindLabel,
  airPollutantLabel,
  readAirFrame,
  type AirFrame,
  type AirFrameKind,
  type AirPollutant,
} from "../lib/airFrame";
import { shiftUtcDate, utcDate } from "../lib/airFrameSource";
import { webAirIntervalMs, type RadarSpeed } from "../lib/domain";
import { renderFrameCanvas, smoothFrameCanvas } from "./airFrameRender";
import { playingAfterMotionChange, reducedMotionQuery } from "./radarAutoplay";

/** Wait before retrying a failed frame fetch. */
const FRAME_RETRY_MS = 5 * 60 * 1000;
/** Hold one frame for an hour, then ask for the next data hour. */
const FRAME_MAX_AGE_MS = 60 * 60 * 1000;

type FrameStatus = "loading" | "ready" | "unavailable";

/** One fetched layer, kept so switching back to a pollutant does not refetch it. */
type FrameEntry = {
  frame: AirFrame;
  image: HTMLCanvasElement | null;
  fetchedAt: number;
};

/** One cached layer per grid kind, pollutant, valid date, and archived hour. */
export function frameKey(
  kind: AirFrameKind,
  pollutant: AirPollutant,
  date: string | null,
  hourSec: number | null = null,
): string {
  return `${kind}|${pollutant}|${date ?? ""}|${hourSec ?? ""}`;
}

/** Retained hours from `/api/air-frame/hours`, oldest first; malformed input is empty. */
export function parseArchiveHours(payload: unknown): number[] {
  const hours =
    payload !== null && typeof payload === "object"
      ? (payload as { hours?: unknown }).hours
      : undefined;
  if (!Array.isArray(hours)) return [];
  return hours
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    .sort((a, b) => a - b);
}

/** Valid date requested for a kind; null lets the Worker use its own default. */
export function airFrameDate(
  kind: AirFrameKind,
  dailyDate: string | null,
  today: string = utcDate(),
): string | null {
  if (kind === "daily-max") return dailyDate ?? shiftUtcDate(today, -1);
  if (kind === "forecast-today") return today;
  if (kind === "forecast-tomorrow") return shiftUtcDate(today, 1);
  return null;
}

/** Next archived hour in playback order, looping from the oldest after the newest. */
export function nextArchiveHour(
  archiveHours: readonly number[],
  shownHour: number | null,
): number | null {
  if (archiveHours.length === 0) return null;
  const index = shownHour === null ? -1 : archiveHours.indexOf(shownHour);
  return archiveHours[(index + 1) % archiveHours.length] ?? null;
}

export interface UseAirArchivePlaybackOptions {
  latitude: number;
  longitude: number;
  maxDate?: string | null;
  onDraw: () => void;
}

/**
 * Frame loading, layer selection, archive hours, and playback state for the
 * air-quality map. The map component keeps painting and camera gestures.
 */
export function useAirArchivePlayback({
  latitude,
  longitude,
  maxDate = null,
  onDraw,
}: UseAirArchivePlaybackOptions) {
  const onDrawRef = useRef(onDraw);
  onDrawRef.current = onDraw;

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
  const frameRef = useRef<AirFrame | null>(null);
  const frameImageRef = useRef<HTMLCanvasElement | null>(null);
  const framesRef = useRef(new Map<string, FrameEntry>());
  const pollutantRef = useRef(pollutant);
  pollutantRef.current = pollutant;
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const dailyDateRef = useRef<string | null>(maxDate);
  const frameStatusRef = useRef<FrameStatus>("loading");
  const frameLoadingRef = useRef(false);
  const frameFetchedAtRef = useRef(0);
  const frameRetryAtRef = useRef(0);

  const setFrameStatusTracked = (status: FrameStatus) => {
    frameStatusRef.current = status;
    setFrameStatus(status);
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
    onDrawRef.current();
  };

  const dateForKind = (wanted: AirFrameKind): string | null =>
    airFrameDate(wanted, dailyDateRef.current);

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
      const payload: unknown = await response.json();
      if (pollutantRef.current !== wanted) return;
      setArchiveHours(parseArchiveHours(payload));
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
      const next = nextArchiveHour(hours, shownHourRef.current);
      if (next !== null) await selectHourRef.current(next);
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
    shownHourRef.current = null;
    setShownHour(null);
    setPlaying(false);
    requestTokenRef.current += 1;
    frameRetryAtRef.current = 0;
  }, [latitude, longitude]);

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

  return {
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
  };
}
