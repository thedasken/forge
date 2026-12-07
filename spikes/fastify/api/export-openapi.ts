import { writeFile } from "node:fs/promises";
import { buildApp } from "./app.js";

const app = buildApp({
  async save() {
    throw new Error("OpenAPI export must not call the repository");
  },
});

try {
  await app.ready();
  await writeFile(
    new URL("../generated/openapi.json", import.meta.url),
    `${JSON.stringify(app.swagger(), null, 2)}\n`,
  );
} finally {
  await app.close();
}
