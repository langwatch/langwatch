/** Seeds the mixed-cause rows on a workbench: the ACME email sorter, scored by exact match. */

import { EMAIL_SORTER_PROMPT, MIXED_CAUSE_ROWS } from "./seed-mixed-cause-rows";
import {
  BASELINE_TARGET_ID,
  buildBaselineTarget,
  buildExactMatchEvaluator,
  DATASET_ID,
  type SeededWorkbench,
} from "./seed-optimization-workbench";
import { api, ensurePromptId } from "./workbench-rest";

const NAME = "email-sorter";

const COLUMNS = ["input", "order_status", "expected_output"].map((name) => ({
  id: name,
  name,
  type: "string",
}));

export async function seedMixedCauseWorkbench(): Promise<SeededWorkbench> {
  // Five runs in a row each need an experiment and a prompt of their own.
  const stampedName = `${NAME}-${Date.now()}`;
  const promptId = await ensurePromptId({ handle: stampedName, prompt: EMAIL_SORTER_PROMPT });
  const records = {
    input: MIXED_CAUSE_ROWS.map((row) => row.input),
    order_status: MIXED_CAUSE_ROWS.map((row) => row.orderStatus),
    expected_output: MIXED_CAUSE_ROWS.map((row) => row.expected),
  };
  const dataset = {
    id: DATASET_ID,
    name: `${NAME} dataset`,
    type: "inline",
    inline: { columns: COLUMNS, records },
    columns: COLUMNS,
  };
  const created = await api({
    method: "POST",
    path: "/api/experiments",
    body: {
      name: stampedName,
      state: {
        name: NAME,
        datasets: [dataset],
        activeDatasetId: DATASET_ID,
        evaluators: [buildExactMatchEvaluator()],
        targets: [buildBaselineTarget({ promptId })],
      },
    },
  });
  return {
    experimentSlug: created.slug,
    experimentId: created.id,
    datasetId: DATASET_ID,
    baselineTargetId: BASELINE_TARGET_ID,
    promptId,
    version: created.version,
  };
}
