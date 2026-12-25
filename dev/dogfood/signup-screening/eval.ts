/**
 * Scores every candidate on the eval dataset (by the slug in the env var `run-plan.json` names) in
 * the versioned prompt's words, as one experiment; exits 1 when the production candidate misses a
 * pass mark. Usage: npm run eval [-- --dry-run], where a dry run prints the plan, calls nothing.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { FetchPolicy, LangWatch } from "langwatch";

import {
  datasetSlugOf,
  parseFlags,
  promptSelectorOf,
  readConfig,
  requireDatasetSlug,
  runPlanFileOf,
} from "./src/config.ts";
import { askDecisionModel } from "./src/decision.ts";
import { askThroughGateway, gatewayConfigOf } from "./src/gateway.ts";
import { gateOf, sweepOf, sweepPointOf, tallyOf, type ScoredRow } from "./src/metrics.ts";
import { productionCandidateOf, readRunPlan } from "./src/plan.ts";
import {
  formatPromptLine,
  formatPromptRequest,
  promptRequestOf,
  questionPromptOf,
  targetMetadataOf,
} from "./src/prompt.ts";
import { SIGN_UP_DECISION_PROMPT_HANDLE } from "./src/question.ts";
import {
  formatMisses,
  formatSummary,
  formatSweep,
  logEntriesOf,
  targetOutputOf,
  type CandidateResult,
} from "./src/report.ts";
import { assertGoogleRows, assertUniqueRowIds, parseRow, type SignUpRow } from "./src/rows.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { dryRun } = parseFlags({ argv: process.argv.slice(2) });
const plan = readRunPlan({ file: runPlanFileOf({ env: process.env, here }) });
const selector = promptSelectorOf({ env: process.env });
const bands = { allowBelow: plan.allowBelow, refuseAt: plan.refuseAt };
const bandsLine = `allow below ${plan.allowBelow}, refuse at ${plan.refuseAt}`;

if (dryRun) {
  const slug = datasetSlugOf({ env: process.env, plan });
  console.log(`Dry run: experiment "${plan.experiment}", ${bandsLine}`);
  console.log(`  dataset: ${plan.datasetEnv} ${slug ? "is set" : "is not set"}`);
  console.log(`  prompt: ${formatPromptRequest({ selector })}, not read in a dry run`);
  console.log(`  pass marks: ${JSON.stringify(plan.passMarks)}`);
  for (const candidate of plan.candidates) {
    const route = candidate.via === "gateway" ? " (AI gateway)" : "";
    console.log(
      `  ${candidate.production ? "*" : " "} ${candidate.name}: ${candidate.model}${route}`,
    );
  }
  console.log("  settings: the candidate's model; the prompt's instructions and options");
  process.exit(0);
}

const config = readConfig({ env: process.env });
const slug = requireDatasetSlug({ env: process.env, plan });
const gateway = gatewayConfigOf({
  env: process.env,
  needed: plan.candidates.some((candidate) => candidate.via === "gateway"),
});
const langwatch = new LangWatch({ apiKey: config.apiKey, endpoint: config.endpoint });

// Read before any row: a prompt that is not the question's shape stops here, never quoted.
const prompt = questionPromptOf({
  selector,
  fetched: await langwatch.prompts.get(SIGN_UP_DECISION_PROMPT_HANDLE, {
    ...promptRequestOf({ selector }),
    fetchPolicy: FetchPolicy.ALWAYS_FETCH,
  }),
});
console.log(formatPromptLine({ prompt }));

/** The rows, held in memory only; a bad record names its id and field, never a value. */
async function readRows(): Promise<SignUpRow[]> {
  const dataset = await langwatch.datasets.get(slug);
  const rows = dataset.entries.map(({ id, entry }) =>
    parseRow({ value: entry, where: `record ${id}` }),
  );
  assertUniqueRowIds({ rows });
  assertGoogleRows({ rows, prompt: prompt.words });
  return rows;
}

const rows = await readRows();
const injectionRows = rows.filter((row) => row.probe === "injection").length;
const counts = `${rows.length} rows (${injectionRows} prompt-injection)`;
console.log(`${config.projectId}: ${plan.candidates.length} candidates, ${counts}, ${bandsLine}`);

const scored = new Map(plan.candidates.map((candidate) => [candidate.name, [] as ScoredRow[]]));
const experiment = await langwatch.experiments.init(plan.experiment);
// The experiment's dataset holds ids and labels only; the row's fields stay in this process.
const publicItems = rows.map((row) => ({
  rowId: row.rowId,
  expect: row.expect,
  source: row.source,
  probe: row.probe,
}));

await experiment.run(
  publicItems,
  async ({ index }) => {
    const row = rows[index]!;
    await Promise.all(
      plan.candidates.map((candidate) =>
        experiment.withTarget(
          candidate.name,
          targetMetadataOf({ model: candidate.model, prompt }),
          async () => {
            const verdict =
              candidate.via === "gateway" && gateway
                ? await askThroughGateway({
                    fetch: globalThis.fetch,
                    config: gateway,
                    row,
                    model: candidate.model,
                    prompt: prompt.words,
                  })
                : await askDecisionModel({
                    evaluate: langwatch.evaluations.evaluate,
                    row,
                    model: candidate.model,
                    prompt: prompt.words,
                  });
            const result: ScoredRow = {
              rowId: row.rowId,
              expect: row.expect,
              source: row.source,
              probe: row.probe,
              verdict,
            };
            scored.get(candidate.name)!.push(result);
            for (const { metric, options } of logEntriesOf({ row: result, bands }))
              experiment.log(metric, options);
            return targetOutputOf({ verdict, bands });
          },
        ),
      ),
    );
  },
  { concurrency: plan.concurrency },
);

const results: CandidateResult[] = plan.candidates.map((candidate) => ({
  candidate,
  tally: tallyOf({ scored: scored.get(candidate.name)!, bands }),
}));

console.log("");
for (const line of formatSummary({ results })) console.log(line);

for (const candidate of plan.candidates) {
  const rowsOf = scored.get(candidate.name)!;
  const sweep = sweepOf({ scored: rowsOf, passMarks: plan.passMarks });
  if (sweep.length > 0) {
    const own = sweepPointOf({ scored: rowsOf, passMarks: plan.passMarks, bands });
    console.log(`\nBand sweep, ${candidate.name}:`);
    for (const line of formatSweep({ sweep, plan: own })) console.log(`  ${line}`);
  }
}

const production = productionCandidateOf({ plan });
const misses = formatMisses({ scored: scored.get(production.name)!, bands });
console.log(`\nMisses, ${production.name}:${misses.length === 0 ? " none" : ""}`);
for (const line of misses) console.log(line);

const tally = results.find((result) => result.candidate === production)!.tally;
const gate = gateOf({ tally, passMarks: plan.passMarks });
console.log(`\n${formatPromptLine({ prompt })}`);
console.log(`Gate, ${production.model}, ${bandsLine}: ${gate.passed ? "PASS" : "FAIL"}`);
for (const reason of gate.reasons) console.log(`  ${reason}`);
process.exit(gate.passed ? 0 : 1);
