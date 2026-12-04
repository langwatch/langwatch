/**
 * Setup and teardown reported by a test runner through POST /api/scenario-events.
 * Rule "Hooks reported through the public events route".
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { canonicalErrorResponse, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { PlanLimitExceededError } from "@langwatch/entitlement-contract";
import { createTenantId } from "@langwatch/eventing";
import {
  isRunNotScored,
  SIMULATION_EVENT_VERSIONS,
  SIMULATION_RUN_EVENT_TYPES,
  type ScenarioRunHooks,
  type SimulationRecordHooks,
  type SimulationRunHooksRecordedEvent,
  type SimulationRunStartedEvent,
  type SimulationService,
  type SimulationStartRun,
} from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { simulationRunState } from "../../__tests__/support/simulation-run-state.fixture.ts";
import { SimulationProcessingCommandsAdapter } from "../../eventing/simulation-processing.commands.ts";
import {
  type SimulationRunStateData,
  SimulationRunStateFoldProjection,
} from "../../eventing/simulation-run-state.projection.ts";
import { MAX_HOOK_ERROR_LENGTH } from "../../rules/scenario-run-hooks.rules.ts";
import { scenarioEventsRest } from "../scenario-event.rest.ts";
import {
  createScenarioRestTestApp,
  createScenarioRestTestRuntime,
  PROJECT_ID,
} from "./scenario-rest.harness.ts";

const RUN_ID = "run-a";
const STATE_CAP_BYTES = 64 * 1024;

async function buildEventFamily(
  options: { simulations?: Partial<SimulationService>; plans?: Partial<EntitlementApi> } = {},
) {
  const world = await createScenarioRestTestApp({
    simulations: options.simulations,
    plans: options.plans,
    traces: {
      extractInlineMediaFromEvent: async ({ event }) => ({ rewrittenEvent: event, refs: [] }),
    },
  });
  const { runtime, projectContext } = createScenarioRestTestRuntime({});
  const mounted = runtime.mount(scenarioEventsRest.router(), {
    app: () => world.app,
    onError: canonicalErrorResponse,
    middlewareContext: [projectContext],
  });
  return {
    post: (body: Record<string, unknown>, path = "/api/scenario-events") =>
      mounted.fetch(
        new Request(`http://api.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      ),
  };
}

function hookRecorder() {
  const recorded: SimulationRecordHooks[] = [];
  return {
    recorded,
    recordHooks: async (input: SimulationRecordHooks) => {
      recorded.push(input);
    },
  };
}

function hooksEvent(
  input: { hooks?: unknown; timestamp?: number; omit?: string } = {},
): Record<string, unknown> {
  const event: Record<string, unknown> = {
    type: "SCENARIO_HOOKS_RECORDED",
    timestamp: input.timestamp ?? 1_764_000_000_000,
    batchRunId: "batch-a",
    scenarioId: "scenario-a",
    scenarioRunId: RUN_ID,
    scenarioSetId: "default",
    hooks: input.hooks ?? {
      setup: { status: "ok", durationMs: 840, state: { user_id: "u_42" } },
      teardown: { status: "ok", durationMs: 120 },
    },
  };
  if (input.omit) delete event[input.omit];
  return event;
}

function messageSnapshotEvent(): Record<string, unknown> {
  return {
    type: "SCENARIO_MESSAGE_SNAPSHOT",
    timestamp: 1,
    batchRunId: "batch-a",
    scenarioId: "scenario-a",
    scenarioRunId: RUN_ID,
    scenarioSetId: "default",
    messages: [{ id: "message-a", role: "user", content: "hello" }],
  };
}

const foldProjection = SimulationRunStateFoldProjection.create({
  store: { store: async () => {}, get: async () => ({ kind: "empty" as const }) },
});

/** The event the record-hooks command appends for one recorded call, as the log keys it. */
function appendedEvent(record: SimulationRecordHooks): SimulationRunHooksRecordedEvent {
  const RecordHooks = SimulationProcessingCommandsAdapter.create().recordHooks;
  const [event] = new RecordHooks().handle({
    tenantId: createTenantId(record.tenantId),
    type: "lw.simulation_run.record_hooks",
    aggregateId: record.scenarioRunId,
    data: record,
  });
  return {
    ...event!,
    type: SIMULATION_RUN_EVENT_TYPES.HOOKS_RECORDED,
    version: SIMULATION_EVENT_VERSIONS.HOOKS_RECORDED,
    data: { scenarioRunId: record.scenarioRunId, hooks: record.hooks },
  };
}

/** The event the start-run command appends for one started call. */
function startedEventOf(record: SimulationStartRun): SimulationRunStartedEvent {
  const StartRun = SimulationProcessingCommandsAdapter.create().startRun;
  const [event] = new StartRun().handle({
    tenantId: createTenantId(record.tenantId),
    type: "lw.simulation_run.start",
    aggregateId: record.scenarioRunId,
    data: record,
  });
  const { tenantId: _tenantId, occurredAt: _occurredAt, ...data } = record;
  return {
    ...event!,
    type: SIMULATION_RUN_EVENT_TYPES.STARTED,
    version: SIMULATION_EVENT_VERSIONS.STARTED,
    data,
  };
}

function foldRecorded(
  before: SimulationRunStateData,
  records: readonly SimulationRecordHooks[],
): SimulationRunStateData {
  return records.reduce(
    (state, record) => foldProjection.apply(state, appendedEvent(record)),
    before,
  );
}

function hooksOf(state: SimulationRunStateData): ScenarioRunHooks | undefined {
  return JSON.parse(state.Metadata ?? "{}").langwatch?.hooks;
}

describe("the public scenario events route with a hooks event", () => {
  describe("when a test runner posts a well-formed hooks event", () => {
    /** @scenario "The public route accepts a hooks event with the base fields and the hooks" */
    it("accepts it and answers as it answers any other scenario event", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });
      const other = await buildEventFamily({ simulations: { messageSnapshot: async () => {} } });

      const response = await family.post(hooksEvent());
      const otherResponse = await other.post(messageSnapshotEvent());

      expect(response.status).toBe(201);
      expect(response.status).toBe(otherResponse.status);
      await expect(response.json()).resolves.toEqual(await otherResponse.json());
    });

    /** @scenario "A hooks event is recorded through the same path as a platform run's hooks" */
    it("sends the platform's record-hooks command only, and the run keeps its outcome", async () => {
      const hooks = hookRecorder();
      // Every other simulation write is unconfigured, so a call to one would throw by name.
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });

      const response = await family.post(hooksEvent({ timestamp: 5_000 }));

      expect(response.status).toBe(201);
      expect(hooks.recorded).toEqual([
        {
          tenantId: PROJECT_ID,
          scenarioRunId: RUN_ID,
          occurredAt: 5_000,
          hooks: {
            setup: { status: "ok", durationMs: 840, state: { user_id: "u_42" } },
            teardown: { status: "ok", durationMs: 120 },
          },
        },
      ]);
      const before = simulationRunState({ ScenarioRunId: RUN_ID });
      const after = foldRecorded(before, hooks.recorded);
      expect(after.Status).toBe(before.Status);
      expect(after.Verdict).toBe(before.Verdict);
      expect(after.FinishedAt).toBe(before.FinishedAt);
    });

    /** @scenario "A hooks event carries each hook's status, duration, trace, state, returned object and error" */
    it("records the setup's status, duration, trace and state and the teardown's error", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });
      const sent = {
        setup: {
          status: "ok",
          durationMs: 840,
          traceId: "trace-setup",
          state: { user_id: "u_42" },
        },
        teardown: {
          status: "failed",
          durationMs: 120,
          returned: { deleted: 0 },
          error: "user u_42 is locked",
        },
      };

      await family.post(hooksEvent({ hooks: sent }));

      const run = foldRecorded(simulationRunState({ ScenarioRunId: RUN_ID }), hooks.recorded);
      expect(hooksOf(run)).toEqual(sent);
    });

    /** @scenario "A hooks event with only a teardown is accepted" */
    it("accepts a teardown alone and records no setup", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });

      const response = await family.post(
        hooksEvent({ hooks: { teardown: { status: "ok", durationMs: 120 } } }),
      );

      expect(response.status).toBe(201);
      const run = foldRecorded(simulationRunState({ ScenarioRunId: RUN_ID }), hooks.recorded);
      expect(hooksOf(run)).toEqual({ teardown: { status: "ok", durationMs: 120 } });
      expect(hooksOf(run)).not.toHaveProperty("setup");
    });
  });

  describe("when the same run's hooks are sent again", () => {
    /** @scenario "Sending hooks again for the same run replaces the earlier record" */
    it("keeps both appends in the log and the run holds only the second record", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });
      const second = { teardown: { status: "failed", durationMs: 90, error: "order locked" } };

      await family.post(
        hooksEvent({ timestamp: 1_000, hooks: { teardown: { status: "ok", durationMs: 80 } } }),
      );
      await family.post(hooksEvent({ timestamp: 2_000, hooks: second }));

      expect(hooks.recorded).toHaveLength(2);
      const [firstKey, secondKey] = hooks.recorded.map(
        (record) => appendedEvent(record).idempotencyKey,
      );
      expect(firstKey).not.toBe(secondKey);
      const run = foldRecorded(simulationRunState({ ScenarioRunId: RUN_ID }), hooks.recorded);
      expect(hooksOf(run)).toEqual(second);
      expect(hooksOf(run)?.teardown?.status).toBe("failed");
    });

    /** @scenario "Two hooks events with the same timestamp and different hooks: the later one replaces the earlier" */
    it("keys the two apart and the run holds the one that arrived later", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });
      const second = { teardown: { status: "failed", durationMs: 90, error: "order locked" } };

      await family.post(
        hooksEvent({ timestamp: 1_000, hooks: { teardown: { status: "ok", durationMs: 80 } } }),
      );
      await family.post(hooksEvent({ timestamp: 1_000, hooks: second }));

      const [firstKey, secondKey] = hooks.recorded.map(
        (record) => appendedEvent(record).idempotencyKey,
      );
      expect(firstKey).not.toBe(secondKey);
      // Same occurredAt: the fold breaks the tie by arrival, which is the order applied here.
      const run = foldRecorded(simulationRunState({ ScenarioRunId: RUN_ID }), hooks.recorded);
      expect(hooksOf(run)).toEqual(second);
    });

    /** @scenario "An identical hooks event sent twice is recorded once" */
    it("gives an unchanged retry the same key, so the log keeps one event", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });

      await family.post(hooksEvent({ timestamp: 1_000 }));
      await family.post(hooksEvent({ timestamp: 1_000 }));

      const keys = hooks.recorded.map((record) => appendedEvent(record).idempotencyKey);
      expect(keys).toHaveLength(2);
      expect(new Set(keys).size).toBe(1);
    });
  });

  describe("when the hooks event arrives before the run's started event", () => {
    /** @scenario "A hooks event that arrives before the run started is recorded, and the later run-started event fills the run" */
    it("accepts both and the run holds the hooks plus the started fields, as in the other order", async () => {
      const hooks = hookRecorder();
      const started: SimulationStartRun[] = [];
      const family = await buildEventFamily({
        simulations: {
          recordHooks: hooks.recordHooks,
          startRun: async (input) => {
            started.push(input);
          },
        },
        plans: { assertScenarioRunAllowed: async () => {} },
      });
      const hooksResponse = await family.post(hooksEvent({ timestamp: 1_000 }));
      const startedResponse = await family.post({
        ...hooksEvent({ timestamp: 2_000, omit: "hooks" }),
        type: "SCENARIO_RUN_STARTED",
        metadata: {
          name: "refund",
          customer_tier: "gold",
          langwatch: { targetReferenceId: "agent_1", targetType: "connected" },
        },
      });

      expect([hooksResponse.status, startedResponse.status]).toEqual([201, 201]);
      const hooksAppended = appendedEvent(hooks.recorded[0]!);
      const startedAppended = startedEventOf(started[0]!);
      const empty = foldProjection.init();
      const hooksFirst = foldProjection.apply(
        foldProjection.apply(empty, hooksAppended),
        startedAppended,
      );
      const startedFirst = foldProjection.apply(
        foldProjection.apply(empty, startedAppended),
        hooksAppended,
      );

      expect(hooksFirst).toMatchObject({
        ScenarioId: "scenario-a",
        BatchRunId: "batch-a",
        Name: "refund",
        Status: "IN_PROGRESS",
        StartedAt: 2_000,
      });
      expect(JSON.parse(hooksFirst.Metadata!)).toEqual({
        name: "refund",
        customer_tier: "gold",
        langwatch: {
          targetReferenceId: "agent_1",
          targetType: "connected",
          hooks: hooksEvent().hooks,
        },
      });
      expect(JSON.parse(hooksFirst.Metadata!)).toEqual(JSON.parse(startedFirst.Metadata!));
    });
  });

  describe("when the setup failed for a run with no verdict", () => {
    /** @scenario "A run whose setup failed and that has no verdict is not scored" */
    it("records the setup error and the run reads as not scored", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });

      await family.post(
        hooksEvent({
          hooks: { setup: { status: "failed", durationMs: 30, error: "fixture raised" } },
        }),
      );

      const unscored = simulationRunState({
        ScenarioRunId: RUN_ID,
        Status: "ERROR",
        Verdict: null,
        Reasoning: null,
        MetCriteria: [],
      });
      const run = foldRecorded(unscored, hooks.recorded);
      expect(run.Verdict).toBeNull();
      expect(isRunNotScored(hooksOf(run))).toBe(true);
      expect(hooksOf(run)?.setup?.error).toBe("fixture raised");
    });
  });

  describe("when the teardown failed after the run reached a verdict", () => {
    /** @scenario "A failed teardown keeps the verdict the run already reached" */
    it("keeps the success verdict and records the teardown error", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });

      await family.post(
        hooksEvent({
          hooks: { teardown: { status: "failed", durationMs: 50, error: "delete refused" } },
        }),
      );

      const run = foldRecorded(simulationRunState({ ScenarioRunId: RUN_ID }), hooks.recorded);
      expect(run.Verdict).toBe("success");
      expect(run.Status).toBe("SUCCESS");
      expect(hooksOf(run)?.teardown).toMatchObject({ status: "failed", error: "delete refused" });
      expect(isRunNotScored(hooksOf(run))).toBe(false);
    });
  });

  describe("when the hook results are over what the record keeps", () => {
    /** @scenario "A hook error longer than the record keeps is cut" */
    it("keeps the first 1000 characters of the error", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });
      const error = "e".repeat(MAX_HOOK_ERROR_LENGTH) + "-cut-off-tail";

      await family.post(
        hooksEvent({ hooks: { setup: { status: "failed", durationMs: 1, error } } }),
      );

      expect(MAX_HOOK_ERROR_LENGTH).toBe(1000);
      expect(hooks.recorded[0]?.hooks.setup?.error).toBe(error.slice(0, 1000));
    });

    /** @scenario "Hook state over the cap is cut and marked" */
    it("marks the state as too large and keeps no copy of it", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });
      const state = { blob: "s".repeat(STATE_CAP_BYTES + 1) };

      await family.post(hooksEvent({ hooks: { setup: { status: "ok", durationMs: 1, state } } }));

      expect(hooks.recorded[0]?.hooks.setup).toEqual({
        status: "ok",
        durationMs: 1,
        stateTooLarge: true,
      });
    });
  });

  describe("when the hooks event is malformed", () => {
    const refusals = [
      {
        scenario: "A hooks event with an unknown hook status is refused",
        event: hooksEvent({ hooks: { setup: { status: "exploded", durationMs: 1 } } }),
      },
      { scenario: "A hooks event without hooks is refused", event: hooksEvent({ omit: "hooks" }) },
      {
        scenario: "A hooks event with a negative duration is refused",
        event: hooksEvent({ hooks: { setup: { status: "ok", durationMs: -1 } } }),
      },
      {
        scenario: "A hooks event without the base fields is refused",
        event: hooksEvent({ omit: "scenarioRunId" }),
      },
    ];

    /** @scenario "A hooks event with an unknown hook status is refused" */
    /** @scenario "A hooks event without hooks is refused" */
    /** @scenario "A hooks event with a negative duration is refused" */
    /** @scenario "A hooks event without the base fields is refused" */
    it.each(refusals)("refuses with 422 validation_error: $scenario", async ({ event }) => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });

      const response = await family.post(event);

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ code: "validation_error" });
      expect(hooks.recorded).toEqual([]);
    });
  });

  describe("when the organization spent its monthly allowance", () => {
    /** @scenario "A hooks event for a project past its monthly usage limit is refused" */
    it("refuses with the plan limit and records no hooks", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({
        simulations: { recordHooks: hooks.recordHooks },
        plans: {
          assertWithinUsageLimit: async () => {
            throw new PlanLimitExceededError(
              "You reached the limit of 1000 traces for this month",
              {
                currentMonthMessagesCount: 1_000,
                maxMessagesPerMonth: 1_000,
                activePlanName: "Free",
              },
            );
          },
        },
      });

      const response = await family.post(hooksEvent());

      expect(response.status).toBe(402);
      await expect(response.json()).resolves.toMatchObject({ code: "ERR_PLAN_LIMIT" });
      expect(hooks.recorded).toEqual([]);
    });
  });

  describe("when an event type sent before the hooks event is posted", () => {
    const base = {
      timestamp: 1,
      batchRunId: "batch-a",
      scenarioId: "scenario-a",
      scenarioRunId: RUN_ID,
      scenarioSetId: "default",
    };
    const earlierEvents = [
      {
        type: "SCENARIO_RUN_STARTED",
        command: "startRun",
        event: { ...base, type: "SCENARIO_RUN_STARTED", metadata: { name: "refund" } },
      },
      {
        type: "SCENARIO_MESSAGE_SNAPSHOT",
        command: "messageSnapshot",
        event: messageSnapshotEvent(),
      },
      {
        type: "SCENARIO_RUN_FINISHED",
        command: "finishRun",
        event: { ...base, type: "SCENARIO_RUN_FINISHED", status: "SUCCESS" },
      },
    ] as const;

    /** @scenario "The event types sent before the hooks event are accepted unchanged" */
    it.each(earlierEvents)("accepts $type and handles it as before", async ({ command, event }) => {
      const sent: string[] = [];
      const family = await buildEventFamily({
        simulations: {
          [command]: async () => {
            sent.push(command);
          },
        },
        plans: { assertScenarioRunAllowed: async () => {} },
      });

      const response = await family.post(event);

      expect(response.status).toBe(201);
      expect(sent).toEqual([command]);
    });
  });

  describe("when the hooks event is added to the route", () => {
    /** @scenario "The route keeps its API version when the hooks event is added" */
    it("serves it under the same dated version and still refuses an unknown type", async () => {
      const hooks = hookRecorder();
      const family = await buildEventFamily({ simulations: { recordHooks: hooks.recordHooks } });

      const dated = await family.post(
        hooksEvent(),
        `/api/scenario-events/${MANAGEMENT_API_VERSION}`,
      );
      expect(dated.status).toBe(201);
      expect(dated.headers.get("X-API-Version")).toBe(MANAGEMENT_API_VERSION);
      expect(hooks.recorded).toHaveLength(1);

      const unknown = await family.post({ ...hooksEvent(), type: "SCENARIO_SOMETHING_NEW" });
      expect(unknown.status).toBe(422);
      await expect(unknown.json()).resolves.toMatchObject({ code: "validation_error" });
    });
  });
});
