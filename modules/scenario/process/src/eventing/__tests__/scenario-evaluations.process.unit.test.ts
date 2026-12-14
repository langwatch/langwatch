import { buildIntentAccessor, createTenantId, type IntentContext } from "@langwatch/eventing";
import type * as observability from "@langwatch/observability";
import {
  SCENARIO_EVALUATIONS_JOB,
  SIMULATION_EVENT_VERSIONS,
  SIMULATION_RUN_EVENT_TYPES,
  TraceDataPendingError,
  type EvaluatorAttachment,
  type RunScenarioEvaluationsDeps,
  type SimulationProcessingEvent,
  type SimulationRunFinishedEventData,
} from "@langwatch/scenario-contract";
import { getSuiteSetId } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Span } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

const logWarn = vi.hoisted(() => vi.fn());
const logDebug = vi.hoisted(() => vi.fn());
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observability>()),
  createLogger: () => ({ info: vi.fn(), warn: logWarn, error: vi.fn(), debug: logDebug }),
}));

import { GradingViewUnresolvedError } from "../../services/scenario-grading-spans.service.ts";
import { createGradeRunHandler, gradeRunIntentSchema } from "../scenario-evaluations.intent.ts";
import {
  finishedRunViewOf,
  handleRunFinishedForGrading,
  INITIAL_SCENARIO_EVALUATIONS_STATE,
} from "../scenario-evaluations.process.ts";

const projectId = "project-1";

type EvaluatorWithFields = NonNullable<
  ReturnType<
    Awaited<ReturnType<RunScenarioEvaluationsDeps["suites"]["getAttachedEvaluators"]>>["get"]
  >
>;
type SingleEvaluationResult = Awaited<ReturnType<RunScenarioEvaluationsDeps["runEvaluation"]>>;

const conversationAttachment: EvaluatorAttachment = {
  id: "att-1",
  evaluatorId: "eval-exact",
  required: true,
  mappings: {
    output: { type: "source", sourceId: "conversation", path: ["last_agent_message"] },
  },
};

const toolAttachment: EvaluatorAttachment = {
  id: "att-tool",
  evaluatorId: "eval-exact",
  required: true,
  mappings: {
    output: { type: "source", sourceId: "trace", path: ["tool_calls", "run_sql", "input"] },
  },
};

const spansAttachment: EvaluatorAttachment = {
  id: "att-spans",
  evaluatorId: "eval-exact",
  required: true,
  mappings: { output: { type: "source", sourceId: "trace", path: ["spans"] } },
};

const readSpan = {
  span_id: "span-1",
  parent_id: null,
  trace_id: "trace-1",
  type: "span",
  name: "agent",
  input: null,
  output: null,
  error: null,
  timestamps: { started_at: 1_000, finished_at: 2_000, first_token_at: null },
  metrics: null,
  params: null,
} as Span;

const savedEvaluator: EvaluatorWithFields = {
  id: "eval-exact",
  projectId,
  name: "Exact match",
  slug: "exact-match",
  type: "evaluator",
  config: { evaluatorType: "langevals/exact_match", settings: {} },
  workflowId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  fields: [{ identifier: "output", type: "str" }],
  outputFields: [],
};

function finishedEvent(
  data: Partial<SimulationRunFinishedEventData> = {},
): SimulationProcessingEvent {
  return {
    id: "evt-1",
    aggregateId: "run-1",
    aggregateType: "simulation_run",
    tenantId: createTenantId(projectId),
    createdAt: 5_000,
    occurredAt: 5_000,
    version: SIMULATION_EVENT_VERSIONS.FINISHED,
    type: SIMULATION_RUN_EVENT_TYPES.FINISHED,
    data: {
      scenarioRunId: "run-1",
      scenarioId: "scenario-1",
      scenarioSetId: getSuiteSetId("plan-1"),
      traceIds: ["trace-1"],
      results: { verdict: "success", metCriteria: [], unmetCriteria: [] },
      ...data,
    },
  };
}

const context = {
  at: 5_000,
  now: 5_000,
  key: "run-1",
  projectId,
  intent: buildIntentAccessor({
    grade: { schema: gradeRunIntentSchema, run: async () => {} },
  }),
};

function finish(event: SimulationProcessingEvent, state = INITIAL_SCENARIO_EVALUATIONS_STATE) {
  return handleRunFinishedForGrading(state, finishedRunViewOf(event), context);
}

describe("the scenario evaluations process", () => {
  describe("when a run finishes with evaluators pinned", () => {
    /** @scenario "A finished run with attached evaluators is graded on the platform" */
    /** @scenario "The grading job is queued with the run's ids, not its attachments" */
    it("queues the run's grading once, carrying ids only", () => {
      const evolution = finish(
        finishedEvent({
          evaluators: {
            suiteId: "suite-1",
            planId: "plan-1",
            attachments: [conversationAttachment],
          },
        }),
      );

      expect(evolution.intents?.map((intent) => intent.payload)).toEqual([
        { tenantId: projectId, scenarioRunId: "run-1", scenarioId: "scenario-1", planId: "plan-1" },
      ]);
    });

    it("queues nothing again when the finished event is redelivered", () => {
      const event = finishedEvent();
      const first = finish(event);

      expect(finish(event, first.state).intents ?? []).toEqual([]);
    });

    /** @scenario "The grading process keeps no field values or definitions of the run" */
    it("keeps nothing of the conversation or the evaluator settings", () => {
      expect(Object.keys(finishedRunViewOf(finishedEvent()))).toEqual([
        "scenarioId",
        "scenarioSetId",
        "status",
        "hasOwnEvaluations",
        "attachmentCount",
      ]);
    });
  });

  describe("when a run finishes with no evaluators pinned", () => {
    it("queues its grading, which reads them when it runs", () => {
      expect(finish(finishedEvent()).intents).toHaveLength(1);
    });
  });

  describe("when a run's results already carry evaluations", () => {
    /** @scenario "A run that carries its own evaluations is not evaluated again" */
    it("queues no grading", () => {
      const results = {
        verdict: "success" as const,
        metCriteria: [],
        unmetCriteria: [],
        evaluations: [],
      };

      expect(finish(finishedEvent({ results })).intents ?? []).toEqual([]);
    });
  });

  describe("when the run's suite and plan pinned no evaluator", () => {
    /** @scenario "A run whose suite and plan attach no evaluator queues no job" */
    it("queues no grading", () => {
      const evaluators = { suiteId: "suite-1", planId: "plan-1", attachments: [] };

      expect(finish(finishedEvent({ evaluators })).intents ?? []).toEqual([]);
    });
  });

  describe("when a run ended in an error", () => {
    /** @scenario "A run that ended in an error or a cancellation is not evaluated" */
    it("queues no grading", () => {
      expect(finish(finishedEvent({ status: "ERROR" })).intents ?? []).toEqual([]);
    });
  });
});

function gradingDeps({
  attachments,
  priorEvents,
}: {
  attachments: EvaluatorAttachment[];
  priorEvents: SimulationProcessingEvent[];
}) {
  const recorded: Parameters<RunScenarioEvaluationsDeps["recordEvaluations"]>[0][] = [];
  const attachmentReads: unknown[] = [];
  const result: SingleEvaluationResult = { status: "processed", passed: true, score: 1 };
  const evaluations = createApiFixture<RunScenarioEvaluationsDeps>({
    scenarios: {
      getById: async () => ({
        id: "scenario-1",
        situation: "A customer asks for a refund count",
        criteria: ["The agent answers"],
        fields: {},
        testSuiteId: "suite-1",
      }),
    },
    suites: {
      getRunAttachments: async (params) => {
        attachmentReads.push(params);
        return attachments;
      },
      getAttachedEvaluators: async () => new Map([[savedEvaluator.id, savedEvaluator]]),
    },
    runs: {
      getRunState: async () => ({
        messages: [{ role: "assistant", content: "SELECT 1" }],
        traceIds: ["trace-1"],
      }),
    },
    spans: { getSpansByTraceId: async () => [] },
    runEvaluation: async () => result,
    reportEvaluation: async () => {},
    recordEvaluations: async (data) => {
      recorded.push(data);
    },
  });
  return {
    recorded,
    attachmentReads,
    deps: {
      evaluations,
      loadPriorEvents: async () => priorEvents,
      spansFor: async () => evaluations.spans,
    },
  };
}

const intent = {
  tenantId: projectId,
  scenarioRunId: "run-1",
  scenarioId: "scenario-1",
  planId: "plan-1",
};

function attempt(number: number): IntentContext {
  return {
    processName: "scenario_evaluations",
    projectId,
    processKey: "run-1",
    tenantId: projectId,
    messageKey: "grade",
    attempt: number,
  };
}

describe("grading a finished run", () => {
  describe("when its finished event pinned the evaluators", () => {
    /** @scenario "A finished run with attached evaluators is graded on the platform" */
    it("grades against them and records one result per evaluator", async () => {
      const pinned = {
        suiteId: "suite-1",
        planId: "plan-1",
        attachments: [conversationAttachment],
      };
      const { deps, recorded, attachmentReads } = gradingDeps({
        attachments: [],
        priorEvents: [finishedEvent({ evaluators: pinned })],
      });

      await createGradeRunHandler(deps)(intent, attempt(1));

      expect(attachmentReads).toEqual([]);
      expect(recorded[0]?.evaluations).toEqual([
        expect.objectContaining({ evaluatorId: "eval-exact", status: "passed" }),
      ]);
    });
  });

  describe("when the run's messages were reported with an API key", () => {
    /** @scenario "Grading a run reported with an API key reads its traces as that key sees them" */
    it("reads the run's spans through that key's view", async () => {
      logWarn.mockClear();
      const pinned = {
        suiteId: "suite-1",
        planId: "plan-1",
        attachments: [spansAttachment],
      };
      const reportedSnapshot: SimulationProcessingEvent = {
        id: "evt-0",
        aggregateId: "run-1",
        aggregateType: "simulation_run",
        tenantId: createTenantId(projectId),
        createdAt: 4_000,
        occurredAt: 4_000,
        type: SIMULATION_RUN_EVENT_TYPES.MESSAGE_SNAPSHOT,
        version: SIMULATION_EVENT_VERSIONS.MESSAGE_SNAPSHOT,
        data: {
          scenarioRunId: "run-1",
          messages: [],
          traceIds: ["trace-1"],
          reportedBy: { type: "apiKey", id: "key-1" },
        },
      };
      const { deps } = gradingDeps({
        attachments: [],
        priorEvents: [reportedSnapshot, finishedEvent({ evaluators: pinned })],
      });
      const readers: unknown[] = [];

      await createGradeRunHandler({
        ...deps,
        spansFor: async (params) => {
          readers.push(params);
          return { getSpansByTraceId: async () => [readSpan] };
        },
      })(intent, attempt(1));

      expect(readers).toEqual([
        {
          projectId,
          reader: {
            kind: "reporter",
            reporter: { type: "apiKey", id: "key-1" },
            traceIds: ["trace-1"],
          },
        },
      ]);
      expect(logWarn).not.toHaveBeenCalled();
    });
  });

  describe("when the run's reporter is not known", () => {
    /** @scenario "Grading a run whose reporter is not known reads its traces as the public" */
    it("warns once with the run and the reason, and reads as the public", async () => {
      logWarn.mockClear();
      const pinned = {
        suiteId: "suite-1",
        planId: "plan-1",
        attachments: [spansAttachment],
      };
      const { deps } = gradingDeps({
        attachments: [],
        priorEvents: [finishedEvent({ evaluators: pinned })],
      });
      const readers: unknown[] = [];

      await createGradeRunHandler({
        ...deps,
        spansFor: async (params) => {
          readers.push(params);
          return { getSpansByTraceId: async () => [readSpan] };
        },
      })(intent, attempt(1));

      expect(readers).toEqual([
        { projectId, reader: { kind: "public", reason: "no reporter recorded" } },
      ]);
      expect(logWarn).toHaveBeenCalledOnce();
      expect(logWarn).toHaveBeenCalledWith(
        { tenantId: projectId, scenarioRunId: "run-1", reason: "no reporter recorded" },
        expect.any(String),
      );
    });

    /** @scenario "Grading a run whose reporter is not known reads its traces as the public" */
    it("logs a retry's fallback at debug, not warn", async () => {
      logWarn.mockClear();
      logDebug.mockClear();
      const pinned = {
        suiteId: "suite-1",
        planId: "plan-1",
        attachments: [conversationAttachment],
      };
      const { deps } = gradingDeps({
        attachments: [],
        priorEvents: [finishedEvent({ evaluators: pinned })],
      });

      await createGradeRunHandler(deps)(intent, attempt(2));

      expect(logWarn).not.toHaveBeenCalled();
      expect(logDebug).toHaveBeenCalledWith(
        { tenantId: projectId, scenarioRunId: "run-1", reason: "no reporter recorded" },
        expect.any(String),
      );
    });
  });

  describe("when its finished event pinned none", () => {
    it("reads what the suite and plan attach now", async () => {
      const { deps, recorded, attachmentReads } = gradingDeps({
        attachments: [conversationAttachment],
        priorEvents: [finishedEvent()],
      });

      await createGradeRunHandler(deps)(intent, attempt(1));

      expect(attachmentReads).toEqual([{ projectId, suiteId: "suite-1", planId: "plan-1" }]);
      expect(recorded).toHaveLength(1);
    });

    it("records nothing when nothing is attached", async () => {
      const { deps, recorded } = gradingDeps({ attachments: [], priorEvents: [finishedEvent()] });

      await createGradeRunHandler(deps)(intent, attempt(1));

      expect(recorded).toEqual([]);
    });
  });

  describe("when the run's spans have not arrived", () => {
    const pinned = { suiteId: "suite-1", planId: "plan-1", attachments: [toolAttachment] };

    /** @scenario "Trace data that has not arrived yet is retried with a growing delay" */
    it("throws for the outbox to retry and records nothing before the last attempt", async () => {
      const { deps, recorded } = gradingDeps({
        attachments: [],
        priorEvents: [finishedEvent({ evaluators: pinned })],
      });

      await expect(createGradeRunHandler(deps)(intent, attempt(1))).rejects.toBeInstanceOf(
        TraceDataPendingError,
      );
      expect(recorded).toEqual([]);
    });

    /** @scenario "Trace data that has not arrived yet is retried with a growing delay" */
    it("records a failed result on the last attempt", async () => {
      const { deps, recorded } = gradingDeps({
        attachments: [],
        priorEvents: [finishedEvent({ evaluators: pinned })],
      });

      await createGradeRunHandler(deps)(intent, attempt(SCENARIO_EVALUATIONS_JOB.MAX_ATTEMPTS));

      expect(recorded[0]?.evaluations).toEqual([expect.objectContaining({ status: "failed" })]);
    });
  });

  describe("when the reporter's privacy policy cannot be resolved", () => {
    const unresolvedDeps = (attachments: EvaluatorAttachment[]) => {
      const graded = gradingDeps({
        attachments: [],
        priorEvents: [
          finishedEvent({ evaluators: { suiteId: "suite-1", planId: "plan-1", attachments } }),
        ],
      });
      const viewReads: unknown[] = [];
      const deps = {
        ...graded.deps,
        spansFor: async (params: unknown) => {
          viewReads.push(params);
          throw new GradingViewUnresolvedError({ projectId });
        },
      };
      return { deps, recorded: graded.recorded, viewReads };
    };

    /** @scenario "Grading waits while the reporter's privacy policy cannot be resolved" */
    it("throws for the outbox to retry and records nothing before the last attempt", async () => {
      const { deps, recorded } = unresolvedDeps([toolAttachment]);

      await expect(createGradeRunHandler(deps)(intent, attempt(1))).rejects.toBeInstanceOf(
        GradingViewUnresolvedError,
      );
      expect(recorded).toEqual([]);
    });

    /** @scenario "Grading waits while the reporter's privacy policy cannot be resolved" */
    it("records a failed result for each evaluator on the last attempt", async () => {
      const { deps, recorded } = unresolvedDeps([toolAttachment, spansAttachment]);

      await createGradeRunHandler(deps)(intent, attempt(SCENARIO_EVALUATIONS_JOB.MAX_ATTEMPTS));

      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.evaluations).toEqual([
        expect.objectContaining({
          evaluatorId: "eval-exact",
          status: "failed",
          details: expect.stringContaining("privacy policy"),
        }),
        expect.objectContaining({ evaluatorId: "eval-exact", status: "failed" }),
      ]);
    });

    /** @scenario "An evaluator that does not read the trace is graded while the privacy policy cannot be resolved" */
    it("grades an evaluator that does not read the trace without resolving the view", async () => {
      const { deps, recorded, viewReads } = unresolvedDeps([conversationAttachment]);

      await createGradeRunHandler(deps)(intent, attempt(1));

      expect(viewReads).toEqual([]);
      expect(recorded[0]?.evaluations).toEqual([
        expect.objectContaining({ evaluatorId: "eval-exact", status: "passed" }),
      ]);
    });
  });
});
