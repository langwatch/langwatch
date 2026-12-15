/**
 * What `--live` and `--max-usd` say, or the one line why the run must not start.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { type LiveRefusal, refuseLiveRun } from "./live-refusal.ts";
import { LIVE_CEILING_USD } from "./run-constants.ts";

export function readLiveSwitches({
  argv,
  env,
}: {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
}): LiveRefusal | Readonly<{ outcome: "ok"; maxUsd: number }> {
  if (env.CI !== undefined) return refuseLiveRun("CI is set: the live run never runs in CI");
  if (!argv.includes("--live")) return refuseLiveRun("the live run needs the --live switch");
  const isCap = (arg: string): boolean => arg === "--max-usd" || arg.startsWith("--max-usd=");
  if (argv.filter(isCap).length > 1) return refuseLiveRun("--max-usd is given more than once");
  const at = argv.findIndex(isCap);
  const inline = argv[at]?.startsWith("--max-usd=")
    ? argv[at].slice("--max-usd=".length)
    : undefined;
  const raw = at < 0 ? undefined : (inline ?? argv[at + 1]);
  if (raw === undefined || !/^\d+(\.\d+)?$/.test(raw)) {
    return refuseLiveRun("the live run needs --max-usd with a number above 0");
  }
  const maxUsd = Number(raw);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) return refuseLiveRun("--max-usd must be above 0");
  if (maxUsd > LIVE_CEILING_USD) {
    return refuseLiveRun(`--max-usd is over the ceiling of ${LIVE_CEILING_USD} USD in code`);
  }
  return { outcome: "ok", maxUsd };
}
