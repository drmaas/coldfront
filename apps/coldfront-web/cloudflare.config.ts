import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "coldfront",
    compatibilityDate: "2026-11-17",
    // Keep legacy registry until @cloudflare/vite-plugin stops asserting on node:process
    // under the default new_module_registry (workers-sdk#16381).
    compatibilityFlags: ["legacy_module_registry"],
    entrypoint: "./worker/index.ts",
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.01,
      },
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    // Every ten minutes: the newest AirNow grid is archived once per data hour.
    triggers: [
      triggers.scheduled({
        schedule: "*/10 * * * *",
      }),
    ],
    env: {
      // Archived AQI frames: one object per data hour, keyed frames/combined/YYYYMMDDHH.
      // Retention is the Worker's prune pass (7 days), not a bucket lifecycle rule.
      AIR_FRAMES: bindings.r2({
        name: "coldfront-air-frames",
      }),
      // Per-IP map tile quota before MapTiler. Approximate per PoP; see mapTileGuard.ts.
      MAP_TILE_RATE_LIMITER: bindings.rateLimit({
        namespace: "4242",
        simple: {
          limit: 600,
          period: 60,
        },
      }),
    },
  },
});
