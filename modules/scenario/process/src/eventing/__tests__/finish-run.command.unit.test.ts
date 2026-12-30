import { createTenantId, type Command } from "@langwatch/eventing";
import {
  decodeScenarioError,
  ScenarioInfraErrorCode,
  SIMULATION_EVENT_VERSIONS,
  SIMULATION_RUN_COMMAND_TYPES,
  SIMULATION_RUN_EVENT_TYPES,
  type FinishRunCommandData,
  type SimulationMessageSnapshotEvent,
  type SimulationProcessingEvent,
  type SimulationRunQueuedEvent,
  type SimulationTextMessageEndEvent,
  type SimulationEventResults as SimulationResults,
} from "@langwatch/scenario-contract";
import { describe, expect, it, vi } from "vitest";

import type { FinishRunDeps } from "../finish-run.commands.ts";
import { FinishRunCommand } from "../finish-run.commands.ts";

function makeDeps(overrides: Partial<FinishRunDeps> = {}) {
  const loadPriorEvents = vi.fn().mockResolvedValue([]);
  return {
    loadPriorEvents,
    ...overrides,
  } as FinishRunDeps & { loadPriorEvents: typeof loadPriorEvents };
}

function makeCommand(overrides: Partial<FinishRunCommandData> = {}): Command<FinishRunCommandData> {
  return {
    tenantId: createTenantId("tenant-1"),
    aggregateId: "run-1",
    type: SIMULATION_RUN_COMMAND_TYPES.FINISH,
    data: {
      tenantId: "tenant-1",
      scenarioRunId: "run-1",
      occurredAt: Date.now(),
      ...overrides,
    },
  };
}

function queuedEvent(): SimulationProcessingEvent {
  return {
    id: "event-queued",
    type: SIMULATION_RUN_EVENT_TYPES.QUEUED,
    version: SIMULATION_EVENT_VERSIONS.QUEUED,
    aggregateType: "simulation_run",
    aggregateId: "run-1",
    tenantId: createTenantId("tenant-1"),
    occurredAt: 1,
    createdAt: 1,
    data: {
      scenarioRunId: "run-1",
      scenarioId: "scenario-1",
      batchRunId: "batch-1",
      scenarioSetId: "set-1",
    },
  };
}

/** A run queued against a connected agent. */
function connectedQueuedEvent(): SimulationRunQueuedEvent {
  return {
    id: "event-queued",
    type: SIMULATION_RUN_EVENT_TYPES.QUEUED,
    version: SIMULATION_EVENT_VERSIONS.QUEUED,
    aggregateType: "simulation_run",
    aggregateId: "run-1",
    tenantId: createTenantId("tenant-1"),
    occurredAt: 1,
    createdAt: 1,
    data: {
      scenarioRunId: "run-1",
      scenarioId: "scenario-1",
      batchRunId: "batch-1",
      scenarioSetId: "set-1",
      target: { type: "connected", referenceId: "agent-1" },
    },
  };
}

function messageSnapshotEvent(traceIds: string[]): SimulationMessageSnapshotEvent {
  return {
    id: `event-snapshot-${traceIds.join("-")}`,
    type: SIMULATION_RUN_EVENT_TYPES.MESSAGE_SNAPSHOT,
    version: SIMULATION_EVENT_VERSIONS.MESSAGE_SNAPSHOT,
    aggregateType: "simulation_run",
    aggregateId: "run-1",
    tenantId: createTenantId("tenant-1"),
    occurredAt: 1,
    createdAt: 1,
    data: { scenarioRunId: "run-1", messages: [], traceIds },
  };
}

function textMessageEndEvent(traceId: string): SimulationTextMessageEndEvent {
  return {
    id: `event-text-end-${traceId}`,
    type: SIMULATION_RUN_EVENT_TYPES.TEXT_MESSAGE_END,
    version: SIMULATION_EVENT_VERSIONS.TEXT_MESSAGE_END,
    aggregateType: "simulation_run",
    aggregateId: "run-1",
    tenantId: createTenantId("tenant-1"),
    occurredAt: 1,
    createdAt: 1,
    data: {
      scenarioRunId: "run-1",
      messageId: `message-${traceId}`,
      role: "assistant",
      content: "complete",
      traceId,
    },
  };
}

describe("FinishRunCommand", () => {
  describe("when the run was queued against a connected agent", () => {
    /** @scenario "the finished run event carries the target the run was queued with" */
    it("carries the connected target on the finished event", async () => {
      const queued = queuedEvent();
      (queued.data as Record<string, unknown>).target = {
        type: "connected",
        referenceId: "agent-1",
      };
      const deps = makeDeps({
        loadPriorEvents: vi.fn().mockResolvedValue([queued]),
      });
      const handler = new FinishRunCommand(deps);

      const events = await handler.handle(makeCommand());

      expect(events[0]!.data).toMatchObject({
        target: { type: "connected", referenceId: "agent-1" },
      });
    });

    it("carries the organization's admin and onboarding variant, for its milestone", async () => {
      const queued = connectedQueuedEvent();
      const loadOrganizationAdmin = vi.fn(async () => ({
        userId: "admin-1",
        onboardingVariant: "guided" as const,
        organizationCreatedAt: { epochMilliseconds: 1_700_000_000_000 },
      }));
      const handler = new FinishRunCommand(
        makeDeps({ loadPriorEvents: vi.fn().mockResolvedValue([queued]), loadOrganizationAdmin }),
      );

      const events = await handler.handle(makeCommand());

      expect(loadOrganizationAdmin).toHaveBeenCalledWith("tenant-1");
      expect(events[0]!.data).toMatchObject({
        organizationAdmin: {
          userId: "admin-1",
          onboardingVariant: "guided",
          organizationCreatedAt: 1_700_000_000_000,
        },
      });
    });

    it("finishes without the admin when it cannot be read", async () => {
      const queued = connectedQueuedEvent();
      const handler = new FinishRunCommand(
        makeDeps({
          loadPriorEvents: vi.fn().mockResolvedValue([queued]),
          loadOrganizationAdmin: vi.fn(async () => {
            throw new Error("project unavailable");
          }),
        }),
      );

      const events = await handler.handle(makeCommand());

      expect(events[0]!.data).not.toHaveProperty("organizationAdmin");
    });

    it("carries no target when the run never queued", async () => {
      const handler = new FinishRunCommand(makeDeps());

      const events = await handler.handle(makeCommand());

      expect(events[0]!.data).not.toHaveProperty("target");
    });
  });

  describe("when the run was not against a connected agent", () => {
    it("reads no organization admin", async () => {
      const loadOrganizationAdmin = vi.fn();
      const handler = new FinishRunCommand(makeDeps({ loadOrganizationAdmin }));

      const events = await handler.handle(makeCommand());

      expect(loadOrganizationAdmin).not.toHaveBeenCalled();
      expect(events[0]!.data).not.toHaveProperty("organizationAdmin");
    });
  });

  describe("when the caller supplies all ECST fields", () => {
    it("emits them as given", async () => {
      const deps = makeDeps();
      const handler = new FinishRunCommand(deps);

      const events = await handler.handle(
        makeCommand({
          scenarioId: "scenario-1",
          batchRunId: "batch-1",
          scenarioSetId: "set-1",
          traceIds: ["trace-1"],
          status: "SUCCESS",
        }),
      );

      expect(events).toHaveLength(1);
      const event = events[0]!;
      expect(event.type).toBe(SIMULATION_RUN_EVENT_TYPES.FINISHED);
      expect(event.version).toBe(SIMULATION_EVENT_VERSIONS.FINISHED);
      expect(event.idempotencyKey).toBe("tenant-1:run-1:finishRun");
      expect(event.data).toMatchObject({
        scenarioRunId: "run-1",
        scenarioId: "scenario-1",
        batchRunId: "batch-1",
        scenarioSetId: "set-1",
        traceIds: ["trace-1"],
        status: "SUCCESS",
      });
    });
  });

  describe("when ECST fields are missing", () => {
    it("backfills identity from RunQueued and traceIds from prior events", async () => {
      const priorEvents: SimulationProcessingEvent[] = [
        queuedEvent(),
        messageSnapshotEvent(["trace-1", "trace-2"]),
        textMessageEndEvent("trace-2"),
        textMessageEndEvent("trace-3"),
        messageSnapshotEvent(["trace-1"]),
      ];
      const deps = makeDeps({
        loadPriorEvents: vi.fn().mockResolvedValue(priorEvents),
      });
      const handler = new FinishRunCommand(deps);

      const events = await handler.handle(makeCommand());

      expect(deps.loadPriorEvents).toHaveBeenCalledWith({
        tenantId: "tenant-1",
        scenarioRunId: "run-1",
      });
      // deduped, first-seen order
      expect(events[0]!.data).toMatchObject({
        scenarioId: "scenario-1",
        batchRunId: "batch-1",
        scenarioSetId: "set-1",
        traceIds: ["trace-1", "trace-2", "trace-3"],
      });
    });

    it("only fills gaps — caller-supplied fields win", async () => {
      const deps = makeDeps({
        loadPriorEvents: vi.fn().mockResolvedValue([queuedEvent()]),
      });
      const handler = new FinishRunCommand(deps);

      const events = await handler.handle(
        makeCommand({
          scenarioId: "caller-scenario",
          traceIds: ["caller-trace"],
        }),
      );

      expect(events[0]!.data).toMatchObject({
        scenarioId: "caller-scenario",
        batchRunId: "batch-1",
        scenarioSetId: "set-1",
        traceIds: ["caller-trace"],
      });
    });

    it("emits without identity when no RunQueued event exists", async () => {
      const deps = makeDeps({ loadPriorEvents: vi.fn().mockResolvedValue([]) });
      const handler = new FinishRunCommand(deps);

      const events = await handler.handle(makeCommand());

      expect(events).toHaveLength(1);
      expect(events[0]!.data).toEqual({
        scenarioRunId: "run-1",
        traceIds: [],
        occurredAt: expect.any(Number),
      });
    });
  });

  describe("when constructed without deps (legacy zero-arg registration)", () => {
    it("emits exactly what the caller supplied", async () => {
      const handler = new FinishRunCommand();

      const events = await handler.handle(makeCommand());

      expect(events).toHaveLength(1);
      expect(events[0]!.data).toEqual({ scenarioRunId: "run-1", occurredAt: expect.any(Number) });
    });
  });

  describe("when an members caller supplies a bare error", () => {
    /** @scenario "The stall reason is recorded on the terminal event" */
    it("synthesizes failure results so the reason lands on the event", async () => {
      const handler = new FinishRunCommand(makeDeps());

      const events = await handler.handle(makeCommand({ status: "ERROR", error: "stalled" }));

      const results = (events[0]!.data as { results?: SimulationResults }).results;
      expect(results).toBeDefined();
      expect(results!.verdict).toBe("failure");
      expect(decodeScenarioError(results!.error)?.code).toBe(ScenarioInfraErrorCode.Infra);
    });

    it("keeps the cancelled shape for a CANCELLED status", async () => {
      const handler = new FinishRunCommand(makeDeps());

      const events = await handler.handle(
        makeCommand({ status: "CANCELLED", error: "Cancelled by user" }),
      );

      const results = (events[0]!.data as { results?: SimulationResults }).results;
      expect(results).toBeDefined();
      expect(results!.verdict).toBe("inconclusive");
      expect(results!.error).toBe("Cancelled by user");
    });

    it("prefers caller-supplied results over the bare error", async () => {
      const handler = new FinishRunCommand(makeDeps());
      const supplied = {
        verdict: "failure" as const,
        reasoning: "judge said no",
        metCriteria: [],
        unmetCriteria: [],
        error: "judge failure",
      };

      const events = await handler.handle(
        makeCommand({
          status: "ERROR",
          error: "stalled",
          results: supplied,
        }),
      );

      expect((events[0]!.data as { results?: SimulationResults }).results).toEqual(supplied);
    });
  });

  describe("when the model provider refused the run's key", () => {
    const LEAKED = `Incorrect API key provided: sk-proj-${"abcd1234wxyz"}`;

    /** @scenario "A scenario run's judge error is stored with its hint and no key text" */
    it.each([
      ["a bare error", { error: `provider_error: ${LEAKED}` }],
      [
        "caller-supplied results",
        {
          results: {
            verdict: "failure" as const,
            reasoning: LEAKED,
            metCriteria: [],
            unmetCriteria: [],
            error: LEAKED,
          },
        },
      ],
    ])("records no key text on the finished event from %s", async (_from, overrides) => {
      const handler = new FinishRunCommand(makeDeps());

      const events = await handler.handle(makeCommand({ status: "ERROR", ...overrides }));

      expect(JSON.stringify(events[0]!.data)).not.toMatch(/sk-proj|abcd1234/);
    });

    it("records no labelled key text inside the encoded error envelope", async () => {
      const handler = new FinishRunCommand(makeDeps());

      const events = await handler.handle(
        makeCommand({ status: "ERROR", error: 'provider_error: API key: "abcdefgh" refused' }),
      );

      expect(JSON.stringify(events[0]!.data)).not.toContain("abcdefgh");
    });
  });

  describe("when caller-supplied results carry an unclassified failure", () => {
    const RAW_TRANSPORT_FAILURE =
      "HTTP agent target agent.example.com could not be reached: " +
      "TypeError: fetch failed: getaddrinfo ENOTFOUND agent.example.com";

    async function finishWith(results: SimulationResults) {
      const handler = new FinishRunCommand(makeDeps());
      const events = await handler.handle(makeCommand({ status: "ERROR", results }) as any);
      return (events[0]!.data as { results?: SimulationResults }).results!;
    }

    /** @scenario "Caller-supplied results whose reasoning is the raw failure are classified before storage" */
    it("classifies results whose reasoning is the raw failure itself", async () => {
      const stored = await finishWith({
        verdict: "failure",
        reasoning: RAW_TRANSPORT_FAILURE,
        metCriteria: [],
        unmetCriteria: [],
        error: RAW_TRANSPORT_FAILURE,
      });

      expect(stored.reasoning).not.toBe(RAW_TRANSPORT_FAILURE);
      expect(stored.reasoning).not.toContain("TypeError");
      expect(decodeScenarioError(stored.error)?.code).toBe(
        ScenarioInfraErrorCode.PlatformUnreachable,
      );
    });

    /** @scenario "Caller-supplied results with an error and no reasoning are classified before storage" */
    it("classifies results that carry an error and no reasoning", async () => {
      const stored = await finishWith({
        verdict: "failure",
        metCriteria: [],
        unmetCriteria: [],
        error: "connect ECONNREFUSED 127.0.0.1:8080",
      });

      expect(stored.reasoning).toBeDefined();
      expect(stored.reasoning).not.toContain("ECONNREFUSED");
      expect(decodeScenarioError(stored.error)?.code).toBe(
        ScenarioInfraErrorCode.PlatformUnreachable,
      );
    });

    /** @scenario "A cancelled run stores the inconclusive verdict, not a raw failure verdict" */
    it("stores the inconclusive verdict for a cancelled run", async () => {
      const handler = new FinishRunCommand(makeDeps());
      const events = await handler.handle(
        makeCommand({
          status: "CANCELLED",
          results: {
            verdict: "failure",
            metCriteria: [],
            unmetCriteria: [],
            error: RAW_TRANSPORT_FAILURE,
          },
        }) as any,
      );
      const stored = (events[0]!.data as { results?: SimulationResults }).results!;

      expect(stored.verdict).toBe("inconclusive");
      expect(stored.reasoning).toBe("Cancelled by user");
    });

    /** @scenario "Results a judge wrote are stored untouched" */
    it("leaves results a judge wrote alone", async () => {
      const supplied: SimulationResults = {
        verdict: "failure",
        reasoning: "The agent never offered the refund window.",
        metCriteria: ["was polite"],
        unmetCriteria: ["offered a refund"],
        error: "criteria not met",
      };

      expect(await finishWith(supplied)).toEqual(supplied);
    });

    /** @scenario "Passing results are never reclassified" */
    it("leaves a passing verdict alone", async () => {
      const supplied: SimulationResults = {
        verdict: "success",
        metCriteria: ["was polite"],
        unmetCriteria: [],
      };

      expect(await finishWith(supplied)).toEqual(supplied);
    });

    it("leaves results carrying no error at all alone", async () => {
      const supplied: SimulationResults = {
        verdict: "inconclusive",
        reasoning: "The judge could not decide.",
        metCriteria: [],
        unmetCriteria: [],
      };

      expect(await finishWith(supplied)).toEqual(supplied);
    });
  });

  describe("when the caller uses the static routing helpers", () => {
    it("keeps the routing/idempotency contract of the old pure command", () => {
      const payload = makeCommand().data;
      expect(FinishRunCommand.getAggregateId(payload)).toBe("run-1");
      expect(FinishRunCommand.getSpanAttributes(payload)).toEqual({
        "payload.scenarioRun.id": "run-1",
      });
      expect(FinishRunCommand.makeJobId(payload)).toBe("tenant-1:run-1:finish-run");
    });
  });
});
