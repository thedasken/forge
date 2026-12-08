import { spawn } from "node:child_process";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "descendant") {
  const socket = connect(Number(process.env.FORGE_FIXTURE_PORT), "127.0.0.1");
  process.on("SIGTERM", () => socket.write("TERM\n"));
  socket.once("connect", () => socket.write("ready\n"));
} else {
  spawn(process.execPath, [fileURLToPath(import.meta.url), "descendant"], {
    stdio: "ignore",
  });
}
