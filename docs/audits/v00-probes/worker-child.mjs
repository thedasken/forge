import assert from "node:assert/strict";
import pg from "pg";
const { url, name } = JSON.parse(await new Promise((resolve) => process.once("message", resolve)));
const client = new pg.Client(url);
await client.connect();
try {
  await client.query("CREATE TABLE probe (value text)");
  await client.query("INSERT INTO probe VALUES ($1)", [name]);
  const { rows } = await client.query("SELECT current_database() AS database, value FROM probe");
  assert.deepEqual(rows, [{ database: name, value: name }]);
  console.log({ pid: process.pid, ...rows[0] });
} finally {
  await client.end();
  process.disconnect();
}
