import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  WorkflowNotFoundError,
  WorkflowVersionNotFoundError,
  type WorkflowApi,
  type WorkflowEvaluatorFields,
} from "@langwatch/workflow-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import {
  EvaluatorWorkflowVersionService,
  type WorkflowPinBackfillReport,
} from "../../services/evaluator-workflow-version.service.ts";
import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const ada = { type: "user", id: "user_ada" } as const;

/** One workflow's committed versions, each the entry inputs it reads, and the one it publishes. */
function workflowStore() {
  const workflows = new Map<
    string,
    { versions: { id: string; version: string; inputs: string[] }[]; publishedId: string | null }
  >();
  const add = (workflowId: string) =>
    workflows.set(workflowId, { versions: [], publishedId: null });
  const commit = (input: { workflowId: string; inputs: string[]; publish: boolean }) => {
    const workflow = workflows.get(input.workflowId)!;
    const number = workflow.versions.length + 1;
    const id = `${input.workflowId}_v${number}`;
    workflow.versions.push({ id, version: String(number), inputs: input.inputs });
    if (input.publish) workflow.publishedId = id;
    return id;
  };
  const require = (workflowId: string) => {
    const workflow = workflows.get(workflowId);
    if (!workflow) throw new WorkflowNotFoundError(workflowId, projectId);
    return workflow;
  };
  const api: Partial<WorkflowApi> = {
    assertInProject: async ({ workflowId }) => void require(workflowId),
    setWorkflowFlags: async () => void 0,
    getById: async ({ id }) =>
      ({ id, name: "Judge", icon: null, publishedId: require(id).publishedId }) as never,
    getFields: async ({ workflowId, versionId }): Promise<WorkflowEvaluatorFields> => {
      const workflow = require(workflowId);
      const named = versionId ? workflow.versions.find((row) => row.id === versionId) : undefined;
      if (versionId && !named) throw new WorkflowVersionNotFoundError(versionId);
      const current = named ?? workflow.versions.at(-1);
      const published = workflow.versions.find((row) => row.id === workflow.publishedId);
      return {
        workflowId,
        workflowName: "Judge",
        fields: (current?.inputs ?? []).map((identifier) => ({ identifier, type: "str" })),
        outputFields: [],
        ...(named ? { version: { id: named.id, version: named.version } } : {}),
        published: published ? { id: published.id, version: published.version } : null,
      };
    },
  };
  return {
    add,
    commit,
    api,
    unpublish: (workflowId: string) => void (require(workflowId).publishedId = null),
  };
}

function setup() {
  const store = workflowStore();
  store.add("workflow_1");
  store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
  const repository = MemoryEvaluatorRepository.create();
  const permissions = createApiFixture<AuthzApi>({
    hasPermission: async () => true,
    getScope: async () => ({ type: "project", id: projectId }) as never,
    can: async () => true,
  });
  const { app } = createEvaluatorTestApp({ repository, permissions, workflows: store.api });
  const versions = EvaluatorWorkflowVersionService.create({
    repository,
    workflows: store.api as Pick<WorkflowApi, "getById" | "getFields">,
  });
  const createEvaluator = (workflowId = "workflow_1") =>
    app.create({
      id: `evaluator_${workflowId}`,
      projectId,
      name: "Judge",
      type: "workflow",
      config: {},
      workflowId,
      caller: ada,
    });
  return { app, store, repository, versions, createEvaluator };
}

describe("a workflow evaluator's workflow version", () => {
  /** @scenario "Creating a workflow evaluator records the published workflow version" */
  it("records the published version when created", async () => {
    const { app, createEvaluator } = setup();
    const created = await createEvaluator();

    expect(created.workflowVersionId).toBe("workflow_1_v1");
    const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
    expect(versions.map((row) => row.workflowVersionId)).toEqual(["workflow_1_v1"]);
  });

  describe("when a new workflow version is published", () => {
    let app: ReturnType<typeof setup>["app"];
    let created: Awaited<ReturnType<ReturnType<typeof setup>["createEvaluator"]>>;

    beforeEach(async () => {
      const context = setup();
      app = context.app;
      created = await context.createEvaluator();
      context.store.commit({
        workflowId: "workflow_1",
        inputs: ["question", "context"],
        publish: true,
      });
    });

    /** @scenario "Publishing a new workflow version leaves the evaluator on its version" */
    it("keeps running and reading the fields of the version it recorded", async () => {
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.fields.map((field) => field.identifier)).toEqual(["question"]);
    });

    /** @scenario "The evaluator says a newer workflow version is published" */
    it("says which version it runs and which one the workflow publishes", async () => {
      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.workflowVersion).toEqual({ id: "workflow_1_v1", version: "1" });
      expect(withFields?.publishedWorkflowVersion).toEqual({ id: "workflow_1_v2", version: "2" });
    });
  });

  /** @scenario "A workflow that no evaluator wraps runs its published version" */
  it("runs the published version of a workflow no evaluator wraps", async () => {
    const { app } = setup();

    await expect(
      app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
    ).resolves.toEqual({ kind: "published" });
  });

  describe("when the person updates the evaluator to the published version", () => {
    /** @scenario "Updating the evaluator moves it to the published workflow version" */
    it("appends a version that records the published workflow version", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await app.useWorkflowVersion({ id: created.id, projectId, caller: ada });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions[0]).toMatchObject({
        version: 2,
        workflowVersionId: "workflow_1_v2",
        commitMessage: "Runs workflow version 2",
        authorId: ada.id,
      });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v2" });
    });

    /** @scenario "Updating to a version the workflow no longer publishes is refused" */
    it("refuses the version the editor offered when a later one was published since", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      const offered = store.commit({
        workflowId: "workflow_1",
        inputs: ["question"],
        publish: true,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await expect(
        app.useWorkflowVersion({
          id: created.id,
          projectId,
          workflowVersionId: offered,
          caller: ada,
        }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_version_not_published" });

      const head = await app.getById({ id: created.id, projectId });
      expect(head.workflowVersionId).toBe("workflow_1_v1");
    });

    /** @scenario "A run at an evaluator version that ran another workflow uses that version's pin" */
    it("reads a version's pin only for the workflow that version ran", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.add("workflow_b");
      store.commit({ workflowId: "workflow_b", inputs: ["answer"], publish: true });
      await app.update({
        id: created.id,
        projectId,
        data: { workflowId: "workflow_b" },
        caller: ada,
      });

      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1", version: 1 }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_b", version: 1 }),
      ).resolves.toEqual({ kind: "published" });
    });

    /** @scenario "A run that names its evaluator reads that evaluator's pin, not another's" */
    it("reads the named evaluator's pin when another evaluator wraps the workflow now", async () => {
      const { app, store, createEvaluator } = setup();
      const first = await createEvaluator();
      store.add("workflow_b");
      store.commit({ workflowId: "workflow_b", inputs: ["answer"], publish: true });
      await app.update({
        id: first.id,
        projectId,
        data: { workflowId: "workflow_b" },
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
      const second = await app.create({
        id: "evaluator_second",
        projectId,
        name: "Second judge",
        type: "workflow",
        config: {},
        workflowId: "workflow_1",
        caller: ada,
      });
      expect(second.workflowVersionId).toBe("workflow_1_v2");

      await expect(
        app.resolveWorkflowVersion({
          projectId,
          workflowId: "workflow_1",
          evaluatorId: first.id,
          version: 1,
        }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
    });

    /** @scenario "A run that names an evaluator archived since never reads another evaluator's pin" */
    it("runs the published version when the named evaluator was archived", async () => {
      const { app, store, createEvaluator } = setup();
      const first = await createEvaluator();
      await app.archive({ id: first.id, projectId, caller: ada });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
      const second = await app.create({
        id: "evaluator_second",
        projectId,
        name: "Second judge",
        type: "workflow",
        config: {},
        workflowId: "workflow_1",
        caller: ada,
      });
      expect(second.workflowVersionId).toBe("workflow_1_v2");
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });

      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1", evaluatorId: first.id }),
      ).resolves.toEqual({ kind: "published" });
    });

    /** @scenario "Moving an evaluator from a workflow to code clears its workflow version" */
    it("records no workflow version once the evaluator runs code", async () => {
      const { app, createEvaluator } = setup();
      const created = await createEvaluator();

      await app.update({
        id: created.id,
        projectId,
        data: {
          type: "code",
          workflowId: null,
          config: {
            code: "def evaluate(data):\n  return True",
            inputs: [{ identifier: "output", type: "str" }],
            outputs: [{ identifier: "passed", type: "bool" }],
          },
        },
        caller: ada,
      });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions.map((row) => [row.type, row.workflowVersionId])).toEqual([
        ["code", null],
        ["workflow", "workflow_1_v1"],
      ]);
    });

    /** @scenario "Moving an evaluator back from code to its workflow records the published version" */
    it("records the published version again once the evaluator runs its workflow again", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      const code = {
        code: "def evaluate(data):\n  return True",
        inputs: [{ identifier: "output", type: "str" }],
        outputs: [{ identifier: "passed", type: "bool" }],
      };
      await app.update({
        id: created.id,
        projectId,
        data: { type: "code", config: code },
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });

      const back = await app.update({
        id: created.id,
        projectId,
        data: { type: "workflow", config: {} },
        caller: ada,
      });

      expect(back.workflowVersionId).toBe("workflow_1_v2");
      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions.map((row) => [row.type, row.workflowVersionId])).toEqual([
        ["workflow", "workflow_1_v2"],
        ["code", null],
        ["workflow", "workflow_1_v1"],
      ]);
    });

    /** @scenario "An evaluator version at a label keeps the workflow version it recorded" */
    it("keeps a labelled earlier version on the workflow version it recorded", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      await app.assignLabel({
        projectId,
        evaluatorId: created.id,
        label: "production",
        version: 1,
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });
      await app.useWorkflowVersion({ id: created.id, projectId, caller: ada });

      const head = await app.getById({ id: created.id, projectId });
      const atLabel = await app.atLabelOrLatest({ evaluator: head, label: "production" });
      expect(atLabel.workflowVersionId).toBe("workflow_1_v1");
      await expect(
        app.resolveWorkflowVersion({
          projectId,
          workflowId: "workflow_1",
          version: atLabel.version ?? null,
        }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
    });

    /** @scenario "Updating to the published version when it already runs it writes nothing" */
    it("appends nothing when it already runs the published version", async () => {
      const { app, createEvaluator } = setup();
      const created = await createEvaluator();

      await app.useWorkflowVersion({ id: created.id, projectId, caller: ada });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions).toHaveLength(1);
    });

    /** @scenario "Updating an evaluator whose workflow publishes nothing is refused" */
    it("refuses when the workflow publishes nothing", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.unpublish("workflow_1");

      await expect(
        app.useWorkflowVersion({ id: created.id, projectId, caller: ada }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_not_published" });
    });

    /** @scenario "Pinning the version the editor offered is refused once the workflow publishes nothing" */
    it("refuses the offered version once the workflow publishes nothing", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      const offered = store.commit({
        workflowId: "workflow_1",
        inputs: ["context"],
        publish: true,
      });
      store.unpublish("workflow_1");

      await expect(
        app.useWorkflowVersion({
          id: created.id,
          projectId,
          workflowVersionId: offered,
          caller: ada,
        }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_not_published" });
      expect((await app.getById({ id: created.id, projectId })).workflowVersionId).toBe(
        "workflow_1_v1",
      );
    });
  });

  describe("when the evaluator records no workflow version", () => {
    /** @scenario "An evaluator that records no workflow version offers to pin the published one" */
    it("reads the current fields and names the published version", async () => {
      const { app, store, createEvaluator } = setup();
      store.add("workflow_draft");
      store.commit({ workflowId: "workflow_draft", inputs: ["answer"], publish: false });
      const created = await createEvaluator("workflow_draft");
      store.commit({ workflowId: "workflow_draft", inputs: ["answer"], publish: true });

      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(created.workflowVersionId).toBeNull();
      expect(withFields?.workflowVersion).toBeUndefined();
      expect(withFields?.publishedWorkflowVersion).toEqual({
        id: "workflow_draft_v2",
        version: "2",
      });
    });

    /** @scenario "An evaluator that records no workflow version asks for the published version's fields" */
    it("asks for the published version's fields, not a later draft's", async () => {
      const { app, repository, store, createEvaluator } = setup();
      const created = await createEvaluator();
      await repository.update({ id: created.id, projectId, data: {}, workflowVersionId: null });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: false });

      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.fields.map((field) => field.identifier)).toEqual(["question"]);
      expect(withFields?.workflowVersion).toBeUndefined();
      expect(withFields?.publishedWorkflowVersion).toEqual({ id: "workflow_1_v1", version: "1" });
      const resolved = await app.resolveForExecution({ idOrSlug: created.id, projectId });
      expect(resolved.requiredFields).toEqual(["question"]);
    });
  });
});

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
