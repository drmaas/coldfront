/**
 * Scheduled writer for the AQI frame archive.
 *
 * AirNow publishes only the current national grid, so the history starts at the
 * first cron run. One upstream read per data hour: the 3 MB grid is fetched only
 * when the hour Coldfront should have archived is still missing. Hours older
 * than the retention window are deleted in the same run, so the bucket stays
 * bounded without a lifecycle rule that only the dashboard can hold.
 */

import {
  AIR_ARCHIVE_RETENTION_DAYS,
  airArchiveKey,
  airArchivePrefix,
  parseAirArchiveHour,
  type AirArchiveBucket,
} from "../airArchive";
import type { AirPollutant } from "../airFrame";
import {
  AIR_FRAME_UPSTREAM,
  buildAirFrameFromUpstream,
  expectedAirFrameHour,
} from "./proxy";

/** Only the combined grid is archived: 46 KB per hour, about 1.1 MB per day. */
const ARCHIVE_POLLUTANT: AirPollutant = "combined";
const ARCHIVE_CONTENT_TYPE = "application/octet-stream";
/** Pages read while pruning. A week is 168 objects; five pages of 500 is ample. */
const PRUNE_PAGES = 5;
const PRUNE_PAGE_SIZE = 500;
const HOUR_SEC = 3_600;

export interface ArchiveResult {
  /** Object key holding this data hour. */
  key: string;
  /** False when the hour was already stored, so the upstream was not read. */
  written: boolean;
  /** Objects removed for being older than the retention window. */
  pruned: number;
}

/**
 * Archive the newest frame once. Safe to call every ten minutes: an hour that
 * is already stored costs one `head` and no upstream read.
 */
export async function archiveAirFrame(
  bucket: AirArchiveBucket,
  now: Date = new Date(),
): Promise<ArchiveResult> {
  const predicted = expectedAirFrameHour(now);
  // AirNow can lag the wall clock by more than the one-hour prediction, so a
  // stored previous hour also means the data hour has not advanced yet. Without
  // this the cron would refetch the 3 MB grid every tick while the lag lasts.
  for (const hour of [predicted, predicted - HOUR_SEC]) {
    const key = airArchiveKey(ARCHIVE_POLLUTANT, hour);
    if (await bucket.head(key)) {
      return { key, written: false, pruned: await pruneAirArchive(bucket, predicted) };
    }
  }

  const built = await buildAirFrameFromUpstream(AIR_FRAME_UPSTREAM, ARCHIVE_POLLUTANT);
  const key = airArchiveKey(ARCHIVE_POLLUTANT, built.hourSec);
  let written = false;
  // The grid may be stamped a little off the predicted hour; never overwrite.
  if (!(await bucket.head(key))) {
    await bucket.put(key, new Uint8Array(built.compressed), {
      httpMetadata: { contentType: ARCHIVE_CONTENT_TYPE, contentEncoding: "gzip" },
    });
    written = true;
  }
  return { key, written, pruned: await pruneAirArchive(bucket, built.hourSec) };
}

/**
 * Delete archived hours older than the retention window.
 * Bounded: at most five list pages, and one delete call for the batch.
 */
export async function pruneAirArchive(
  bucket: AirArchiveBucket,
  nowHourSec: number,
): Promise<number> {
  const cutoff = nowHourSec - AIR_ARCHIVE_RETENTION_DAYS * 86_400;
  const prefix = airArchivePrefix(ARCHIVE_POLLUTANT);
  const stale: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PRUNE_PAGES; page += 1) {
    const listed = await bucket.list({ prefix, cursor, limit: PRUNE_PAGE_SIZE });
    for (const object of listed.objects) {
      if (!object.key.startsWith(prefix)) continue;
      const hour = parseAirArchiveHour(object.key.slice(prefix.length));
      if (hour !== null && hour < cutoff) stale.push(object.key);
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
  if (stale.length === 0) return 0;
  await bucket.delete(stale);
  return stale.length;
}
