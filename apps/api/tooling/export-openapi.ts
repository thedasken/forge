import { mkdir, writeFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createTasks } from "../src/modules/tasks/application/tasks.js";
import { fakeTaskRepository } from "../src/modules/tasks/testing/fake-task-repository.js";
import { loadConfig } from "../src/platform/config.js";
import { buildContractFixture } from "../src/testing/contract-fixture.js";

async function exportOpenApi(app: FastifyInstance, directory: URL) {
  try {
    await app.ready();
    await mkdir(directory, { recursive: true });
    await writeFile(
      new URL("openapi.json", directory),
      `${JSON.stringify(app.swagger(), null, 2)}\n`,
    );
  } finally {
    await app.close();
  }
}

await exportOpenApi(
  buildApp(loadConfig({ LOG_LEVEL: "silent" }), {
    tasks: createTasks(fakeTaskRepository()),
    async checkReadiness() {
      throw new Error("OpenAPI export must not call readiness");
    },
  }),
  new URL("../../../packages/client/generated/", import.meta.url),
);
await exportOpenApi(
  buildContractFixture(),
  new URL("../../../packages/client/test/generated/", import.meta.url),
);
