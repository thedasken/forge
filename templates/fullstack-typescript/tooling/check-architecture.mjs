import { main } from "./verification/cli.ts";

process.exitCode = await main(process.argv.slice(2), "architecture");
