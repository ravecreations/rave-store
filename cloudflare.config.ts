import { bindings, defineConfig, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars, .dev.vars.example, .env, dist\server\.dev.vars, mcp\.dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
  worker: {
    name: "ravecreations-store",
    compatibilityDate: "2026-07-20",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/worker.ts",
    workersDev: false,
    cache: {
      enabled: true,
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true,
        headSamplingRate: 1,
      },
    },
    domains: ["shop.ravecreations.art"],
    triggers: [
      triggers.scheduled({
        schedule: "*/5 * * * *",
      }),
    ],
    env: {
      CANONICAL_ORIGIN: bindings.text("https://shop.ravecreations.art"),
      DB: bindings.d1({
        name: "ravecreations-store-db",
        id: "aa2cba70-b122-450e-8484-23e89d7ff918",
      }),
      BUCKET: bindings.r2({
        name: "ravecreations-store-images",
      }),
      FILES: bindings.r2({
        name: "ravecreations-store-files",
      }),
      AUTH_RATE_LIMITER: bindings.rateLimit({
        namespace: "10001",
        simple: {
          limit: 10,
          period: 60,
        },
      }),
      CHECKOUT_RATE_LIMITER: bindings.rateLimit({
        namespace: "10002",
        simple: {
          limit: 20,
          period: 60,
        },
      }),
      SEARCH_RATE_LIMITER: bindings.rateLimit({
        namespace: "10003",
        simple: {
          limit: 60,
          period: 60,
        },
      }),
    },
  },
});
