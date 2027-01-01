/**
 * @vitest-environment node
 * Which setting a table's rows are compared with.
 * @see modules/data-retention/specs/stored-retention-count.feature
 */
import { describe, expect, it } from "vitest";

import { retentionClassOfTable } from "../stored-retention-count.rules.ts";

describe("the setting a table's rows are compared with", () => {
  it.each([
    ["stored_spans_id_index", "traces"],
    ["evaluation_runs_by_trace_id_index", "traces"],
    ["simulation_runs_by_batch_run_id_index", "scenarios"],
    ["experiment_runs_by_experiment_id_index", "experiments"],
    ["instant_eval_runs", "forever"],
    ["governance_cost_rollup_1d", "forever"],
  ])("compares %s with %s", (table, retentionClass) => {
    expect(retentionClassOfTable(table)).toEqual({ retentionClass, isListed: true });
  });

  /** @scenario "An id index that copies no retention is compared with forever" */
  it.each(["gateway_spend_id_index", "gateway_budget_ledger_events_id_index"])(
    "compares %s with forever",
    (table) => {
      expect(retentionClassOfTable(table)).toEqual({ retentionClass: "forever", isListed: true });
    },
  );

  it("compares an unlisted table and its id index with the traces setting", () => {
    for (const table of ["gateway_spend", "made_up_sessions", "made_up_sessions_id_index"]) {
      expect(retentionClassOfTable(table)).toEqual({ retentionClass: "traces", isListed: false });
    }
  });
});
