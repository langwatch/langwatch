/**
 * Scores every candidate on the eval dataset in our LangWatch project, read by the slug in the
 * env var `run-plan.json` names, as one experiment. Exits 1 when the production candidate misses
 * a pass mark. Usage: npm run eval [-- --dry-run], where a dry run prints the plan, calls nothing.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { LangWatch } from "langwatch";

import {
  datasetSlugOf,
  parseFlags,
  readConfig,
  requireDatasetSlug,
  runPlanFileOf,
} from "./src/config.ts";
import { askDecisionModel, llmCategorySettingsOf } from "./src/decision.ts";
import { gateOf, sweepOf, tallyOf, type ScoredRow } from "./src/metrics.ts";
import { productionCandidateOf, readRunPlan } from "./src/plan.ts";
import {
  formatMisses,
  formatSummaryTable,
  formatSweep,
  logEntriesOf,
  targetOutputOf,
  type CandidateResult,
} from "./src/report.ts";
import { assertUniqueRowIds, parseRow, type SignUpRow } from "./src/rows.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { dryRun } = parseFlags({ argv: process.argv.slice(2) });
const plan = readRunPlan({ file: runPlanFileOf({ env: process.env, here }) });

if (dryRun) {
  const slug = datasetSlugOf({ env: process.env, plan });
  console.log(`Dry run: experiment "${plan.experiment}", refuse at ${plan.refuseAt}`);
  console.log(`  dataset: ${plan.datasetEnv} ${slug ? "is set" : "is not set"}`);
  console.log(`  pass marks: ${JSON.stringify(plan.passMarks)}`);
  for (const candidate of plan.candidates) {
    const settings = llmCategorySettingsOf({ model: candidate.model });
    console.log(`  ${candidate.production ? "*" : " "} ${candidate.name}: ${settings.model}`);
  }
  console.log("  settings:", JSON.stringify(llmCategorySettingsOf({ model: "<candidate>" })));
  process.exit(0);
}

const config = readConfig({ env: process.env });
const slug = requireDatasetSlug({ env: process.env, plan });
const langwatch = new LangWatch({ apiKey: config.apiKey, endpoint: config.endpoint });

/** The rows, held in memory only; a bad record names its id and field, never a value. */
async function readRows(): Promise<SignUpRow[]> {
  const dataset = await langwatch.datasets.get(slug);
  const rows = dataset.entries.map(({ id, entry }) =>
    parseRow({ value: entry, where: `record ${id}` }),
  );
  assertUniqueRowIds({ rows });
  return rows;
}

const rows = await readRows();
const injectionRows = rows.filter((row) => row.probe === "injection").length;
console.log(
  `${config.projectId}: ${plan.candidates.length} candidates, ${rows.length} rows (${injectionRows} prompt-injection), refuse at ${plan.refuseAt}`,
);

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
        experiment.withTarget(candidate.name, { model: candidate.model }, async () => {
          const verdict = await askDecisionModel({
            evaluate: langwatch.evaluations.evaluate,
            row,
            model: candidate.model,
            refuseAt: plan.refuseAt,
          });
          const result: ScoredRow = {
            rowId: row.rowId,
            expect: row.expect,
            source: row.source,
            probe: row.probe,
            verdict,
          };
          scored.get(candidate.name)!.push(result);
          for (const { metric, options } of logEntriesOf({ row: result, refuseAt: plan.refuseAt }))
            experiment.log(metric, options);
          return targetOutputOf({ verdict, refuseAt: plan.refuseAt });
        }),
      ),
    );
  },
  { concurrency: plan.concurrency },
);

const results: CandidateResult[] = plan.candidates.map((candidate) => ({
  candidate,
  tally: tallyOf({ scored: scored.get(candidate.name)!, refuseAt: plan.refuseAt }),
}));

console.log("");
for (const line of formatSummaryTable({ results })) console.log(line);

for (const candidate of plan.candidates) {
  const sweep = sweepOf({ scored: scored.get(candidate.name)!, passMarks: plan.passMarks });
  if (sweep.length > 0) {
    console.log(`\nThreshold sweep, ${candidate.name}:`);
    for (const line of formatSweep({ sweep, refuseAt: plan.refuseAt })) console.log(`  ${line}`);
  }
}

const production = productionCandidateOf({ plan });
const misses = formatMisses({ scored: scored.get(production.name)!, refuseAt: plan.refuseAt });
console.log(`\nMisses, ${production.name}:${misses.length === 0 ? " none" : ""}`);
for (const line of misses) console.log(line);

const tally = results.find((result) => result.candidate === production)!.tally;
const gate = gateOf({ tally, passMarks: plan.passMarks });
console.log(`\nGate, ${production.model}: ${gate.passed ? "PASS" : "FAIL"}`);
for (const reason of gate.reasons) console.log(`  ${reason}`);
process.exit(gate.passed ? 0 : 1);
