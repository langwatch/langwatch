/**
 * A run's reporter survives the real simulation service and commands into the stored events.
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import { bindMiddlewareContext, canonicalErrorResponse } from "@langwatch/api/rest";
import { type CommandHandlerClass, createTenantId, type Event } from "@langwatch/eventing";
import { EventStoreMemory, processCommand } from "@langwatch/eventing/testing";
import type { CallRecord } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { SimulationProcessingCommandsAdapter } from "../eventing/simulation-processing.commands.ts";
import { SimulationService } from "../features/simulation/services/simulation.service.ts";
import { VoiceCallRunService } from "../features/voice/services/voice-call-run.service.ts";
import { SimulationExecutionRepository } from "../repositories/simulation-execution.repository.ts";
import { NullSimulationRepository } from "../repositories/simulation.repository.ts";
import {
  createScenarioRestTestApp,
  createScenarioRestTestRuntime,
  PROJECT_ID,
} from "../transport/__tests__/scenario-rest.harness.ts";
import { scenarioEventReporter, scenarioEventsRest } from "../transport/scenario-event.rest.ts";

const RUN_ID = "run-reported";

/** simulation_processing's log over memory: each write goes through its real command. */
function simulationLog() {
  const store = EventStoreMemory.createForTesting();
  const commands = SimulationProcessingCommandsAdapter.create();

  async function append<Payload extends { tenantId: string }>({
    Command,
    input,
  }: {
    Command: CommandHandlerClass<Payload, string, Event>;
    input: unknown;
  }): Promise<void> {
    const parsed = Command.schema.validate(input);
    if (!parsed.success) throw parsed.error;
    await processCommand({
      payload: parsed.data,
      commandType: Command.schema.type,
      commandSchema: Command.schema,
      handler: new Command(),
      getAggregateId: (payload) => Command.getAggregateId(payload),
      storeEventsFn: (events, context) => store.storeEvents(events, context, "simulation_run"),
      aggregateType: "simulation_run",
      commandName: Command.name,
      pipelineName: "simulation_processing",
    });
  }

  return {
    messageSnapshot: (input: unknown) => append({ Command: commands.messageSnapshot, input }),
    textMessageEnd: (input: unknown) => append({ Command: commands.textMessageEnd, input }),
    /** Each stored event's type and the reporter its data carries. */
    reporters: async (projectId: string) =>
      (
        await store.getEvents({
          aggregateId: RUN_ID,
          context: { tenantId: createTenantId(projectId) },
          aggregateType: "simulation_run",
        })
      ).map((event) => [event.type, (event.data as { reportedBy?: unknown }).reportedBy]),
  };
}

/** The execution port over the log: the writes a run's messages make, the rest ignored. */
class LoggedExecution extends SimulationExecutionRepository {
  constructor(private readonly log: ReturnType<typeof simulationLog>) {
    super();
  }
  async messageSnapshot(input: unknown): Promise<void> {
    await this.log.messageSnapshot(input);
  }
  async textMessageEnd(input: unknown): Promise<void> {
    await this.log.textMessageEnd(input);
  }
  async queueRun(): Promise<void> {}
  async startRun(): Promise<void> {}
  async textMessageStart(): Promise<void> {}
  async finishRun(): Promise<void> {}
  async recordEvaluations(): Promise<void> {}
  async cancelRun(): Promise<void> {}
  async deleteRun(): Promise<void> {}
  async recordAgentInstance(): Promise<void> {}
  async recordCutAtLimit(): Promise<void> {}
  async recordHooks(): Promise<void> {}
  async recordRedTeamReport(): Promise<void> {}
}

const eventBase = {
  timestamp: 1_764_000_000_000,
  batchRunId: "batch-a",
  scenarioId: "scenario-a",
  scenarioRunId: RUN_ID,
  scenarioSetId: "default",
};

describe("a run's reporter in the stored events", () => {
  describe("when the scenario-events door accepts a run's messages", () => {
    /** @scenario "A run's messages record the credential that reported them, never the payload's claim" */
    it("stores the door's credential on the snapshot and the finished message", async () => {
      const log = simulationLog();
      const world = await createScenarioRestTestApp({
        simulations: { messageSnapshot: log.messageSnapshot, textMessageEnd: log.textMessageEnd },
        traces: {
          extractInlineMediaFromEvent: async ({ event }) => ({ rewrittenEvent: event, refs: [] }),
        },
      });
      const { runtime, projectContext } = createScenarioRestTestRuntime();
      const mounted = runtime.mount(scenarioEventsRest.router(), {
        app: () => world.app,
        onError: canonicalErrorResponse,
        middlewareContext: [
          projectContext,
          bindMiddlewareContext(scenarioEventReporter, () => ({
            type: "apiKey" as const,
            id: "key-reporting",
          })),
        ],
      });
      const post = (body: Record<string, unknown>) =>
        mounted.fetch(
          new Request("http://api.test/api/scenario-events", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        );

      const snapshot = await post({
        ...eventBase,
        type: "SCENARIO_MESSAGE_SNAPSHOT",
        messages: [{ id: "m-1", role: "assistant", content: "hi", trace_id: "trace-a" }],
        reportedBy: { type: "user", id: "user-someone-else" },
      });
      const messageEnd = await post({
        ...eventBase,
        type: "SCENARIO_TEXT_MESSAGE_END",
        messageId: "m-2",
        role: "assistant",
        content: "bye",
        traceId: "trace-b",
      });

      expect([snapshot.status, messageEnd.status]).toEqual([201, 201]);
      // Two writes in one millisecond come back in event-id order, so the order is not asserted.
      const stored = await log.reporters(PROJECT_ID);
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(
        expect.arrayContaining([
          ["lw.simulation_run.message_snapshot", { type: "apiKey", id: "key-reporting" }],
          ["lw.simulation_run.text_message_end", { type: "apiKey", id: "key-reporting" }],
        ]),
      );
    });
  });

  describe("when a member's call is written as a run", () => {
    /** @scenario "A member's call reported from the app records that member as its reporter" */
    it("stores that member on the run's messages", async () => {
      const log = simulationLog();
      const simulations = SimulationService.create(
        new NullSimulationRepository(),
        new LoggedExecution(log),
      );
      const { writeCallRun } = VoiceCallRunService.create({
        agents: { findById: async () => ({ id: "agent_1" }) },
        simulations,
      });
      const record: CallRecord = {
        conversationId: "conv_1",
        transport: "elevenlabs_convai",
        startedAt: 1,
        endedAt: 2,
        durationMs: 1000,
        turns: [{ role: "caller", text: "hi" }],
        isCutAtLimit: false,
        source: "provider",
      };

      await writeCallRun({
        projectId: "project_1",
        scenarioRunId: RUN_ID,
        agentRowId: "agent_1",
        agentDisplayName: "Support Bot",
        record,
        scenario: { scenarioId: "scenario_1", scenarioSetId: "set_x" },
        turnTraceIds: ["trace_a"],
        reporter: { type: "user", id: "user_1" },
      });

      expect(await log.reporters("project_1")).toEqual([
        ["lw.simulation_run.message_snapshot", { type: "user", id: "user_1" }],
      ]);
    });
  });
});
