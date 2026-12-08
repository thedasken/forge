import { classifyBiome } from "./biome.ts";
import type { Check, Profile } from "./config.ts";

function pending(profile: Profile, ticket: string, ...ids: string[]): Check[] {
  return ids.map((id) => ({
    id,
    profile,
    required: true,
    unavailable: `Pending Forge ${ticket}`,
  }));
}

export const checks: readonly Check[] = [
  {
    id: "lint",
    profile: "fast",
    required: true,
    command: ["pnpm", "lint", "--reporter=json", "--max-diagnostics=none"],
    timeoutMs: 30_000,
    classify: classifyBiome,
  },
  ...pending("fast", "V02", "preflight"),
  ...pending("fast", "V04", "architecture"),
  ...pending("fast", "V08", "migration-metadata"),
  ...pending("fast", "V10", "typecheck", "unit"),
  ...pending("standard", "V03", "contracts"),
  ...pending("standard", "V05", "postgres-integration"),
  ...pending(
    "standard",
    "V08",
    "migration-model",
    "migration-history",
    "migration-sql-risk",
  ),
  ...pending("standard", "V10", "coverage", "build"),
  ...pending("standard", "V12", "database-invariants"),
  ...pending("full", "V07", "e2e", "accessibility", "production-smoke"),
  ...pending(
    "full",
    "V08",
    "migration-fresh",
    "migration-upgrade",
    "migration-replay",
    "migration-failure",
    "database-drift",
  ),
];
