import { describe, expect, it } from "vitest";

import type {
  EvaluatorWorkflowVersionService,
  WorkflowPinBackfillReport,
} from "../../services/evaluator-workflow-version.service.ts";
import { ada, projectId, setup } from "./evaluator-workflow-version.fixture.ts";

describe("the upgrade step that pins existing workflow evaluators", () => {
  /** Evaluators written while their workflow published nothing, then edited, then published. */
  async function writtenBeforePins() {
    const context = setup();
    const { app, store, createEvaluator } = context;
    store.add("workflow_old");
    store.commit({ workflowId: "workflow_old", inputs: ["answer"], publish: false });
    const created = await createEvaluator("workflow_old");
    await app.update({ id: created.id, projectId, data: { name: "Judge, renamed" }, caller: ada });
    store.commit({ workflowId: "workflow_old", inputs: ["answer"], publish: true });
    store.add("workflow_never");
    store.commit({ workflowId: "workflow_never", inputs: ["answer"], publish: false });
    const unpublished = await createEvaluator("workflow_never");
    return { ...context, created, unpublished };
  }

  function run(
    versions: EvaluatorWorkflowVersionService,
    input: { dryRun: boolean; afterId?: string | null },
  ) {
    const saved: WorkflowPinBackfillReport[] = [];
    const report = versions.backfill({
      dryRun: input.dryRun,
      signal: new AbortController().signal,
      afterId: input.afterId ?? null,
      onPage: async (page) => void saved.push(page),
    });
    return { report, saved };
  }

  /** @scenario "Existing workflow evaluators are pinned to the published version at upgrade" */
  it("pins each evaluator and each of its versions, and a second run writes nothing", async () => {
    const { app, versions, created } = await writtenBeforePins();

    const first = run(versions, { dryRun: false });
    await expect(first.report).resolves.toMatchObject({ written: 1 });
    const { versions: rows } = await app.listVersions({ projectId, evaluatorId: created.id });
    expect(rows.map((row) => row.workflowVersionId)).toEqual([
      "workflow_old_v2",
      "workflow_old_v2",
    ]);
    expect((await app.getById({ id: created.id, projectId })).workflowVersionId).toBe(
      "workflow_old_v2",
    );

    await expect(run(versions, { dryRun: false }).report).resolves.toMatchObject({ written: 0 });
  });

  /** @scenario "The upgrade step pins each evaluator version to its own workflow's published version" */
  it("pins an older version that ran another workflow to that workflow's version", async () => {
    const { app, store, repository, versions, created } = await writtenBeforePins();
    store.add("workflow_next");
    store.commit({ workflowId: "workflow_next", inputs: ["answer"], publish: true });
    await repository.update({
      id: created.id,
      projectId,
      data: { workflowId: "workflow_next" },
      workflowVersionId: null,
    });

    await run(versions, { dryRun: false }).report;

    const { versions: rows } = await app.listVersions({ projectId, evaluatorId: created.id });
    expect(rows.map((row) => [row.workflowId, row.workflowVersionId])).toEqual([
      ["workflow_next", "workflow_next_v1"],
      ["workflow_old", "workflow_old_v2"],
      ["workflow_old", "workflow_old_v2"],
    ]);
  });

  /** @scenario "The upgrade step pins the workflow versions of an evaluator that now runs code" */
  it("pins the workflow versions of an evaluator whose latest version runs code", async () => {
    const { app, repository, versions, created } = await writtenBeforePins();
    await repository.update({
      id: created.id,
      projectId,
      data: { type: "code", workflowId: null },
    });

    await run(versions, { dryRun: false }).report;

    const { versions: rows } = await app.listVersions({ projectId, evaluatorId: created.id });
    expect(rows.map((row) => [row.type, row.workflowVersionId])).toEqual([
      ["code", null],
      ["workflow", "workflow_old_v2"],
      ["workflow", "workflow_old_v2"],
    ]);
  });

  /** @scenario "The upgrade step's dry run writes nothing" */
  it("reports what it would pin on a dry run and writes nothing", async () => {
    const { app, versions, created } = await writtenBeforePins();

    const dry = run(versions, { dryRun: true });
    await expect(dry.report).resolves.toMatchObject({ wouldWrite: 1, written: 0 });
    expect(dry.saved).toEqual([]);
    expect((await app.getById({ id: created.id, projectId })).workflowVersionId).toBeNull();
  });

  /** @scenario "The upgrade step leaves an evaluator whose workflow publishes nothing to the published version" */
  it("counts an evaluator whose workflow publishes nothing and leaves it unpinned", async () => {
    const { app, versions, unpublished } = await writtenBeforePins();

    await expect(run(versions, { dryRun: false }).report).resolves.toMatchObject({
      unpublished: 1,
    });
    expect((await app.getById({ id: unpublished.id, projectId })).workflowVersionId).toBeNull();
  });

  it("resumes after the page its checkpoint names", async () => {
    const { versions, created, unpublished } = await writtenBeforePins();
    const last = [created.id, unpublished.id].toSorted().at(-1)!;

    await expect(run(versions, { dryRun: false, afterId: last }).report).resolves.toMatchObject({
      scanned: 0,
    });
  });
});
