// Runs each docs page in its own process, so one page failing to load does not hide the rest
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const pages = [
  "capturing-input-output.ts",
  "capturing-rag.ts",
  "manual-instrumentation.ts",
  "filtering-spans.ts",
  "reference-logger.ts",
  "experiments-ci-cd.ts",
];

const sdkPackageUrl = new URL("../node_modules/langwatch/package.json", import.meta.url);
const sdkPackage = JSON.parse(readFileSync(sdkPackageUrl, "utf8"));
const sdkSource = lstatSync(new URL("../node_modules/langwatch", import.meta.url)).isSymbolicLink()
  ? "local build"
  : "npm";
console.log(`langwatch ${sdkPackage.version} (${sdkSource})`);

let failed = 0;
for (const page of pages) {
  console.log(`\n== ${page}`);
  const run = spawnSync(
    process.execPath,
    ["--no-warnings", fileURLToPath(new URL(page, import.meta.url))],
    {
      encoding: "utf8",
    },
  );
  const lines = `${run.stdout}${run.stderr}`.trim().split("\n");
  const readable = lines.filter((line) =>
    /^(PASS|FAIL|\w*Error:|\w[\w ]* (attributes|received):|Answer:)/.test(line),
  );
  console.log(readable.join("\n"));
  if (run.status !== 0) failed++;
}
console.log(`\n${pages.length - failed}/${pages.length} pages pass`);
process.exitCode = failed === 0 ? 0 : 1;
