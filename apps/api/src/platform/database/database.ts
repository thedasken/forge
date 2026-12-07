import { drizzle } from "drizzle-orm/node-postgres";
import pg, { type PoolClient } from "pg";
import type { DatabaseConfig } from "./config.js";

export function createDatabase({
  readinessTimeoutMs,
  ...config
}: DatabaseConfig) {
  const pool = new pg.Pool(config);
  const loggedFailures = new WeakSet<PoolClient>();
  pool.on("error", (_error, client) => logConnectionError(client, "idle"));
  pool.on("acquire", (client) => client.on("error", logCheckedOutError));
  pool.on("release", (_error, client) =>
    client.off("error", logCheckedOutError),
  );

  const db = drizzle({ client: pool });
  let probe: { result: Promise<boolean>; finished: Promise<void> } | undefined;
  let closing: Promise<void> | undefined;

  function checkReadiness() {
    if (closing) return Promise.resolve(false);
    // Keep an expired checkout in flight until pg settles it, so subsequent
    // requests cannot enqueue additional checkouts while the pool is busy.
    if (probe) return probe.result;

    const deadline = Promise.withResolvers<false>();
    const expiresAt = performance.now() + readinessTimeoutMs;
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      deadline.resolve(false);
    }, readinessTimeoutMs);
    const work = queryReadiness(
      () => expired || performance.now() >= expiresAt,
      deadline.promise,
    );
    const result = Promise.race([work, deadline.promise]);
    const finished = work.then(() => {
      clearTimeout(timer);
      probe = undefined;
    });
    probe = { result, finished };
    return result;
  }

  async function queryReadiness(
    hasExpired: () => boolean,
    deadline: Promise<false>,
  ) {
    try {
      const client = await pool.connect();
      if (hasExpired()) {
        client.release();
        return false;
      }

      let healthy = false;
      try {
        healthy = await Promise.race([
          client.query("SELECT 1").then(() => !hasExpired()),
          deadline,
        ]);
        return healthy;
      } finally {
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

  function logCheckedOutError(this: PoolClient) {
    logConnectionError(this, "checked_out");
  }

  function logConnectionError(
    client: PoolClient,
    state: "idle" | "checked_out",
  ) {
    // A fatal server error can be followed by a socket error on the same client.
    if (loggedFailures.has(client)) return;
    loggedFailures.add(client);
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "postgres_connection_error",
        state,
      }),
    );
  }

  return { db, checkReadiness, closeResources };
}
