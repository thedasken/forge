import { z } from "zod";

function positiveInteger(fallback: string, maximum: number) {
  return z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(maximum))
    .prefault(fallback);
}

const environment = z.object({
  POSTGRES_HOST: z.string().trim().min(1).default("127.0.0.1"),
  POSTGRES_PORT: positiveInteger("5432", 65535),
  POSTGRES_DB: z.string().trim().min(1),
  POSTGRES_USER: z.string().trim().min(1),
  POSTGRES_PASSWORD: z.string().min(1),
  DB_POOL_MAX: positiveInteger("10", 100),
  DB_CONNECTION_TIMEOUT_MS: positiveInteger("5000", 2_147_483_647),
  DB_READINESS_TIMEOUT_MS: positiveInteger("1000", 30000),
});

export function loadDatabaseConfig(env: NodeJS.ProcessEnv) {
  const result = environment.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join("."));
    throw new Error(`Invalid database configuration (${fields.join(", ")})`);
  }

  return {
    host: result.data.POSTGRES_HOST,
    port: result.data.POSTGRES_PORT,
    database: result.data.POSTGRES_DB,
    user: result.data.POSTGRES_USER,
    password: result.data.POSTGRES_PASSWORD,
    max: result.data.DB_POOL_MAX,
    connectionTimeoutMillis: result.data.DB_CONNECTION_TIMEOUT_MS,
    readinessTimeoutMs: result.data.DB_READINESS_TIMEOUT_MS,
  };
}

export type DatabaseConfig = ReturnType<typeof loadDatabaseConfig>;
