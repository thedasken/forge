import { classifyArchitecture } from "./architecture-result.ts";
import { classifyBiome } from "./biome.ts";
import type { Check, Profile } from "./config.ts";
import { classifyContracts } from "./contract-result.ts";
import { createEnvironmentChecks } from "./environment.ts";

function pending(profile: Profile, ticket: string, ...ids: string[]): Check[] {
  return ids.map((id) => ({
    id,
    profile,
    required: true,
    unavailable: `Pending Forge ${ticket}`,
  }));
}

const toolchain = ["env-node", "env-pnpm"];
const workspace = [...toolchain, "env-lockfile", "env-dependencies"];
const postgres = [...workspace, "env-postgres-image"];

export const createChecks = (): readonly Check[] => [
  ...createEnvironmentChecks(),
  {
    id: "env-browser",
    profile: "full",
    required: true,
    environment: true,
    unavailable:
      "Browser tooling and local Chromium verification are pending Forge V07.",
  },
  {
    id: "lint",
    profile: "fast",
    required: true,
    dependencies: [...toolchain, "env-biome"],
    command: ["pnpm", "lint", "--reporter=json", "--max-diagnostics=none"],
    timeoutMs: 30_000,
    classify: classifyBiome,
  },
  {
    id: "architecture",
    profile: "fast",
    required: true,
    dependencies: workspace,
    command: [process.execPath, "tooling/architecture/check.ts"],
    timeoutMs: 30_000,
    classify: classifyArchitecture,
  },
  ...pending("fast", "V08", "migration-metadata"),
  ...pending("fast", "V10", "typecheck", "unit").map((check) => ({
    ...check,
    dependencies: workspace,
  })),
  {
    id: "contracts",
    profile: "standard",
    required: true,
    dependencies: workspace,
    command: [process.execPath, "tooling/verification/contract-worker.ts"],
    timeoutMs: 60_000,
    classify: classifyContracts,
    privateScratch: {
      prepareFailure: {
        severity: "error",
        ruleId: "CONTRACT-SNAPSHOT-ERROR",
        message: "Could not prepare temporary contract verification files.",
        remediation:
          "Select a writable temporary directory outside the project with sufficient space.",
      },
    },
  },
  ...pending("standard", "V05", "postgres-integration").map((check) => ({
    ...check,
    dependencies: postgres,
  })),
  ...pending(
    "standard",
    "V08",
    "migration-model",
    "migration-history",
    "migration-sql-risk",
  ).map((check) => ({ ...check, dependencies: workspace })),
  ...pending("standard", "V10", "coverage", "build").map((check) => ({
    ...check,
    dependencies: workspace,
  })),
  ...pending("standard", "V12", "database-invariants").map((check) => ({
    ...check,
    dependencies: postgres,
  })),
  ...pending("full", "V07", "e2e", "accessibility").map((check) => ({
    ...check,
    dependencies: [...postgres, "env-browser"],
  })),
  ...pending("full", "V07", "production-smoke").map((check) => ({
    ...check,
    dependencies: [
      ...postgres,
      "env-compose",
      "env-production-images",
      "env-browser",
    ],
  })),
  ...pending(
    "full",
    "V08",
    "migration-fresh",
    "migration-upgrade",
    "migration-replay",
    "migration-failure",
    "database-drift",
  ).map((check) => ({ ...check, dependencies: postgres })),
];
