import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { experimental_readRawConfig } from "wrangler";

const stateDir = process.argv[2];
const workerDir = resolve(".cloudflare/output/v1/workers/default");
const { compatibilityDate, compatibilityFlags, manifest } = JSON.parse(
  readFileSync(join(workerDir, "worker.config.json"), "utf8"),
);
// Match the D1 and R2 namespaces used by the fixture setup commands.
const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
writeFileSync(
  join(stateDir, "wrangler.json"),
  JSON.stringify({
    name: "minshop-integration",
    main: join(workerDir, "bundle", manifest.mainModule),
    compatibility_date: compatibilityDate,
    compatibility_flags: compatibilityFlags,
    assets: { directory: join(workerDir, "assets"), binding: "ASSETS" },
    kv_namespaces: [{ binding: "SESSION", id: "00000000000000000000000000000001" }],
    d1_databases: rawConfig.d1_databases,
    r2_buckets: rawConfig.r2_buckets,
    ratelimits: rawConfig.ratelimits,
    cache: rawConfig.cache,
  }),
);
