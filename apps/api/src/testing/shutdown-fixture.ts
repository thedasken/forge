import { loadConfig } from "../platform/config.js";
import { startServer } from "../server.js";

const probe = Promise.withResolvers<boolean>();
const cleanup = Promise.withResolvers<void>();

process.on("message", (message) => {
  if (message === "finish probe") probe.resolve(true);
  if (message === "finish cleanup") cleanup.resolve();
});

const app = await startServer(loadConfig(process.env), {
  async checkReadiness() {
    process.send?.("probe started");
    return probe.promise;
  },
  async closeResources() {
    process.send?.("cleanup started");
    await cleanup.promise;
    process.send?.("cleanup finished");
    process.disconnect?.();
  },
});

process.on("SIGTERM", () => process.send?.("SIGTERM received"));
process.on("SIGINT", () => process.send?.("SIGINT received"));
process.send?.(app.listeningOrigin);
