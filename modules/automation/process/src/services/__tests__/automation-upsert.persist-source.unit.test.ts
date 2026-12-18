/**
 * @vitest-environment node
 * The drawer's save of a dataset or label automation keeps a source for what it writes.
 * @see specs/trigger-dataset-rows.feature
 * @see specs/trigger-add-label.feature
 */
import type { AutomationApiUpsertInput } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { followUpRig, PROJECT, rowsQuery } from "./fixtures/follow-up-actions.fixture.ts";

const AUTHOR = { id: "user-1" };
const ERROR_FILTERS = { "traces.error": ["true"] };

function draft(overrides: Partial<AutomationApiUpsertInput> = {}): AutomationApiUpsertInput {
  return {
    projectId: PROJECT,
    name: "Collect failures",
    action: "ADD_TO_DATASET",
    filters: {},
    actionParams: { datasetId: "dataset_1" },
    templates: {},
    ...overrides,
  };
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string };
  }
  throw new Error("the save was not refused");
}

describe("Feature: a dataset or label automation keeps a source for what it writes", () => {
  /** @scenario "The drawer refuses an edit that leaves a dataset trigger with no row source" */
  it("refuses an edit that drops the query of a dataset trigger with no mapping", async () => {
    const rig = followUpRig();
    const saved = await rig.authoring.save({
      input: draft({ query: rowsQuery("mon-1"), monitorId: "mon-1" }),
      author: AUTHOR,
    });

    const edited = await refusal(
      rig.authoring.save({
        input: draft({ triggerId: saved.id, query: null, filters: ERROR_FILTERS }),
        author: AUTHOR,
      }),
    );

    expect(edited).toMatchObject({ code: "automation_dataset_row_source_missing" });
    expect((await rig.triggers.findById({ projectId: PROJECT, triggerId: saved.id }))?.query).toBe(
      rowsQuery("mon-1"),
    );
  });

  /** @scenario "A label automation without a query is refused at save" */
  it("refuses a label automation on old filters, on create and on an edit", async () => {
    const rig = followUpRig();
    const label = { action: "ADD_LABEL" as const, actionParams: { label: "needs-review" } };
    const saved = await rig.authoring.save({
      input: draft({ ...label, query: rowsQuery("mon-1"), monitorId: "mon-1" }),
      author: AUTHOR,
    });

    const created = await refusal(
      rig.authoring.save({ input: draft({ ...label, filters: ERROR_FILTERS }), author: AUTHOR }),
    );
    const edited = await refusal(
      rig.authoring.save({
        input: draft({ ...label, triggerId: saved.id, query: null, filters: ERROR_FILTERS }),
        author: AUTHOR,
      }),
    );

    expect(created).toMatchObject({ code: "automation_label_query_required" });
    expect(edited).toMatchObject({ code: "automation_label_query_required" });
    expect(rig.store.triggers.size).toBe(1);
  });
});
