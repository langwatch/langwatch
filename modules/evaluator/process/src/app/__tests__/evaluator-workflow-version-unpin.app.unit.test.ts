import { describe, expect, it } from "vitest";

import type {
  EvaluatorWorkflowVersionService,
  WorkflowUnpinReport,
} from "../../services/evaluator-workflow-version.service.ts";
import { ada, projectId, setup } from "./evaluator-workflow-version.fixture.ts";

function run(
  versions: EvaluatorWorkflowVersionService,
  input: { dryRun: boolean; afterId?: string | null },
) {
  const saved: WorkflowUnpinReport[] = [];
  const report = versions.unpinAutomatic({
    dryRun: input.dryRun,
    signal: new AbortController().signal,
    afterId: input.afterId ?? null,
    onPage: async (page) => void saved.push(page),
  });
  return { report, saved };
}

type Context = ReturnType<typeof setup>;

/** A workflow whose version 1 is published. */
function published(context: Context, workflowId: string) {
  context.store.add(workflowId);
  context.store.commit({ workflowId, inputs: ["question"], publish: true });
}

/** A workflow evaluator created and renamed, then pinned in place as the #10755 step did. */
async function pinnedAtUpgrade(
  context: Context,
  { id = "evaluator_upgraded", workflowId = "workflow_1" } = {},
) {
  const { app, repository } = context;
  await app.create({
    id,
    projectId,
    name: "Judge",
    type: "workflow",
    config: {},
    workflowId,
    caller: ada,
  });
  await app.update({ id, projectId, data: { name: `${id}, renamed` }, caller: ada });
  const { publishedId } = await workflowPublication(context, id);
  repository.seedUpgradePin({ id, workflowVersionId: publishedId });
  return id;
}

async function workflowPublication(context: Context, id: string) {
  const evaluator = await context.app.getById({ id, projectId });
  const { published } = await context.store.api.getFields!({
    workflowId: evaluator.workflowId!,
    projectId,
  });
  return { publishedId: published!.id };
}

/** A workflow evaluator a release since #10755 pinned at create, with no message. */
async function pinnedAtCreate(context: Context, id = "evaluator_created") {
  await context.repository.create({
    id,
    projectId,
    name: "Judge",
    type: "workflow",
    config: {},
    workflowId: "workflow_1",
    workflowVersionId: "workflow_1_v1",
  });
  return id;
}

async function pinsOf(context: Context, id: string) {
  const head = await context.app.getById({ id, projectId });
  const { versions } = await context.app.listVersions({ projectId, evaluatorId: id });
  return {
    row: head.workflowVersionId ?? null,
    versions: versions.map((row) => row.workflowVersionId ?? null),
    count: versions.length,
  };
}

describe("the upgrade step that unpins automatic workflow pins", () => {
  /** @scenario "The upgrade step lets evaluators pinned at upgrade follow the latest again" */
  it("unpins the evaluator and its versions, appends nothing, and a second run writes nothing", async () => {
    const context = setup();
    const id = await pinnedAtUpgrade(context);
    expect((await pinsOf(context, id)).versions).toEqual(["workflow_1_v1", "workflow_1_v1"]);

    await expect(run(context.versions, { dryRun: false }).report).resolves.toMatchObject({
      unpinned: 1,
    });

    expect(await pinsOf(context, id)).toEqual({ row: null, versions: [null, null], count: 2 });
    await expect(run(context.versions, { dryRun: false }).report).resolves.toMatchObject({
      scanned: 0,
      unpinned: 0,
    });
  });

  /** @scenario "The upgrade step keeps a pin someone chose in the editor" */
  it("keeps a pin chosen with Use version and the versions since, clearing the ones before", async () => {
    const context = setup();
    const id = await pinnedAtUpgrade(context);
    context.store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
    await context.app.useWorkflowVersion({ id, projectId, caller: ada });
    await context.app.update({ id, projectId, data: { name: "Judge, again" }, caller: ada });

    await expect(run(context.versions, { dryRun: false }).report).resolves.toMatchObject({
      unpinned: 1,
    });

    expect(await pinsOf(context, id)).toEqual({
      row: "workflow_1_v2",
      versions: ["workflow_1_v2", "workflow_1_v2", null, null],
      count: 4,
    });
  });

  /** @scenario "The upgrade step unpins an evaluator pinned for someone at create" */
  it("unpins an evaluator a release pinned at create", async () => {
    const context = setup();
    const id = await pinnedAtCreate(context);

    await run(context.versions, { dryRun: false }).report;

    expect(await pinsOf(context, id)).toEqual({ row: null, versions: [null], count: 1 });
  });

  /** @scenario "The upgrade step unpins a pin a workflow change wrote after a chosen pin" */
  it("unpins a pin a workflow change wrote, keeping the chosen one on the old workflow", async () => {
    const context = setup();
    const pinned = await context.createPinned();
    published(context, "workflow_b");
    await context.repository.update({
      id: pinned.id,
      projectId,
      data: { workflowId: "workflow_b" },
      workflowVersionId: "workflow_b_v1",
    });

    await run(context.versions, { dryRun: false }).report;

    expect(await pinsOf(context, pinned.id)).toEqual({
      row: null,
      versions: [null, "workflow_1_v1", null],
      count: 3,
    });
  });

  /** @scenario "The upgrade step's dry run writes nothing" */
  it("reports what it would unpin and writes nothing on a dry run", async () => {
    const context = setup();
    const id = await pinnedAtUpgrade(context);

    const { report, saved } = run(context.versions, { dryRun: true });

    await expect(report).resolves.toMatchObject({ scanned: 1, wouldUnpin: 1, unpinned: 0 });
    expect(saved).toEqual([]);
    expect((await pinsOf(context, id)).row).toBe("workflow_1_v1");
  });

  /** @scenario "The upgrade step resumes after its checkpoint" */
  it("resumes after the evaluator its checkpoint names", async () => {
    const context = setup();
    published(context, "workflow_b");
    const first = await pinnedAtUpgrade(context, { id: "evaluator_a" });
    const second = await pinnedAtUpgrade(context, { id: "evaluator_b", workflowId: "workflow_b" });

    await run(context.versions, { dryRun: false, afterId: first }).report;

    expect((await pinsOf(context, first)).row).toBe("workflow_1_v1");
    expect((await pinsOf(context, second)).row).toBeNull();
  });

  /** @scenario "After a rollback the upgrade step keeps both releases' chosen pins" */
  it("re-run after a rollback unpins what the old release pinned for someone, nothing chosen", async () => {
    const context = setup();
    await pinnedAtUpgrade(context);
    await run(context.versions, { dryRun: false }).report;
    published(context, "workflow_chosen_before");
    published(context, "workflow_chosen_old");
    const chosenBefore = await context.createPinned("workflow_chosen_before");
    const atCreate = await pinnedAtCreate(context, "evaluator_rollback_create");
    const chosenOld = await context.createPinned("workflow_chosen_old");

    await run(context.versions, { dryRun: false }).report;

    expect((await pinsOf(context, atCreate)).row).toBeNull();
    expect((await pinsOf(context, chosenBefore.id)).row).toBe("workflow_chosen_before_v1");
    expect((await pinsOf(context, chosenOld.id)).row).toBe("workflow_chosen_old_v1");
  });
});
