import { fork } from "node:child_process";
import { once } from "node:events";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
const image = "postgres:17.12-alpine3.24@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73";
const postgres = await new PostgreSqlContainer(image).start();
const root = new pg.Client(postgres.getConnectionUri());
try {
  await root.connect();
  const names = [1, 2].map((id) => `forge_worker_${id}`);
  const outcomes = await Promise.all(names.map(async (name) => {
    await root.query(`CREATE DATABASE ${name}`);
    const url = new URL(postgres.getConnectionUri());
    url.pathname = name;
    const worker = fork(new URL("./worker-child.mjs", import.meta.url));
    worker.send(JSON.stringify({ url: url.href, name }));
    const [exitCode] = await once(worker, "exit");
    if (exitCode !== 0) throw new Error(`Worker exited ${exitCode}`);
  }));
  console.log(outcomes);
} finally {
  await root.end();
  await postgres.stop({ timeout: 10000 });
}
