/**
 * @vitest-environment node
 * @see specs/api-reference/run-plans-rest-api.feature
 * @see specs/suites/test-suites.feature
 */
import type { EvaluatorWithFields } from "@langwatch/evaluator-contract";
import type { EvaluatorAttachment } from "@langwatch/scenario-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { errorCodeOf, mountSuiteFamilies } from "./suite-rest.harness.ts";

const BASE = "/api/v1/run-plans";

/** What a run answers with, as far as these suites read it. */
type RunResponse = { batchRunId: string; items: { scenarioRunId: string }[] };

describe("given the project holds one active plan and one archived plan", () => {
  describe("when the run plans are listed", () => {
    /** @scenario "Listing run plans leaves out archived plans" */
    it("returns only the active plan", async () => {
      const { api, world } = mountSuiteFamilies();
      const active = world.addPlan({ name: "Nightly" });
      world.addPlan({ name: "Old", archivedAt: new Date("2026-01-02T00:00:00.000Z") });

      const response = await api.get(BASE);

      expect(response.status).toBe(200);
      const body = (await response.json()) as { id: string; platformUrl: string }[];
      expect(body.map((plan) => plan.id)).toEqual([active.id]);
      expect(body[0]?.platformUrl).toContain(active.slug);
    });

    /** @scenario "Listing run plans includes archived plans when asked" */
    it("returns both when includeArchived is set", async () => {
      const { api, world } = mountSuiteFamilies();
      world.addPlan({ name: "Nightly" });
      world.addPlan({ name: "Old", archivedAt: new Date("2026-01-02T00:00:00.000Z") });

      const response = await api.get(`${BASE}?includeArchived=true`);

      expect(response.status).toBe(200);
      expect((await response.json()) as unknown[]).toHaveLength(2);
    });
  });
});

describe("given the project holds one run plan and one test suite", () => {
  /** @scenario "Listing run plans leaves out test suites" */
  it("returns only the run plan", async () => {
    const { api, world } = mountSuiteFamilies();
    const plan = world.addPlan({ name: "Nightly" });
    world.addTestSuite({ name: "Refunds" });

    const response = await api.get(BASE);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { id: string }[];
    expect(body.map((one) => one.id)).toEqual([plan.id]);
  });
});

describe("given an id the project does not hold", () => {
  /** @scenario "Reading a run plan that does not exist answers suite_not_found" */
  it("answers 404 naming the code", async () => {
    const { api } = mountSuiteFamilies();

    const response = await api.get(`${BASE}/suite_nonexistent`);

    expect(response.status).toBe(404);
    await expect(errorCodeOf(response)).resolves.toBe("suite_not_found");
  });
});

describe("given the id names a test suite", () => {
  /** @scenario "Reading a test suite through the run plan route answers suite_not_found" */
  it("answers 404 naming the code", async () => {
    const { api, world } = mountSuiteFamilies();
    const testSuite = world.addTestSuite({ name: "Refunds" });

    const response = await api.get(`${BASE}/${testSuite.id}`);

    expect(response.status).toBe(404);
    await expect(errorCodeOf(response)).resolves.toBe("suite_not_found");
  });
});

describe("given a run plan with one evaluator attached to it", () => {
  const attachment = {
    id: "attachment-1",
    evaluatorId: "evaluator-1",
    required: true,
    mappings: { output: { type: "value" as const, value: "refund issued" } },
  };

  /** @scenario "Reading a run plan answers the plan's own evaluators" */
  it("answers the evaluator on the read and on the list", async () => {
    const { api, world } = mountSuiteFamilies();
    const plan = world.addPlan({ name: "Nightly" });
    world.attachPlanEvaluators(plan.id, [attachment]);

    const read = await api.get(`${BASE}/${plan.id}`);
    const listed = await api.get(BASE);

    expect(read.status).toBe(200);
    await expect(read.json()).resolves.toMatchObject({ evaluators: [attachment] });
    await expect(listed.json()).resolves.toMatchObject([{ id: plan.id, evaluators: [attachment] }]);
  });
});

describe("given the project reads the Agent Testing interface", () => {
  /** @scenario "A run plan links into Agent Testing when the project reads it" */
  it("links the plan into the Agent Testing results", async () => {
    const { api, world } = mountSuiteFamilies({ agentTesting: true });
    const plan = world.addPlan({ name: "Nightly" });

    const response = await api.get(`${BASE}/${plan.id}`);

    await expect(response.json()).resolves.toMatchObject({
      platformUrl: `https://app.langwatch.test/acme/agent-testing/results/${plan.slug}`,
    });
  });
});

describe("given the project does not read the Agent Testing interface", () => {
  /** @scenario "A run plan links into the Simulations pages otherwise" */
  it("links every listed plan into the Simulations pages", async () => {
    const { api, world } = mountSuiteFamilies({ agentTesting: false });
    const plan = world.addPlan({ name: "Nightly" });

    const response = await api.get(BASE);

    await expect(response.json()).resolves.toMatchObject([
      { platformUrl: `https://app.langwatch.test/acme/simulations/run-plans/${plan.slug}` },
    ]);
  });
});

describe("given a configuration over one scenario and one agent", () => {
  describe("when it is run under a name nothing answers to", () => {
    /** @scenario "Running a configuration creates the run plan its name resolves" */
    it("creates the plan and schedules the runs", async () => {
      const { api, world, commands } = mountSuiteFamilies();
      const scenario = world.addScenario({ name: "Refund Flow" });
      const agent = world.addAgent();

      const response = await api.post(`${BASE}/run`, {
        name: "Nightly",
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenario.id],
          targets: [{ type: "http", referenceId: agent.id }],
        },
        idempotencyKey: "run-plan-key-1",
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        batchRunId: string;
        runPlanId: string;
        platformUrl: string;
      };
      expect(body).toMatchObject({
        scheduled: true,
        jobCount: 1,
        planName: "Nightly",
        created: true,
      });
      expect(commands.queued).toHaveLength(1);
      expect(commands.started[0]).toMatchObject({
        batchRunId: body.batchRunId,
        idempotencyKey: "run-plan-key-1",
      });
      const stored = world.plans.get(body.runPlanId);
      expect(stored?.name).toBe("Nightly");
      expect(stored?.kind).toBe("run_plan");
      expect(body.platformUrl).toContain(stored?.slug);
    });
  });

  describe("when the same name is run twice", () => {
    /** @scenario "Running the same name twice joins the run plan already there" */
    it("joins the plan the first run resolved", async () => {
      const { api, world } = mountSuiteFamilies();
      const scenario = world.addScenario({ name: "Refund Flow" });
      const agent = world.addAgent();
      const config = {
        scope: { mode: "scenarios" },
        scenarioIds: [scenario.id],
        targets: [{ type: "http", referenceId: agent.id }],
      };

      const first = await api.post(`${BASE}/run`, {
        name: "Nightly",
        config,
        idempotencyKey: "run-plan-key-2a",
      });
      const second = await api.post(`${BASE}/run`, {
        name: "Nightly",
        config,
        idempotencyKey: "run-plan-key-2b",
      });

      expect(second.status).toBe(200);
      const firstBody = (await first.json()) as { runPlanId: string };
      const secondBody = (await second.json()) as { runPlanId: string; created: boolean };
      expect(secondBody.created).toBe(false);
      expect(secondBody.runPlanId).toBe(firstBody.runPlanId);
    });
  });

  describe("when the same request is sent twice under one idempotency key", () => {
    /** @scenario "Retrying a run with the same idempotency key joins the run already started" */
    it("answers the run it already started, and starts nothing more", async () => {
      const { api, world, commands } = mountSuiteFamilies();
      const scenario = world.addScenario({ name: "Refund Flow" });
      const agent = world.addAgent();
      const body = {
        name: "Nightly",
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenario.id],
          targets: [{ type: "http", referenceId: agent.id }],
        },
        idempotencyKey: "run-plan-retry-key",
      };

      const first = (await (await api.post(`${BASE}/run`, body)).json()) as RunResponse;
      const retry = (await (await api.post(`${BASE}/run`, body)).json()) as RunResponse;

      expect(retry.batchRunId).toBe(first.batchRunId);
      expect(retry.items.map((item) => item.scenarioRunId)).toEqual(
        first.items.map((item) => item.scenarioRunId),
      );
      // One run on record and one simulation queued, because the second
      // request's commands carry identities the queue has already seen.
      expect(commands.started).toHaveLength(1);
      expect(commands.queued).toHaveLength(1);
    });
  });

  describe("when the same request is sent twice under no idempotency key", () => {
    /** @scenario "Running the same configuration without an idempotency key starts its own run" */
    it("answers a second run", async () => {
      const { api, world, commands } = mountSuiteFamilies();
      const scenario = world.addScenario({ name: "Refund Flow" });
      const agent = world.addAgent();
      const body = {
        name: "Nightly",
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenario.id],
          targets: [{ type: "http", referenceId: agent.id }],
        },
      };

      const first = (await (await api.post(`${BASE}/run`, body)).json()) as RunResponse;
      const second = (await (await api.post(`${BASE}/run`, body)).json()) as RunResponse;

      expect(second.batchRunId).not.toBe(first.batchRunId);
      expect(commands.started).toHaveLength(2);
      expect(commands.queued).toHaveLength(2);
    });
  });

  describe("when the key behind the run belongs to no person", () => {
    /** @scenario "A run started with a key that names no person records no actor" */
    it("records no actor on the queued run", async () => {
      const { api, world, commands } = mountSuiteFamilies({ caller: { userId: null } });
      const scenario = world.addScenario({ name: "Refund Flow" });
      const agent = world.addAgent();

      const response = await api.post(`${BASE}/run`, {
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenario.id],
          targets: [{ type: "http", referenceId: agent.id }],
        },
        idempotencyKey: "run-plan-actor-1",
      });

      expect(response.status).toBe(200);
      expect(commands.queued[0]?.actor).toBeUndefined();
    });
  });

  describe("when the key behind the run belongs to a person", () => {
    let mounted: ReturnType<typeof mountSuiteFamilies>;
    let scenarioId: string;
    let agentId: string;

    beforeEach(() => {
      mounted = mountSuiteFamilies({ caller: { userId: "user-runner" } });
      scenarioId = mounted.world.addScenario({ name: "Refund Flow" }).id;
      agentId = mounted.world.addAgent().id;
    });

    /** @scenario "A run started with a key that names a person records the api actor" */
    it("records the api actor on the queued run", async () => {
      const response = await mounted.api.post(`${BASE}/run`, {
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenarioId],
          targets: [{ type: "http", referenceId: agentId }],
        },
        idempotencyKey: "run-plan-actor-2",
      });

      expect(response.status).toBe(200);
      expect(mounted.commands.queued[0]?.actor).toEqual({ id: "user-runner", label: "api" });
    });

    /** @scenario "A run started from the command line records the cli actor" */
    it("records the cli actor when the surface header says so", async () => {
      const response = await mounted.api.post(
        `${BASE}/run`,
        {
          config: {
            scope: { mode: "scenarios" },
            scenarioIds: [scenarioId],
            targets: [{ type: "http", referenceId: agentId }],
          },
          idempotencyKey: "run-plan-actor-3",
        },
        { "X-LangWatch-Surface": "cli" },
      );

      expect(response.status).toBe(200);
      expect(mounted.commands.queued[0]?.actor).toEqual({ id: "user-runner", label: "cli" });
    });

    /** @scenario "A scenario run started with a personal access token holds no more than that token" */
    it("names the key the person called with, so the run's key holds no more than it", async () => {
      const withKey = mountSuiteFamilies({ caller: { userId: "user-runner", apiKeyId: "pat-1" } });
      const scenario = withKey.world.addScenario({ name: "Refund Flow" }).id;
      const agent = withKey.world.addAgent().id;

      const response = await withKey.api.post(`${BASE}/run`, {
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenario],
          targets: [{ type: "http", referenceId: agent }],
        },
        idempotencyKey: "run-plan-actor-4",
      });

      expect(response.status).toBe(200);
      expect(withKey.commands.queued[0]?.actor).toEqual({
        id: "user-runner",
        label: "api",
        apiKeyId: "pat-1",
      });
    });

    /** @scenario "A scenario run started with a CLI access token is bounded by the person alone" */
    it("names no key for a person's access token, so the person alone bounds the run's key", async () => {
      const withToken = mountSuiteFamilies({
        caller: { userId: "user-runner" },
      });
      const scenario = withToken.world.addScenario({ name: "Refund Flow" }).id;
      const agent = withToken.world.addAgent().id;

      const response = await withToken.api.post(`${BASE}/run`, {
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenario],
          targets: [{ type: "http", referenceId: agent }],
        },
        idempotencyKey: "run-plan-actor-5",
      });

      expect(response.status).toBe(200);
      expect(withToken.commands.queued[0]?.actor).toEqual({ id: "user-runner", label: "api" });
    });
  });

  describe("when it names no target", () => {
    /** @scenario "Running a configuration with no target is refused with suite_targets_required" */
    it("answers 422 suite_targets_required and schedules nothing", async () => {
      const { api, world, commands } = mountSuiteFamilies();
      const scenario = world.addScenario({ name: "Refund Flow" });

      const response = await api.post(`${BASE}/run`, {
        config: { scope: { mode: "scenarios" }, scenarioIds: [scenario.id], targets: [] },
        idempotencyKey: "run-plan-key-3",
      });

      expect(response.status).toBe(422);
      await expect(errorCodeOf(response)).resolves.toBe("suite_targets_required");
      expect(commands.started).toHaveLength(0);
      expect(commands.queued).toHaveLength(0);
    });
  });

  describe("when it names a model with no provider prefix", () => {
    /** @scenario "A run plan model that is not a provider/model id is refused" */
    it("answers 422 validation_error naming the field and schedules nothing", async () => {
      const { api, world, commands } = mountSuiteFamilies();
      const scenario = world.addScenario({ name: "Refund Flow" });
      const agent = world.addAgent();

      const response = await api.post(`${BASE}/run`, {
        config: {
          scope: { mode: "scenarios" },
          scenarioIds: [scenario.id],
          targets: [{ type: "http", referenceId: agent.id }],
          simulatorModel: "latest",
        },
        idempotencyKey: "run-plan-key-model",
      });

      expect(response.status).toBe(422);
      const body: { meta?: { reasons?: { code: string; meta?: { field?: string } }[] } } =
        await response.clone().json();
      await expect(errorCodeOf(response)).resolves.toBe("validation_error");
      expect(body.meta?.reasons ?? []).toContainEqual(
        expect.objectContaining({
          code: "schema_failure",
          meta: expect.objectContaining({ field: "config.simulatorModel" }),
        }),
      );
      expect(commands.started).toHaveLength(0);
      expect(commands.queued).toHaveLength(0);
    });
  });
});

describe("given a stored run plan", () => {
  /** @scenario "Running a stored run plan again runs the configuration it holds" */
  it("schedules the runs it already holds", async () => {
    const { api, world, commands } = mountSuiteFamilies();
    const scenario = world.addScenario({ name: "Refund Flow" });
    const agent = world.addAgent();
    const plan = world.addPlan({
      name: "Runnable plan",
      scenarioIds: [scenario.id],
      targets: [{ type: "http", referenceId: agent.id }],
    });

    const response = await api.post(`${BASE}/${plan.id}/run`, { idempotencyKey: "rerun-key-1" });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      scheduled: true,
      jobCount: 1,
      runPlanId: plan.id,
      planName: "Runnable plan",
      created: false,
    });
    expect(commands.queued).toHaveLength(1);
  });

  /** @scenario "Running a stored run plan that does not exist answers suite_not_found" */
  it("answers 404 for an id the project does not hold", async () => {
    const { api } = mountSuiteFamilies();

    const response = await api.post(`${BASE}/suite_nonexistent/run`, {});

    expect(response.status).toBe(404);
    await expect(errorCodeOf(response)).resolves.toBe("suite_not_found");
  });
});

describe("given a run plan the project holds", () => {
  /** @scenario "Archiving a run plan hides it from the list" */
  it("archives it and drops it from the list", async () => {
    const { api, world } = mountSuiteFamilies();
    const plan = world.addPlan({ name: "To archive" });

    const response = await api.delete(`${BASE}/${plan.id}`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ id: plan.id, archived: true });

    const list = (await (await api.get(BASE)).json()) as { id: string }[];
    expect(list.map((one) => one.id)).not.toContain(plan.id);
  });
});

describe("given the family's addresses", () => {
  // The family carries its version in its base path, so it is one of the four
  // the /api-and-/api/v1 twinning leaves alone: there is no bare alias and no
  // dated segment to answer on.
  /** @scenario "The run plans family answers only under /api/v1" */
  it("serves the collection at /api/v1 and nowhere else", async () => {
    const { api, world } = mountSuiteFamilies();
    const plan = world.addPlan({ name: "Nightly" });

    const versioned = await api.get(BASE);

    expect(versioned.status).toBe(200);
    expect(((await versioned.json()) as { id: string }[]).map((one) => one.id)).toEqual([plan.id]);
    expect((await api.get("/api/run-plans")).status).toBe(404);
    expect((await api.get(`${BASE}/2026-08-27/`)).status).toBe(404);
  });

  /** @scenario "An unknown run plans version segment answers 404" */
  it("answers 404 for a version segment the family never served", async () => {
    const { api } = mountSuiteFamilies();

    const response = await api.get(`${BASE}/2020-01-01/`);

    expect(response.status).toBe(404);
  });
});

const capitalMatch: EvaluatorWithFields = {
  id: "evaluator_capital",
  projectId: "project-1",
  name: "Capital answer match",
  slug: "capital-answer-match",
  type: "evaluator",
  config: null,
  workflowId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  fields: [{ identifier: "output", type: "str" }],
  outputFields: [],
};

const suiteCopy: EvaluatorAttachment = {
  id: "suite-attachment-1",
  evaluatorId: capitalMatch.id,
  required: true,
  mappings: { output: { type: "source", sourceId: "conversation", path: ["last_agent_message"] } },
};

describe("given a test suite that attaches an evaluator mapped to the last agent message", () => {
  describe("when a run of it sends its own copy mapped to a tool call's output", () => {
    /** @scenario "The run plan REST run answers the evaluators a suite shadows" */
    it("answers the evaluator and the suite under shadowedEvaluators", async () => {
      const { api, world } = mountSuiteFamilies({ evaluators: [capitalMatch] });
      const scenario = world.addScenario({ name: "Capital of France" });
      const testSuite = world.addTestSuite({ scenarioIds: [scenario.id], evaluators: [suiteCopy] });
      const agent = world.addAgent();

      const response = await api.post(`${BASE}/run`, {
        name: "Capitals",
        config: {
          scope: { mode: "test_suites", testSuiteIds: [testSuite.id] },
          targets: [{ type: "http", referenceId: agent.id }],
          evaluators: [
            {
              ...suiteCopy,
              id: "plan-attachment-1",
              mappings: {
                output: {
                  type: "source",
                  sourceId: "trace",
                  path: ["tool_calls", "lookup_capital", "output"],
                },
              },
            },
          ],
        },
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { shadowedEvaluators?: unknown };
      expect(body.shadowedEvaluators).toEqual([
        { evaluatorId: capitalMatch.id, suiteId: testSuite.id },
      ]);
    });
  });

  describe("when the stored plan holding that copy is run again by id", () => {
    /** @scenario "Re-running a stored plan answers the evaluators a suite shadows" */
    it("answers the evaluator and the suite under shadowedEvaluators", async () => {
      const { api, world } = mountSuiteFamilies({ evaluators: [capitalMatch] });
      const scenario = world.addScenario({ name: "Capital of France" });
      const testSuite = world.addTestSuite({ scenarioIds: [scenario.id], evaluators: [suiteCopy] });
      const agent = world.addAgent();
      const first = await api.post(`${BASE}/run`, {
        name: "Capitals",
        config: {
          scope: { mode: "test_suites", testSuiteIds: [testSuite.id] },
          targets: [{ type: "http", referenceId: agent.id }],
          evaluators: [
            {
              ...suiteCopy,
              id: "plan-attachment-1",
              mappings: {
                output: {
                  type: "source",
                  sourceId: "trace",
                  path: ["tool_calls", "lookup_capital", "output"],
                },
              },
            },
          ],
        },
      });
      const { runPlanId } = (await first.json()) as { runPlanId: string };

      const rerun = await api.post(`${BASE}/${runPlanId}/run`, {});

      expect(rerun.status).toBe(200);
      const body = (await rerun.json()) as { shadowedEvaluators?: unknown };
      expect(body.shadowedEvaluators).toEqual([
        { evaluatorId: capitalMatch.id, suiteId: testSuite.id },
      ]);
    });
  });
});
