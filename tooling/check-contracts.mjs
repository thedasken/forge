import { execFileSync } from "node:child_process";

const paths = ["packages/client/generated", "packages/client/test/generated"];
const changes = execFileSync(
  "git",
  ["status", "--porcelain", "--untracked-files=all", "--", ...paths],
  { encoding: "utf8" },
);
if (changes) {
  console.error(
    "Generated contracts differ from the current commit. Regenerate and commit these files:",
  );
  console.error(changes.trimEnd());
  process.exitCode = 1;
}
