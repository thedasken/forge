import { main } from "./verification/cli.ts";

process.exitCode = await main(
  ["--check", "contracts", ...process.argv.slice(2)],
  false,
);
