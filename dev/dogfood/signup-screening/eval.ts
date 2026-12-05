/**
 * Scores every candidate on every row as one experiment: `rows/`, plus the private dataset when
 * its env var names one. Exits 1 when the production candidate misses a pass mark on any set.
 * Usage: npm run eval [-- --dry-run], where a dry run prints what it would ask and calls nothing.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LangWatch } from "langwatch";

import { parseFlags, privateDatasetSlugOf, readConfig, runPlanFileOf } from "./src/config.ts";
import { askDecisionModel, evaluationDataOf, llmCategorySettingsOf } from "./src/decision.ts";
import { gateOf, sweepOf, tallyOf, type RowSet, type ScoredRow } from "./src/metrics.ts";
import { productionCandidateOf, readRunPlan } from "./src/plan.ts";
import {
  formatMisses,
  formatSummaryTable,
  formatSweep,
  logEntryOf,
  targetOutputOf,
  type CandidateResult,
} from "./src/report.ts";
import { parseRow, readRowFiles, type SignUpRow } from "./src/rows.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { dryRun } = parseFlags({ argv: process.argv.slice(2) });
const plan = readRunPlan({ file: runPlanFileOf({ env: process.env, here }) });
const privateSlug = privateDatasetSlugOf({ env: process.env, plan });
const synthetic = readRowFiles({ dir: join(here, "rows") });

if (dryRun) {
  console.log(`Dry run: experiment "${plan.experiment}", refuse at ${plan.refuseAt}`);
  console.log(
    `  ${synthetic.length} synthetic rows; private dataset ${privateSlug ? "set" : "not set"}`,
  );
  for (const candidate of plan.candidates) {
    const settings = llmCategorySettingsOf({ model: candidate.model });
    console.log(`  ${candidate.production ? "*" : " "} ${candidate.name}: ${settings.model}`);
  }
  console.log("  settings:", JSON.stringify(llmCategorySettingsOf({ model: "<candidate>" })));
  if (synthetic[0])
    console.log(`  first row's input:\n${evaluationDataOf({ row: synthetic[0] }).input}`);
  process.exit(0);
}

const config = readConfig({ env: process.env });
const langwatch = new LangWatch({ apiKey: config.apiKey, endpoint: config.endpoint });

/** The private rows, held in memory only; a bad record names its id and field, never a value. */
async function readPrivateRows({ slug }: { slug: string }): Promise<SignUpRow[]> {
  const dataset = await langwatch.datasets.get(slug);
  return dataset.entries.map(({ id, entry }) =>
    parseRow({ value: entry, where: `private record ${id}`, allowExtraColumns: true }),
  );
}

const privateRows = privateSlug ? await readPrivateRows({ slug: privateSlug }) : [];
const items: { row: SignUpRow; set: RowSet }[] = [
  ...synthetic.map((row) => ({ row, set: "synthetic" as const })),
  ...privateRows.map((row) => ({ row, set: "private" as const })),
];
console.log(
  `${config.projectId}: ${plan.candidates.length} candidates, ${synthetic.length} synthetic rows, ${privateRows.length} private rows, refuse at ${plan.refuseAt}`,
);

const scored = new Map(plan.candidates.map((candidate) => [candidate.name, [] as ScoredRow[]]));
const experiment = await langwatch.experiments.init(plan.experiment);
// The experiment's dataset holds ids and labels only; the row's fields stay in this process.
const publicItems = items.map(({ row, set }) => ({
  rowId: row.rowId,
  expect: row.expect,
  source: row.source,
  set,
}));

await experiment.run(
  publicItems,
  async ({ index }) => {
    const { row, set } = items[index]!;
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
            set,
            expect: row.expect,
            source: row.source,
            verdict,
          };
          scored.get(candidate.name)!.push(result);
          const { metric, options } = logEntryOf({ row: result, refuseAt: plan.refuseAt });
          experiment.log(metric, options);
          return targetOutputOf({ verdict });
        }),
      ),
    );
  },
  { concurrency: plan.concurrency },
);

const sets = (["synthetic", "private"] as const).filter((set) =>
  items.some((item) => item.set === set),
);
const results: CandidateResult[] = plan.candidates.flatMap((candidate) =>
  sets.map((set) => ({
    candidate,
    set,
    tally: tallyOf({
      scored: scored.get(candidate.name)!.filter((row) => row.set === set),
      refuseAt: plan.refuseAt,
    }),
  })),
);

console.log("");
for (const line of formatSummaryTable({ results })) console.log(line);

for (const candidate of plan.candidates) {
  for (const set of sets) {
    const rows = scored.get(candidate.name)!.filter((row) => row.set === set);
    const sweep = sweepOf({ scored: rows, passMarks: plan.passMarks });
    if (sweep.length > 0) {
      console.log(`\nThreshold sweep, ${candidate.name}, ${set}:`);
      for (const line of formatSweep({ sweep, refuseAt: plan.refuseAt })) console.log(`  ${line}`);
    }
  }
}

const production = productionCandidateOf({ plan });
const productionRows = scored.get(production.name)!;
const misses = formatMisses({ scored: productionRows, refuseAt: plan.refuseAt });
console.log(`\nMisses, ${production.name}:${misses.length === 0 ? " none" : ""}`);
for (const line of misses) console.log(line);

let failed = false;
for (const set of sets) {
  const tally = results.find((r) => r.candidate === production && r.set === set)!.tally;
  const gate = gateOf({ tally, passMarks: plan.passMarks });
  console.log(`\nGate, ${production.model}, ${set}: ${gate.passed ? "PASS" : "FAIL"}`);
  for (const reason of gate.reasons) console.log(`  ${reason}`);
  failed ||= !gate.passed;
}
process.exit(failed ? 1 : 0);
