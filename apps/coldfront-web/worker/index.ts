import { createInIsolateMapTileLimiter } from "../lib/server/mapTileGuard";
import { archiveAirFrame } from "../lib/server/airArchive";
import { proxyApi, type ProxyContext } from "../lib/server/proxy";

/** Must stay unique within the Cloudflare account (see cloudflare.config.ts). */
const MAP_TILE_RATE_LIMIT = 600;
const MAP_TILE_RATE_PERIOD_SEC = 60;

const inIsolateMapTileLimit = createInIsolateMapTileLimiter(
  MAP_TILE_RATE_LIMIT,
  MAP_TILE_RATE_PERIOD_SEC * 1000,
);

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return new Response(null, { status: 404 });
    }
    try {
      return await proxyApi(
        request,
        maptilerKey(env),
        proxyContext(env, ctx),
        airnowKey(env),
        atmosporeKey(env),
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "api request failed",
          path: url.pathname,
          error: error instanceof Error ? error.message : "unknown",
        }),
      );
      return new Response("upstream failed", { status: 502 });
    }
  },

  /**
   * Archive the newest AQI frame every ten minutes. One upstream read per data
   * hour; a repeat run for a stored hour costs one `head`.
   */
  async scheduled(_controller, env, ctx): Promise<void> {
    const bucket = airFrames(env);
    if (!bucket) {
      console.error(JSON.stringify({ message: "air frame archive skipped", reason: "no binding" }));
      return;
    }
    ctx.waitUntil(
      archiveAirFrame(bucket).catch((error: unknown) => {
        // A failed run is retried by the next tick; the live map is unaffected.
        console.error(
          JSON.stringify({
            message: "air frame archive failed",
            error: error instanceof Error ? error.message : "unknown",
          }),
        );
      }),
    );
  },
} satisfies ExportedHandler<Env>;

function maptilerKey(env: Env): string | undefined {
  // Optional secret, deliberately absent from cloudflare.config.ts so a deploy works
  // with no key. Generated Env therefore does not list it.
  const value = (env as Env & { MAPTILER_API_KEY?: string }).MAPTILER_API_KEY;
  return value && value.length > 0 ? value : undefined;
}

function airnowKey(env: Env): string | undefined {
  // Optional secret, same pattern as MAPTILER_API_KEY.
  const value = (env as Env & { AIRNOW_API_KEY?: string }).AIRNOW_API_KEY;
  return value && value.length > 0 ? value : undefined;
}

function airFrames(env: Env) {
  return (env as Env & { AIR_FRAMES?: R2Bucket }).AIR_FRAMES;
}

function atmosporeKey(env: Env): string | undefined {
  // Optional secret, same pattern as MAPTILER_API_KEY.
  const value = (env as Env & { ATMOSPORE_API_KEY?: string }).ATMOSPORE_API_KEY;
  return value && value.length > 0 ? value : undefined;
}

function proxyContext(env: Env, ctx: ExecutionContext): ProxyContext {
  const limiter = (env as Env & { MAP_TILE_RATE_LIMITER?: RateLimit }).MAP_TILE_RATE_LIMITER;
  return {
    waitUntil: (promise) => ctx.waitUntil(promise),
    airFrames: airFrames(env),
    mapTileRateLimit: limiter
      ? async (key) => {
          const { success } = await limiter.limit({ key });
          return { allowed: success };
        }
      : inIsolateMapTileLimit,
  };
}
