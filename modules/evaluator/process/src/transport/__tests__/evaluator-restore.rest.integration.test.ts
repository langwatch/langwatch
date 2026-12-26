/**
 * @vitest-environment node
 * Restoring a version through the REST door, with the real evaluator module behind it.
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  projectRequestContext,
  recordProjectCredential,
} from "@langwatch/api/rest";
import type { RestResolvedProjectCredential } from "@langwatch/authorization";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { evaluatorOverMemory } from "../../__tests__/support/evaluator-over-memory.test-fakes.ts";
import {
  ada,
  projectId,
  workflowStore,
} from "../../app/__tests__/evaluator-workflow-version.fixture.ts";
import { createEvaluatorRest } from "../evaluator.rest.ts";

const PROJECT_KEY: RestResolvedProjectCredential = {
  type: "apiKey",
  apiKeyId: "project-key-1",
  userId: null,
  organizationId: "organization-1",
  ingestSourceType: null,
  ingestionTemplateId: null,
  project: {
    id: projectId,
    name: "Project one",
    slug: "project-one",
    teamId: "team-1",
    organizationId: "organization-1",
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  },
};

const judge = (settings: Record<string, unknown>) => ({
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "langwatch/instant-preview", ...settings },
});

function restDoor(app: EvaluatorApi) {
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: {
      authenticate: ({ request }) => {
        recordProjectCredential(request, PROJECT_KEY);
        return { actor: null, scope: { tier: "project", id: projectId } as const };
      },
    },
  });
  const hono = runtime.mount(createEvaluatorRest().router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: "project-one",
        viewerUserId: null,
        actorId: "project-key-1",
      })),
    ],
  });
  return async (path: string, body: unknown = {}) => {
    const response = await hono.fetch(
      new Request(`http://api.test/api/v1/evaluators${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const answer = (await response.json()) as { evaluator?: { config?: unknown } };
    return { status: response.status, body: answer };
  };
}

function setup() {
  const store = workflowStore();
  const app = evaluatorOverMemory({
    workflows: store.api,
    enabledFlags: ["release_online_evaluations_editor"],
  });
  return { app, store, post: restDoor(app) };
}

describe("POST /api/v1/evaluators/:evaluatorId/versions/:version/restore", () => {
  /** @scenario "Restoring a version replaces the whole evaluator" */
  it("replaces the name, settings, failing answers and questions of the evaluator", async () => {
    const { app, post } = setup();
    const { id } = await app.create({
      id: "evaluator_1",
      projectId,
      name: "Polite",
      type: "evaluator",
      config: judge({ prompt: "Is it polite?" }),
      failOn: ["false"],
      decisionAsks: { questions: [{ id: "short", kind: "boolean", instructions: "Is it short?" }] },
      caller: ada,
    });
    await app.update({
      id,
      projectId,
      data: { name: "Kind", config: judge({ prompt: "Is it kind?", max_tokens: 5 }) },
      failOn: null,
      decisionAsks: null,
      caller: ada,
    });

    const { status, body } = await post(`/${id}/versions/1/restore`);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      saved: true,
      restoredVersion: 1,
      evaluator: {
        id,
        name: "Polite",
        version: 3,
        failOn: ["false"],
        decisionAsks: { questions: [{ id: "short" }] },
      },
    });
    expect(body.evaluator?.config).toEqual(judge({ prompt: "Is it polite?" }));
    const { versions } = await app.listVersions({ projectId, evaluatorId: id });
    expect(versions[0]).toMatchObject({ version: 3, commitMessage: "Restored version 1" });
    expect(versions[0]?.engine).toEqual(versions[2]?.engine);
  });

  /** @scenario "Restoring a workflow evaluator brings back its workflow and pinned version" */
  it("brings back the workflow and the workflow version the evaluator was pinned to", async () => {
    const { app, store, post } = setup();
    for (const workflowId of ["workflow_1", "workflow_2"]) {
      store.add(workflowId);
      store.commit({ workflowId, inputs: ["question"], publish: true });
    }
    const { id } = await app.create({
      id: "evaluator_1",
      projectId,
      name: "Judge",
      type: "workflow",
      config: {},
      workflowId: "workflow_1",
      caller: ada,
    });
    await app.useWorkflowVersion({ id, projectId, caller: ada });
    store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });
    await app.update({ id, projectId, data: { workflowId: "workflow_2" }, caller: ada });

    const { status, body } = await post(`/${id}/versions/2/restore`, { commitMessage: "Back" });

    expect(status).toBe(200);
    expect(body).toMatchObject({ saved: true, restoredVersion: 2, evaluator: { version: 4 } });
    const { versions } = await app.listVersions({ projectId, evaluatorId: id });
    expect(versions[0]).toMatchObject({
      version: 4,
      workflowId: "workflow_1",
      workflowVersionId: "workflow_1_v1",
      commitMessage: "Back",
    });
    await expect(
      app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
    ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
  });

  /** @scenario "Restoring the version an evaluator already is saves nothing" */
  it("saves nothing when the evaluator already is that version", async () => {
    const { app, post } = setup();
    const { id } = await app.create({
      id: "evaluator_1",
      projectId,
      name: "Polite",
      type: "evaluator",
      config: judge({ prompt: "Is it polite?" }),
      caller: ada,
    });

    const { status, body } = await post(`/${id}/versions/1/restore`);

    expect(status).toBe(200);
    expect(body).toMatchObject({ saved: false, restoredVersion: 1, evaluator: { version: 1 } });
    expect((await app.listVersions({ projectId, evaluatorId: id })).versions).toHaveLength(1);
  });

  /** @scenario "A restore of a version the evaluator does not have is refused" */
  it("refuses a version the evaluator does not have", async () => {
    const { app, post } = setup();
    const { id } = await app.create({
      id: "evaluator_1",
      projectId,
      name: "Polite",
      type: "evaluator",
      config: judge({ prompt: "Is it polite?" }),
      caller: ada,
    });

    const { status, body } = await post(`/${id}/versions/9/restore`);

    expect(status).toBe(404);
    expect(JSON.stringify(body)).toContain("evaluator_version_not_found");
  });
});
