import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { DatabaseConfig } from "./config.js";

export function createDatabase({
  readinessTimeoutMs,
  ...config
}: DatabaseConfig) {
  const pool = new pg.Pool({
    ...config,
    connectionTimeoutMillis: readinessTimeoutMs,
  });
  // pg emits errors for idle connections after the database disconnects.
  pool.on("error", ignoreConnectionError);

  const db = drizzle({ client: pool });
  let probe: { result: Promise<boolean>; finished: Promise<void> } | undefined;
  let closing: Promise<void> | undefined;

  function checkReadiness() {
    if (closing) return Promise.resolve(false);
    if (probe) return probe.result;

    const deadline = Promise.withResolvers<false>();
    const expiresAt = performance.now() + readinessTimeoutMs;
    const timer = setTimeout(() => deadline.resolve(false), readinessTimeoutMs);
    const work = queryReadiness(expiresAt, deadline.promise);
    const result = Promise.race([work, deadline.promise]);
    const finished = work.then(() => {
      clearTimeout(timer);
      probe = undefined;
    });
    probe = { result, finished };
    return result;
  }

  async function queryReadiness(expiresAt: number, deadline: Promise<false>) {
    try {
      const client = await pool.connect();
      client.on("error", ignoreConnectionError);
      let healthy = false;
      try {
        if (performance.now() >= expiresAt) return false;
        healthy = await Promise.race([
          client.query("SELECT 1").then(() => performance.now() < expiresAt),
          deadline,
        ]);
        return healthy;
      } finally {
        client.off("error", ignoreConnectionError);
        // An interrupted query must never be returned to the idle pool.
        client.release(!healthy);
      }
    } catch {
      return false;
    }
  }

  function closeResources() {
    closing ??= Promise.resolve(probe?.finished).then(() => pool.end());
    return closing;
  }

  return { db, checkReadiness, closeResources };
}

function ignoreConnectionError() {}
