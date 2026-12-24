/**
 * The opt-in live run of the corpus against real backends. It refuses before any send unless
 * every setting is explicit, prints what it will cost first, and never lets the spend pass the
 * cap. Built and tested with fakes only; nobody runs it live until a person approves the figure.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { NANO_USD_PER_USD } from "@langwatch/instant-eval-judge-contract";
import type { Dispatcher } from "undici";

import { CORPUS } from "./corpus.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import type { LiveCall } from "./live-call.ts";
import { runLiveCalls } from "./live-loop.ts";
import { planLiveCalls } from "./live-plan.ts";
import { formatLiveReport } from "./live-report.ts";
import { makeLiveSender } from "./live-sender.ts";
import { readLiveSetup } from "./live-setup.ts";
import { readLiveSwitches } from "./live-switches.ts";

interface StartLiveRunInput {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly print: (line: string) => void;
  readonly corpus?: readonly SchemaFixture[];
  /** A suite's stand-in for the network. */
  readonly dispatcher?: Dispatcher;
}

/** Every refusal prints one line and returns 1 before any send; a completed run returns 0. */
export async function startLiveRun({
  argv,
  env,
  print,
  corpus = CORPUS,
  dispatcher,
}: StartLiveRunInput): Promise<number> {
  const switches = readLiveSwitches({ argv, env });
  if (switches.outcome === "refused") return stopWith({ print, reason: switches.reason });
  const setup = await readLiveSetup({ env });
  if (setup.outcome === "refused") return stopWith({ print, reason: setup.reason });
  const calls = planLiveCalls({ table: setup.table, pricing: setup.pricing, corpus });
  const plan = describeLivePlan({ calls, capUsd: switches.maxUsd });
  print(plan.text);
  if (!(plan.worstUsd <= switches.maxUsd)) {
    return stopWith({ print, reason: "the worst case of the whole run is over the cap" });
  }
  const send = makeLiveSender({ setup, corpus, ...(dispatcher ? { dispatcher } : {}) });
  const report = await runLiveCalls({
    calls,
    capUsd: switches.maxUsd,
    pricing: setup.pricing,
    send,
  });
  for (const line of formatLiveReport(report)) print(line);
  return report.outcome === "completed" ? 0 : 1;
}

function stopWith({ print, reason }: { print: (line: string) => void; reason: string }): number {
  print(`live run refused: ${reason}`);
  return 1;
}

/** The figures printed before the first send. */
function describeLivePlan({ calls, capUsd }: { calls: readonly LiveCall[]; capUsd: number }): {
  text: string;
  worstUsd: number;
  expectedUsd: number;
} {
  const sum = (pick: (call: LiveCall) => number) =>
    calls.reduce((total, call) => total + pick(call), 0) / NANO_USD_PER_USD;
  const worstUsd = sum((call) => call.worstNanoUsd);
  const expectedUsd = sum((call) => call.expectedNanoUsd);
  const text = [
    `live run: ${calls.length} calls`,
    `expected cost: ${expectedUsd.toFixed(4)} USD`,
    `worst case: ${worstUsd.toFixed(4)} USD`,
    `cap: ${capUsd} USD`,
  ].join(", ");
  return { text, worstUsd, expectedUsd };
}
