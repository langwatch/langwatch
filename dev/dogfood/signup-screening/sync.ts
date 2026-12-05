/**
 * Makes the synthetic dataset in our own project match `rows/*.jsonl`, matched on `rowId`, through
 * the SDK's datasets API. `--dry-run` prints the changes and writes nothing.
 * Usage: npm run sync [-- --dry-run]
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DatasetNotFoundError, LangWatch } from "langwatch";

import { parseFlags, privateDatasetSlugOf, readConfig, runPlanFileOf } from "./src/config.ts";
import { readRunPlan } from "./src/plan.ts";
import { readRowFiles, toDatasetEntry } from "./src/rows.ts";
import { applyChanges, type DatasetWriter } from "./src/sync-apply.ts";
import { DATASET_COLUMN_TYPES, diffDataset, missingColumnsOf } from "./src/sync-diff.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { dryRun } = parseFlags({ argv: process.argv.slice(2) });
const config = readConfig({ env: process.env });
const plan = readRunPlan({ file: runPlanFileOf({ env: process.env, here }) });
// Refuses a private slug that names the synthetic dataset before anything is written.
privateDatasetSlugOf({ env: process.env, plan });
const rows = readRowFiles({ dir: join(here, "rows") });
const langwatch = new LangWatch({ apiKey: config.apiKey, endpoint: config.endpoint });
const slug = plan.syntheticDataset;

const existing = await langwatch.datasets.get(slug).catch((error: unknown) => {
  if (error instanceof DatasetNotFoundError) return null;
  throw error;
});

console.log(
  `${dryRun ? "Dry run: " : ""}${config.projectId}, dataset ${slug}, ${rows.length} rows`,
);

if (!existing) {
  console.log(`  + dataset ${slug} with ${rows.length} rows`);
  if (!dryRun) {
    const created = await langwatch.datasets.create({
      name: slug,
      columnTypes: [...DATASET_COLUMN_TYPES],
      entries: rows.map(toDatasetEntry),
    });
    if (created.slug !== slug) {
      throw new Error(`The dataset was created as "${created.slug}"; set syntheticDataset to it`);
    }
  }
} else {
  const missing = missingColumnsOf({ columnTypes: existing.columnTypes });
  if (missing.length > 0) {
    console.log(`  ~ columns: add ${missing.join(", ")}`);
    if (!dryRun) {
      await langwatch.datasets.update(slug, {
        columnTypes: [
          ...existing.columnTypes,
          ...DATASET_COLUMN_TYPES.filter(({ name }) => missing.includes(name)),
        ],
      });
    }
  }
  const { changes, foreign } = diffDataset({
    rows,
    records: existing.entries.map(({ id, entry }) => ({ id, entry })),
  });
  const writer: DatasetWriter = {
    createRecords: async ({ entries }) => {
      await langwatch.datasets.createRecords(slug, entries);
    },
    updateRecord: async ({ recordId, entry }) => {
      await langwatch.datasets.updateRecord(slug, recordId, entry);
    },
    deleteRecords: async ({ recordIds }) => {
      await langwatch.datasets.deleteRecords(slug, recordIds);
    },
  };
  const counts = await applyChanges({ changes, writer, dryRun, log: console.log });
  console.log(
    `  = ${counts.unchanged} unchanged; ${counts.created} to create, ${counts.updated} to update, ${counts.deleted} to delete`,
  );
  if (foreign.length > 0) {
    console.log(`  ! ${foreign.length} records without a rowId left alone: ${foreign.join(", ")}`);
  }
}
