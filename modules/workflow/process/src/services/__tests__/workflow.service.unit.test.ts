import {
  type Workflow,
  type WorkflowRunAnswer,
  type WorkflowVersion,
  type WorkflowWithVersion,
  WorkflowNotPublishedError,
  studioClientEventSchema,
  type RunWorkflowCommand,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import {
  type WorkflowDslMigration,
  type WorkflowExecution,
  type WorkflowId,
  type WorkflowExecutionInput,
} from "../../app/workflow.app.ts";
import { MemoryWorkflowRepositories } from "../../repositories/memory/memory.workflow.repositories.ts";
import {
  WorkflowRepository,
  type PersistWorkflowInput,
  type PersistWorkflowVersionInput,
  type WorkflowVersionHistoryRecord,
} from "../../repositories/workflow.repository.ts";
import type {
  StudioEventPreparer,
  StudioEventPreparationInput,
} from "../studio-event-preparer.service.ts";
import { WorkflowService as ServerWorkflowService } from "../workflow.service.ts";
import { TestDatasetService } from "./dataset.service.fake.ts";

const workflow = (id = "workflow_1", projectId = "project_1"): Workflow => ({
  id,
  projectId,
  name: "Triage",
  icon: null,
  description: null,
  latestVersionId: null,
  currentVersionId: null,
  publishedId: null,
  publishedById: null,
  copiedFromWorkflowId: null,
  isEvaluator: false,
  isComponent: false,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

class FakeWorkflowRepository extends WorkflowRepository {
  async findSummaries(): Promise<never> {
    throw new Error("not used by this test");
  }
  async archiveLinked(): Promise<never> {
    throw new Error("not used by this test");
  }
  async deleteUncommitted(): Promise<never> {
    throw new Error("not used by this test");
  }
  async findEvaluators(): Promise<never> {
    throw new Error("not used by this test");
  }
  private readonly workflows = new Map<string, Workflow>();
  private readonly versions = new Map<string, WorkflowVersion>();

  constructor() {
    super();
    this.workflows.set("workflow_1", workflow());
  }
  async findById(input: {
    id: string;
    projectId: string;
    includeVersion?: boolean;
    includeArchived?: boolean;
  }): Promise<WorkflowWithVersion | null> {
    const value = this.workflows.get(input.id);
    const isHiddenArchived = !input.includeArchived && value?.archivedAt;
    const isMissingOrHidden = !value || value.projectId !== input.projectId || isHiddenArchived;
    if (isMissingOrHidden) return null;
    const current = value.currentVersionId ? this.versions.get(value.currentVersionId) : null;
    return {
      ...value,
      ...(input.includeVersion ? { currentVersion: current, latestVersion: current } : {}),
    };
  }
  async findProjectIds(): Promise<string[]> {
    const live = [...this.workflows.values()].filter((item) => !item.archivedAt);
    return [...new Set(live.map((item) => item.projectId))];
  }
  async findAll(input: { projectId: string }): Promise<Workflow[]> {
    return [...this.workflows.values()].filter(
      (item) => item.projectId === input.projectId && !item.archivedAt,
    );
  }
  async findVersions(input: { workflowId: string; projectId: string }): Promise<WorkflowVersion[]> {
    return [...this.versions.values()].filter(
      (item) => item.workflowId === input.workflowId && item.projectId === input.projectId,
    );
  }
  async findVersionHistory(input: {
    workflowId: string;
    projectId: string;
    includeDsl: boolean;
  }): Promise<WorkflowVersionHistoryRecord[]> {
    return (await this.findVersions(input)).reverse().map((item) => ({
      id: item.id,
      version: item.version,
      autoSaved: item.autoSaved,
      commitMessage: item.commitMessage,
      updatedAt: item.updatedAt,
      ...(input.includeDsl ? { dsl: item.dsl } : {}),
      parent: item.parentId
        ? {
            id: item.parentId,
            version: this.versions.get(item.parentId)?.version ?? "",
            commitMessage: this.versions.get(item.parentId)?.commitMessage ?? "",
          }
        : null,
      author: null,
    }));
  }
  async findVersionById(input: { id: string; projectId: string }): Promise<WorkflowVersion | null> {
    const item = this.versions.get(input.id);
    return item?.projectId === input.projectId ? item : null;
  }
  async findVersion(input: {
    id: string;
    workflowId: string;
    projectId: string;
  }): Promise<WorkflowVersion | null> {
    const item = this.versions.get(input.id);
    return item?.workflowId === input.workflowId && item.projectId === input.projectId
      ? item
      : null;
  }
  async findPublishedVersion(input: {
    workflowId: string;
    projectId: string;
    versionId?: string;
  }): Promise<WorkflowVersion | null> {
    const item = this.workflows.get(input.workflowId);
    return item?.publishedId
      ? (this.versions.get(input.versionId ?? item.publishedId) ?? null)
      : null;
  }
  async createWorkflow(input: PersistWorkflowInput): Promise<WorkflowWithVersion> {
    const item = {
      ...workflow(input.id, input.projectId),
      name: input.name,
      icon: input.icon,
      description: input.description,
    };
    this.workflows.set(item.id, item);
    return item;
  }
  async updateWorkflow(input: {
    id: string;
    projectId: string;
    data: Record<string, unknown>;
  }): Promise<Workflow> {
    const item = this.workflows.get(input.id);
    if (!item) throw new Error("missing");
    const updated = { ...item, ...input.data, updatedAt: new Date() } as Workflow;
    this.workflows.set(item.id, updated);
    return updated;
  }
  async createVersion(input: PersistWorkflowVersionInput): Promise<WorkflowVersion> {
    const item = {
      ...input,
      authorId: input.authorId ?? null,
      dsl: input.dsl,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.versions.set(item.id, item);
    return item;
  }
  async updateAutoSavedVersion(
    input: PersistWorkflowVersionInput & { id: string },
  ): Promise<WorkflowVersion> {
    return this.createVersion(input);
  }
  async updateVersionDslIfUnchanged(): Promise<boolean> {
    return true;
  }
  async setVersionPointers(): Promise<void> {}
  async publish(input: {
    id: string;
    projectId: string;
    versionId: string;
    actorId?: string;
  }): Promise<Workflow> {
    return this.updateWorkflow({
      id: input.id,
      projectId: input.projectId,
      data: { publishedId: input.versionId, publishedById: input.actorId ?? null },
    });
  }
  async unpublish(input: { id: string; projectId: string }): Promise<Workflow> {
    return this.updateWorkflow({
      id: input.id,
      projectId: input.projectId,
      data: { publishedId: null, publishedById: null },
    });
  }
  async findCopies(): Promise<Workflow[]> {
    return [];
  }
}

class FakeWorkflowExecution implements WorkflowExecution {
  readonly calls: WorkflowExecutionInput[] = [];

  async execute(input: WorkflowExecutionInput): Promise<WorkflowRunAnswer> {
    this.calls.push(input);
    return { status: "success" };
  }
}

class FakeWorkflowDslMigration implements WorkflowDslMigration {
  migrate(dsl: WorkflowVersion["dsl"]): WorkflowVersion["dsl"] {
    return { ...dsl, name: `${dsl.name} migrated` };
  }
}

class FakeWorkflowId implements WorkflowId {
  constructor(private readonly value = "id") {}

  next(): string {
    return this.value;
  }
}

class FakeStudioEventPreparer implements StudioEventPreparer {
  readonly enriched: StudioEventPreparationInput[] = [];
  readonly prepared: StudioEventPreparationInput[] = [];

  enrich(input: StudioEventPreparationInput) {
    this.enriched.push(input);
    return Promise.resolve(input.event);
  }

  prepare(input: StudioEventPreparationInput) {
    this.prepared.push(input);
    return Promise.resolve(input.event);
  }
}

const service = (
  repository = new FakeWorkflowRepository(),
  options: {
    execution?: WorkflowExecution;
    studioEvents?: StudioEventPreparer;
  } = {},
) =>
  ServerWorkflowService.create({
    repository,
    datasets: new TestDatasetService().api,
    studioEvents: options.studioEvents ?? new FakeStudioEventPreparer(),
    dslMigration: new FakeWorkflowDslMigration(),
    execution: options.execution ?? new FakeWorkflowExecution(),
    ids: new FakeWorkflowId(),
    ...options,
  });

describe("WorkflowService", () => {
  /** @scenario "Workflow prepares a Studio event through typed runtime ports" */
  it("delegates Studio preparation through its canonical collaborator", async () => {
    const studioEvents = new FakeStudioEventPreparer();
    const workflowService = service(undefined, { studioEvents });
    const event = studioClientEventSchema.parse({ type: "is_alive", payload: {} });

    await expect(
      workflowService.prepareStudioEvent({ event, projectId: "project_1" }),
    ).resolves.toBe(event);
    expect(studioEvents.prepared).toEqual([{ event, projectId: "project_1" }]);
    expect(studioEvents.enriched).toEqual([]);
  });

  /** @scenario "A workflow definition is versioned through one service" */
  it("creates, versions and publishes through the repository boundary", async () => {
    const workflowService = ServerWorkflowService.create({
      repository: new FakeWorkflowRepository(),
      datasets: new TestDatasetService().api,
      studioEvents: new FakeStudioEventPreparer(),
      dslMigration: new FakeWorkflowDslMigration(),
      execution: new FakeWorkflowExecution(),
      ids: new FakeWorkflowId(),
    });
    const result = await workflowService.create({
      projectId: "project_1",
      dsl: { version: "1", name: "Triage", nodes: [], edges: [] },
      commitMessage: "first",
      publish: true,
    });
    expect(result.version.workflowId).toBe(result.workflow.id);
    expect(result.workflow.publishedId).toBe(result.version.id);
    // The version carries the portable envelope the service stamps, not the
    // caller's raw DSL object.
    expect(result.version.dsl).toMatchObject({
      name: "Triage",
      workflow_id: result.workflow.id,
      state: {},
    });
  });

  describe("when a workflow is created with its first version autosaved", () => {
    /** @scenario "A workflow created as an autosave keeps one version across later autosaves" */
    it("stores version 1 as the autosave the next autosave updates in place", async () => {
      const repository = new FakeWorkflowRepository();
      const workflowService = service(repository);
      const dsl = { version: "7", name: "Draft 1 - Workflow", nodes: [], edges: [] };

      const created = await workflowService.create({
        projectId: "project_1",
        dsl,
        commitMessage: "Autosaved",
        autoSaved: true,
      });
      await workflowService.saveVersion({
        projectId: "project_1",
        workflowId: created.workflow.id,
        dsl: { ...dsl, nodes: [{ id: "end" }] },
        commitMessage: "Autosaved",
        autoSaved: true,
      });

      const versions = await repository.findVersions({
        workflowId: created.workflow.id,
        projectId: "project_1",
      });
      expect(created.version).toMatchObject({ version: "1", autoSaved: true });
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        id: created.version.id,
        dsl: { nodes: [{ id: "end" }] },
      });
    });

    /** @scenario "Repeated autosaves keep the autosaved version's number" */
    it("keeps the autosaved version's number across later autosaves", async () => {
      const repository = new FakeWorkflowRepository();
      const workflowService = service(repository);
      const dsl = { version: "7", name: "Draft 1 - Workflow", nodes: [], edges: [] };
      const created = await workflowService.create({
        projectId: "project_1",
        dsl,
        commitMessage: "Autosaved",
        autoSaved: true,
      });
      const autosave = () =>
        workflowService.saveVersion({
          projectId: "project_1",
          workflowId: created.workflow.id,
          dsl,
          commitMessage: "Autosaved",
          autoSaved: true,
          setAsLatestVersion: false,
        });

      await autosave();
      const second = await autosave();

      expect(second).toMatchObject({ id: created.version.id, version: "1", autoSaved: true });
    });

    it("stays committed under the graph's own version when autoSaved is not asked for", async () => {
      const workflowService = service(new FakeWorkflowRepository());

      const created = await workflowService.create({
        projectId: "project_1",
        dsl: { version: "7", name: "Triage", nodes: [], edges: [] },
        commitMessage: "first",
      });

      expect(created.version).toMatchObject({ version: "7", autoSaved: false });
    });

    /** @scenario "Committing a version number the workflow already holds is refused as a conflict" */
    it("refuses a commit whose graph number the workflow already holds", async () => {
      const repository = new FakeWorkflowRepository();
      const workflowService = service(repository);
      const dsl = { version: "2", name: "Triage", nodes: [], edges: [] };
      const created = await workflowService.create({
        projectId: "project_1",
        dsl,
        commitMessage: "first",
      });

      await expect(
        workflowService.saveVersion({
          projectId: "project_1",
          workflowId: created.workflow.id,
          dsl,
          commitMessage: "again",
          autoSaved: false,
        }),
      ).rejects.toMatchObject({
        code: "workflow_version_taken",
        httpStatus: 409,
        meta: { workflowId: created.workflow.id, version: "2" },
      });
      const versions = await repository.findVersions({
        workflowId: created.workflow.id,
        projectId: "project_1",
      });
      expect(versions.map((version) => version.version)).toEqual(["2"]);
    });
  });

  /** @scenario "Saving a graph leaves a saved HTTP agent's credentials with the agent" */
  it("stores a saved HTTP agent node with its credentials blank", async () => {
    const workflowService = service(new FakeWorkflowRepository());
    const httpAgentNode = {
      id: "http_agent",
      data: {
        agent: "agents/agent_1",
        parameters: [
          { identifier: "agent_type", type: "str", value: "http" },
          { identifier: "auth_type", type: "str", value: "bearer" },
          { identifier: "auth_token", type: "str", value: "token-secret" },
          { identifier: "headers", type: "dict", value: { "x-tenant-key": "tenant-secret" } },
        ],
      },
    };

    const created = await workflowService.create({
      projectId: "project_1",
      dsl: { version: "1", name: "Triage", nodes: [httpAgentNode], edges: [] },
      commitMessage: "first",
    });

    expect(JSON.stringify(created.version.dsl)).not.toContain("token-secret");
    expect(JSON.stringify(created.version.dsl)).not.toContain("tenant-secret");
    expect(created.version.dsl.nodes).toMatchObject([
      {
        data: {
          parameters: [
            { identifier: "agent_type", value: "http" },
            { identifier: "auth_type", value: "bearer" },
            { identifier: "auth_token", value: "" },
            { identifier: "headers", value: { "x-tenant-key": "" } },
          ],
        },
      },
    ]);
  });

  /** @scenario "Published version selection is tenant scoped" */
  it("does not resolve a published version for another project", async () => {
    const repository = new FakeWorkflowRepository();
    const workflowService = service(repository);
    const version = await repository.createVersion({
      id: "version_1",
      workflowId: "workflow_1",
      projectId: "project_1",
      parentId: null,
      version: "1",
      autoSaved: false,
      commitMessage: "first",
      dsl: { name: "Triage", version: "1", nodes: [], edges: [] },
    });
    await repository.publish({
      id: "workflow_1",
      projectId: "project_1",
      versionId: version.id,
    });

    await expect(
      workflowService.getPublishedVersion({
        workflowId: "workflow_1",
        projectId: "project_2",
      }),
    ).rejects.toMatchObject({ code: "workflow_not_found" });
  });

  /** @scenario "Running a named version of an unpublished workflow is refused as not published" */
  it("refuses a named version of a workflow that was never published", async () => {
    const repository = new FakeWorkflowRepository();
    await repository.createVersion({
      id: "version_1",
      workflowId: "workflow_1",
      projectId: "project_1",
      parentId: null,
      version: "1",
      autoSaved: false,
      commitMessage: "first",
      dsl: { name: "Triage", version: "1", nodes: [], edges: [] },
    });

    await expect(
      service(repository).getPublishedVersion({
        workflowId: "workflow_1",
        projectId: "project_1",
        versionId: "version_1",
      }),
    ).rejects.toBeInstanceOf(WorkflowNotPublishedError);
  });

  it("throws a concrete error when a workflow is not published", async () => {
    await expect(
      service().getPublishedVersion({ workflowId: "workflow_1", projectId: "project_1" }),
    ).rejects.toBeInstanceOf(WorkflowNotPublishedError);
  });

  it("unpublishes through the workflow repository boundary", async () => {
    const repository = new FakeWorkflowRepository();
    const workflowService = service(repository);
    await repository.publish({
      id: "workflow_1",
      projectId: "project_1",
      versionId: "version_1",
    });
    await workflowService.unpublish({ id: "workflow_1", projectId: "project_1" });
    await expect(
      workflowService.getById({ id: "workflow_1", projectId: "project_1" }),
    ).resolves.toMatchObject({ publishedId: null, publishedById: null });
  });

  it("exposes evaluator fields without exposing persistence", async () => {
    const repo = new FakeWorkflowRepository();
    const fields = await service(repo).getFields({
      workflowId: "workflow_1",
      projectId: "project_1",
    });
    expect(fields).toMatchObject({ workflowId: "workflow_1", workflowName: "Triage" });
    expect(fields.outputFields.map((field) => field.identifier)).toEqual([
      "passed",
      "score",
      "label",
    ]);
  });

  it("reads evaluator fields at a named version and names the published one", async () => {
    const repository = new FakeWorkflowRepository();
    const entryReading = (identifiers: string[]) => ({
      name: "Triage",
      version: "1",
      nodes: [
        {
          id: "entry",
          type: "entry",
          position: { x: 0, y: 0 },
          data: {
            name: "Entry",
            outputs: identifiers.map((identifier) => ({ identifier, type: "str" })),
          },
        },
      ],
      edges: [],
    });
    for (const [number, identifiers] of [
      ["1", ["question"]],
      ["2", ["question", "context"]],
    ] as const) {
      await repository.createVersion({
        id: `version_${number}`,
        workflowId: "workflow_1",
        projectId: "project_1",
        parentId: null,
        version: number,
        autoSaved: false,
        commitMessage: number,
        dsl: entryReading([...identifiers]),
      });
    }
    await repository.publish({ id: "workflow_1", projectId: "project_1", versionId: "version_2" });

    const fields = await service(repository).getFields({
      workflowId: "workflow_1",
      projectId: "project_1",
      versionId: "version_1",
    });

    expect(fields.fields.map((field) => field.identifier)).toEqual(["question"]);
    expect(fields.version).toEqual({ id: "version_1", version: "1" });
    expect(fields.published).toEqual({ id: "version_2", version: "2" });
  });

  /** @scenario "Version history preserves the Studio response" */
  it("returns version history with the same sparse tags and previous DSL as the transport", async () => {
    const repository = new FakeWorkflowRepository();
    const previous = await repository.createVersion({
      id: "version_1",
      workflowId: "workflow_1",
      projectId: "project_1",
      parentId: null,
      version: "1",
      autoSaved: false,
      commitMessage: "first",
      dsl: { name: "First", version: "1", nodes: [], edges: [] },
    });
    const current = await repository.createVersion({
      id: "version_2",
      workflowId: "workflow_1",
      projectId: "project_1",
      parentId: previous.id,
      version: "2",
      autoSaved: false,
      commitMessage: "second",
      dsl: { name: "Second", version: "2", nodes: [], edges: [] },
    });
    await repository.updateWorkflow({
      id: "workflow_1",
      projectId: "project_1",
      data: {
        currentVersionId: current.id,
        latestVersionId: current.id,
        publishedId: previous.id,
      },
    });

    await expect(
      service(repository).getVersionHistory({
        workflowId: "workflow_1",
        projectId: "project_1",
        mode: "previousDsl",
      }),
    ).resolves.toEqual([
      {
        id: current.id,
        version: current.version,
        autoSaved: false,
        commitMessage: current.commitMessage,
        updatedAt: expect.any(Date),
        author: null,
        isCurrentVersion: true,
        isLatestVersion: true,
        parent: {
          id: previous.id,
          version: previous.version,
          commitMessage: previous.commitMessage,
        },
      },
      {
        id: previous.id,
        version: previous.version,
        autoSaved: false,
        commitMessage: previous.commitMessage,
        updatedAt: expect.any(Date),
        author: null,
        dsl: previous.dsl,
        isPreviousVersion: true,
        isPublishedVersion: true,
      },
    ]);
  });

  /** @scenario "Restoring a version the project does not hold answers not found" */
  it("answers a restore of an unknown version as not found", async () => {
    await expect(
      service(new FakeWorkflowRepository()).restoreVersion({
        versionId: "missing",
        projectId: "project_1",
      }),
    ).rejects.toMatchObject({ code: "workflow_version_not_found", httpStatus: 404 });
  });

  /** @scenario "Restoring an old version migrates its graph" */
  it("restores the migrated graph and updates the workflow display metadata", async () => {
    const repository = new FakeWorkflowRepository();
    const version = await repository.createVersion({
      id: "version_1",
      workflowId: "workflow_1",
      projectId: "project_1",
      parentId: null,
      version: "1",
      autoSaved: false,
      commitMessage: "first",
      dsl: { name: "Old shape", version: "1", nodes: [], edges: [] },
    });

    await expect(
      service(repository).restoreVersion({
        versionId: version.id,
        projectId: "project_1",
      }),
    ).resolves.toMatchObject({
      id: version.id,
      dsl: { name: "Old shape migrated" },
    });
    await expect(
      repository.findById({ id: "workflow_1", projectId: "project_1" }),
    ).resolves.toMatchObject({
      currentVersionId: version.id,
      name: "Old shape migrated",
    });
  });

  /** @scenario "Published version selection is tenant scoped" */
  it("validates and dispatches a resolved published version through the execution port", async () => {
    const repository = new FakeWorkflowRepository();
    const execution = new FakeWorkflowExecution();
    const workflowService = service(repository, { execution });
    const version = await repository.createVersion({
      id: "version_1",
      workflowId: "workflow_1",
      projectId: "project_1",
      parentId: null,
      version: "1",
      autoSaved: false,
      commitMessage: "first",
      dsl: { name: "Triage", version: "1", nodes: [], edges: [] },
    });
    await repository.publish({
      id: "workflow_1",
      projectId: "project_1",
      versionId: version.id,
    });

    await expect(
      workflowService.run({
        workflowId: "workflow_1",
        projectId: "project_1",
        inputs: { ticket: "42" },
      } satisfies RunWorkflowCommand),
    ).resolves.toEqual({ status: "success" });

    expect(execution.calls).toHaveLength(1);
    expect(execution.calls[0]).toMatchObject({
      workflowId: "workflow_1",
      version: { id: "version_1" },
      inputs: { ticket: "42" },
    });
  });

  describe("when the project's evaluator workflows are listed", () => {
    async function evaluatorProject() {
      const repository = MemoryWorkflowRepositories.create().workflows;
      const draft = { projectId: "project_1", icon: null, description: null };
      await repository.createWorkflow({ ...draft, id: "judge", name: "Judge", isEvaluator: true });
      await repository.createWorkflow({ ...draft, id: "draft", name: "Draft", isEvaluator: true });
      await repository.createWorkflow({ ...draft, id: "triage", name: "Triage" });
      for (const id of ["judge_v1", "judge_v2"]) {
        await repository.createVersion({
          id,
          workflowId: "judge",
          projectId: "project_1",
          parentId: null,
          version: id,
          autoSaved: false,
          commitMessage: id,
          dsl: { name: "Judge", version: id, nodes: [], edges: [] },
        });
      }
      await repository.publish({ id: "judge", projectId: "project_1", versionId: "judge_v1" });

      return ServerWorkflowService.create({
        repository,
        datasets: new TestDatasetService().api,
        studioEvents: new FakeStudioEventPreparer(),
        dslMigration: new FakeWorkflowDslMigration(),
        execution: new FakeWorkflowExecution(),
        ids: new FakeWorkflowId(),
      });
    }

    /** @scenario "Evaluator workflows are listed with only their published version" */
    it("answers each evaluator workflow with only the version it published", async () => {
      const workflowService = await evaluatorProject();

      const found = await workflowService.findEvaluatorWorkflows({ projectId: "project_1" });

      expect(
        found
          .map(({ id, versions }) => ({ id, versions: versions.map((version) => version.id) }))
          .toSorted((left, right) => left.id.localeCompare(right.id)),
      ).toEqual([
        { id: "draft", versions: [] },
        { id: "judge", versions: ["judge_v1"] },
      ]);
    });

    /** @scenario "Evaluator workflows are listed with only their published version" */
    it("answers none for another project", async () => {
      const workflowService = await evaluatorProject();

      await expect(
        workflowService.findEvaluatorWorkflows({ projectId: "project_2" }),
      ).resolves.toEqual([]);
    });
  });
});
