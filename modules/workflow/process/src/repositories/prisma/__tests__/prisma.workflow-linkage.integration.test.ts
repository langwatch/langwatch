import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WorkflowRowPrismaRepository } from "../prisma.workflow-row.repository.ts";
import { PrismaWorkflowRepository } from "../prisma.workflow.repository.ts";

class TestQueryGuard extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor) {
    return next(context.args);
  }
}

const databaseUrl = process.env.DATABASE_URL;
const suffix = nanoid(8);
const projectId = `project_workflow_fields_${suffix}`;
const organizationId = `org_workflow_fields_${suffix}`;
const teamId = `team_workflow_fields_${suffix}`;
const authorId = `user_workflow_fields_${suffix}`;
const workflowIds: string[] = [];
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new TestQueryGuard(),
      logger: createLogger("workflow-linkage-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database() {
  if (!connection) throw new Error("DATABASE_URL is required for workflow integration tests");
  return connection.client;
}

function repository() {
  return PrismaWorkflowRepository.create({ database: database() });
}

async function commitVersion(
  workflowId: string,
  results: { identifier: string; type: string }[],
  model?: string,
) {
  const version = await database().workflowVersion.create({
    data: {
      id: `version_${nanoid()}`,
      workflowId,
      projectId,
      authorId,
      version: nanoid(),
      commitMessage: "test",
      dsl: {
        spec_version: "1.4",
        name: "Graph",
        icon: "x",
        description: "Graph",
        version: "1.0",
        state: {},
        nodes: [
          {
            id: "entry",
            type: "entry",
            position: { x: 0, y: 0 },
            data: { name: "Entry", outputs: [{ identifier: "question", type: "str" }] },
          },
          {
            id: "end",
            type: "end",
            position: { x: 1, y: 0 },
            data: { name: "End", inputs: results },
          },
          ...(model
            ? [
                {
                  id: "llm",
                  type: "signature",
                  position: { x: 2, y: 0 },
                  data: { parameters: [{ identifier: "llm", type: "llm", value: { model } }] },
                },
              ]
            : []),
        ],
        edges: [
          {
            id: "edge",
            source: "entry",
            sourceHandle: "outputs.question",
            target: "end",
            targetHandle: "inputs.question",
          },
        ],
      },
    },
  });
  await database().workflow.update({
    where: { id: workflowId, projectId },
    data: { currentVersionId: version.id, latestVersionId: version.id },
  });
  return version;
}

async function createWorkflow(results: { identifier: string; type: string }[]) {
  const id = `workflow_${nanoid()}`;
  await database().workflow.create({
    data: { id, projectId, name: "Graph", icon: "x", description: "Graph" },
  });
  workflowIds.push(id);
  await commitVersion(id, results);
  return id;
}

describe.skipIf(!databaseUrl)("persisted workflow linkage", () => {
  beforeAll(async () => {
    await database().organization.create({
      data: { id: organizationId, name: organizationId, slug: organizationId },
    });
    await database().team.create({
      data: { id: teamId, name: teamId, slug: teamId, organizationId },
    });
    await database().project.create({
      data: {
        id: projectId,
        name: projectId,
        slug: projectId,
        teamId,
        language: "typescript",
        framework: "other",
        apiKey: `key_${suffix}`,
      },
    });
    await database().user.create({ data: { id: authorId, email: `${authorId}@example.com` } });
  });

  afterAll(async () => {
    try {
      const remaining = await database().workflow.findMany({
        where: { id: { in: workflowIds }, projectId },
      });
      for (const workflow of remaining) {
        await repository().deleteUncommitted({ projectId, workflowId: workflow.id });
      }
      await database().project.delete({ where: { id: projectId } });
      await database().user.delete({ where: { id: authorId } });
      await database().team.delete({ where: { id: teamId } });
      await database().organization.delete({ where: { id: organizationId } });
    } finally {
      await connection?.closeOnce();
    }
  });

  it("excludes archived, missing and wrong-project workflows", async () => {
    const id = await createWorkflow([]);
    await repository().archiveLinked({ projectId, workflowId: id });
    expect(
      await repository().findSummaries({ projectId: "another-project", workflowIds: [id] }),
    ).toEqual([]);
    await database().workflow.update({ where: { id, projectId }, data: { archivedAt: null } });
    expect(
      await repository().findSummaries({ projectId: "another-project", workflowIds: [id] }),
    ).toEqual([]);
  });

  it("deletes a copied workflow with version pointers and parent references", async () => {
    const id = await createWorkflow([]);
    const previous = await database().workflowVersion.findFirstOrThrow({
      where: { workflowId: id, projectId },
    });
    const next = await commitVersion(id, []);
    await database().workflowVersion.update({
      where: { id: next.id },
      data: { parentId: previous.id },
    });

    await repository().deleteUncommitted({ projectId, workflowId: id });

    expect(await database().workflowVersion.count({ where: { workflowId: id, projectId } })).toBe(
      0,
    );
    expect(await database().workflow.count({ where: { id, projectId } })).toBe(0);
  });

  /** @scenario "Saved models are counted across every project from what still runs" */
  it("counts a model named by the latest, the published or a pinned version, not an old one", async () => {
    const model = `openai/${nanoid()}`;
    const latest = await createWorkflow([]);
    await commitVersion(latest, [], model);
    const published = await createWorkflow([]);
    const live = await commitVersion(published, [], model);
    await commitVersion(published, []);
    await database().workflow.update({
      where: { id: published, projectId },
      data: { publishedId: live.id },
    });
    const replaced = await createWorkflow([]);
    await commitVersion(replaced, [], model);
    await commitVersion(replaced, []);
    const pinnedTo = await createWorkflow([]);
    const pin = await commitVersion(pinnedTo, [], model);
    await commitVersion(pinnedTo, []);
    const archived = await createWorkflow([]);
    const archivedPin = await commitVersion(archived, [], model);
    await repository().archiveLinked({ projectId, workflowId: archived });

    const older = await createWorkflow([]);
    const oldest = await commitVersion(older, []);
    await database().workflowVersion.update({
      where: { id: oldest.id, projectId },
      data: {
        dsl: {
          spec_version: "1.1",
          nodes: [{ id: "llm", type: "signature", data: { llm: { model } } }],
          edges: [],
        },
      },
    });

    const rows = WorkflowRowPrismaRepository.create({ database: database() });

    await expect(rows.countByModel({ models: [model], pinnedVersionIds: [] })).resolves.toEqual([
      { model, projectId, workflows: 3 },
    ]);
    // The published version is pinned as well, and its workflow still counts once.
    const pinnedVersionIds = [pin.id, archivedPin.id, live.id, "version_deleted"];
    await expect(rows.countByModel({ models: [model], pinnedVersionIds })).resolves.toEqual([
      { model, projectId, workflows: 4 },
    ]);
  });

  /** @scenario "A workflow's models are read from the version that runs" */
  it("reads a project's running models from the published version, else from the latest", async () => {
    const model = `openai/${nanoid()}`;
    const published = await createWorkflow([]);
    const live = await commitVersion(published, [], model);
    await commitVersion(published, []);
    await database().workflow.update({
      where: { id: published, projectId },
      data: { publishedId: live.id },
    });
    const draft = await createWorkflow([]);
    await commitVersion(draft, [], model);
    const replaced = await createWorkflow([]);
    const old = await commitVersion(replaced, []);
    await commitVersion(replaced, [], model);
    await database().workflow.update({
      where: { id: replaced, projectId },
      data: { publishedId: old.id },
    });
    const archived = await createWorkflow([]);
    await commitVersion(archived, [], model);
    await repository().archiveLinked({ projectId, workflowId: archived });
    const rows = WorkflowRowPrismaRepository.create({ database: database() });

    const found = await rows.findRunningModels({ projectId, models: [model, "openai/other"] });

    expect(found).toHaveLength(2);
    expect(new Map(found.map(({ workflowId, models }) => [workflowId, models]))).toEqual(
      new Map([
        [published, [model]],
        [draft, [model]],
      ]),
    );
    await expect(
      rows.findRunningModels({ projectId: "project_other", models: [model] }),
    ).resolves.toEqual([]);
  });

  /** @scenario "What runs by itself on a model is read across every project" */
  it("counts only the published and the pinned versions when asked for what is published", async () => {
    const model = `openai/${nanoid()}`;
    const edited = await createWorkflow([]);
    const pin = await commitVersion(edited, [], model);
    const published = await createWorkflow([]);
    const live = await commitVersion(published, [], model);
    const moved = await createWorkflow([]);
    const movedPin = await commitVersion(moved, [], model);
    const movedLive = await commitVersion(moved, []);
    for (const [id, publishedId] of [
      [published, live.id],
      [moved, movedLive.id],
    ] as const) {
      await database().workflow.update({ where: { id, projectId }, data: { publishedId } });
    }
    const rows = WorkflowRowPrismaRepository.create({ database: database() });
    const count = (pinnedVersionIds: string[]) =>
      rows.countByModel({ models: [model], pinnedVersionIds, publishedOnly: true });

    await expect(count([])).resolves.toEqual([{ model, projectId, workflows: 1 }]);
    await expect(count([movedPin.id])).resolves.toEqual([{ model, projectId, workflows: 2 }]);
    // The pin of a workflow that is not published does not run.
    await expect(count([pin.id])).resolves.toEqual([{ model, projectId, workflows: 1 }]);
    const pinnedVersionIds = [live.id];
    await expect(
      rows.findOnModels({ models: [model], pinnedVersionIds, publishedOnly: true }),
    ).resolves.toMatchObject([{ workflowId: published, isPinned: true }]);
  });
});
