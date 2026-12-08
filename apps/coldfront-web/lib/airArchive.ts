/**
 * Archive keys and hour stamps for the AQI frame history.
 *
 * AirNow publishes only the current grid, so an hour exists in the history only
 * when Coldfront archived it. The producer writes one immutable object per data
 * hour; readers list the hours and fetch one object per selected hour.
 *
 * Web-only; not part of the Rust/TypeScript contract lock.
 */

import type { AirPollutant } from "./airFrame";

/** How long archived hours stay readable. About 46 KB per hour, 1.1 MB per day. */
export const AIR_ARCHIVE_RETENTION_DAYS = 7;
const AIR_ARCHIVE_HOUR_SEC = 3_600;
const AIR_ARCHIVE_STAMP_BYTES = 10;
/** `frames/{pollutant}/{YYYYMMDDHH}`. The pollutant segment is reserved per layer. */
const AIR_ARCHIVE_KEY = /^frames\/[a-z0-9]+\/(\d{10})$/;
const AIR_ARCHIVE_STAMP = /^(\d{4})(\d{2})(\d{2})(\d{2})$/;
/** Pages of 500 keys read while listing hours; 7 days is 168 objects per layer. */
const AIR_ARCHIVE_LIST_PAGES = 5;
const AIR_ARCHIVE_LIST_LIMIT = 500;

/**
 * The slice of R2 the archive uses. Kept narrow so tests can stand in a Map and
 * so no route can reach the rest of the bucket API.
 */
export interface AirArchiveBucket {
  head(key: string): Promise<unknown | null>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string; contentEncoding?: string } },
  ): Promise<unknown>;
  delete(key: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ objects: Array<{ key: string }>; truncated?: boolean; cursor?: string }>;
}

export function airArchivePrefix(pollutant: AirPollutant = "combined"): string {
  return `frames/${pollutant}/`;
}

/** `YYYYMMDDHH` in UTC for an epoch-second hour. */
export function airArchiveStamp(hourSec: number): string {
  const date = new Date(Math.floor(hourSec / AIR_ARCHIVE_HOUR_SEC) * AIR_ARCHIVE_HOUR_SEC * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    pad(date.getUTCHours())
  );
}

export function airArchiveKey(
  pollutant: AirPollutant,
  hourSec: number,
): string {
  return `${airArchivePrefix(pollutant)}${airArchiveStamp(hourSec)}`;
}

/**
 * Epoch-second hour for a `YYYYMMDDHH` stamp, or null when the stamp is not a
 * real UTC hour. Rejects the shapes a caller can invent: wrong length, month 13,
 * hour 24, and the like.
 */
export function parseAirArchiveHour(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const value = raw.trim();
  if (value.length !== AIR_ARCHIVE_STAMP_BYTES) return null;
  const match = AIR_ARCHIVE_STAMP.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const ms = Date.UTC(year, month - 1, day, hour);
  const date = new Date(ms);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour
  ) {
    return null;
  }
  return Math.floor(ms / 1000);
}

/** Epoch-second hour named by an object key, or null for a foreign key. */
export function airArchiveHourFromKey(key: string): number | null {
  const match = AIR_ARCHIVE_KEY.exec(key);
  return match ? parseAirArchiveHour(match[1]) : null;
}

/** `Dec 8, 14:00 UTC` for a timeline label. */
export function airArchiveHourLabel(hourSec: number): string {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const date = new Date(hourSec * 1000);
  const hour = String(date.getUTCHours()).padStart(2, "0");
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}, ${hour}:00 UTC`;
}

/**
 * Retained hours for one layer, oldest first.
 * A missing or failing bucket is an empty list: the client hides the timeline
 * instead of showing an error, and the live map keeps working.
 */
export async function listAirArchiveHours(
  bucket: AirArchiveBucket,
  pollutant: AirPollutant = "combined",
): Promise<number[]> {
  const prefix = airArchivePrefix(pollutant);
  const hours: number[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < AIR_ARCHIVE_LIST_PAGES; page += 1) {
      const listed = await bucket.list({ prefix, cursor, limit: AIR_ARCHIVE_LIST_LIMIT });
      for (const object of listed.objects) {
        if (!object.key.startsWith(prefix)) continue;
        const hour = airArchiveHourFromKey(object.key);
        if (hour !== null) hours.push(hour);
      }
      if (!listed.truncated || !listed.cursor) break;
      cursor = listed.cursor;
    }
  } catch {
    return hours.sort((a, b) => a - b);
  }
  return [...new Set(hours)].sort((a, b) => a - b);
}
