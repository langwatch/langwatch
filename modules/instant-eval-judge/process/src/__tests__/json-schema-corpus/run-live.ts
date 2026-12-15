/**
 * The entry of the opt-in live run: it only hands the command line and the environment over.
 * Usage: pnpm --filter @langwatch/instant-eval-judge-process corpus:live --live --max-usd <n>
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import process from "node:process";

import { startLiveRun } from "./live-run.ts";

process.exitCode = await startLiveRun({
  argv: process.argv.slice(2),
  env: process.env,
  print: (line) => process.stdout.write(`${line}\n`),
});
