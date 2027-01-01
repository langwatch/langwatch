import { LwqlQueryEditorToken, type LwqlQueryEditorProps } from "@langwatch/analytics-client";
/**
 * @vitest-environment jsdom
 *
 * How to judge, Test it, Save, the edit screen and its versions, over an API fixture that keeps
 * what was written and parses the statements these tests use with the real match plan.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 * @see modules/monitor/specs/monitor-dependent-evaluations.feature
 * @see modules/monitor/specs/online-evaluation-editor-pii.feature
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import {
  UiHostServicesContextProvider,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { PII_CHECKS_MAXIMUM_MAIL } from "@langwatch/evaluation-contract";
import {
  applicationTrafficConditionOf,
  EvaluatorExampleCorrectionGoneError,
} from "@langwatch/evaluator-contract";
import {
  OnlineEvaluationFollowUpActionsToken,
  type OnlineEvaluationFollowUpActionsProps,
} from "@langwatch/monitor-client";
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { toZonedDateTime } from "@langwatch/time";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import {
  FakeMonitorHost,
  MONITOR_TEST_LENDERS,
  langyAsks,
  renderWithMonitorHost,
} from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { reread, useReread } from "./reread.fixture.ts";

type PlanInput = Parameters<typeof deriveMonitorMatchPlan>[0];

const CHANNEL_CONDITION = "Attributes['metadata.channel'] = 'web'";
const AFTER_TASK_RESOLVED =
  "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task' AND Label = 'unresolved')";

/** Task resolved scored low, a read the words cannot draw as an evaluation condition. */
const TASK_SCORED_LOW =
  "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task' AND Score < 0.5)";

/** Traces Task resolved never judged: a read of its results that does not wait for one. */
const TASK_NEVER_JUDGED =
  "TraceId NOT IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task')";

/** A TraceId IN or NOT IN on the results of monitor_task, with the conditions after its id. */
function onTaskResolved(name: "in" | "notIn", ...rest: { text: string; expression: unknown }[]) {
  return {
    kind: "call" as const,
    name,
    arguments: [
      { kind: "column" as const, name: "TraceId" },
      {
        kind: "subquery" as const,
        view: "evaluations",
        columns: ["TraceId"],
        conditions: [
          {
            text: "EvaluatorId = 'monitor_task'",
            expression: {
              kind: "call" as const,
              name: "equals",
              arguments: [
                { kind: "column" as const, name: "EvaluatorId" },
                { kind: "literal" as const, value: "monitor_task" },
              ],
            },
          },
          ...rest,
        ],
      },
    ],
  } as PlanInput["conditions"][number]["expression"];
}

/** The condition on Task resolved's label, as the describe parse draws it. */
const AFTER_TASK_RESOLVED_EXPRESSION = {
  kind: "call" as const,
  name: "in",
  arguments: [
    { kind: "column" as const, name: "TraceId" },
    {
      kind: "subquery" as const,
      view: "evaluations",
      columns: ["TraceId"],
      conditions: [
        {
          text: "EvaluatorId = 'monitor_task'",
          expression: {
            kind: "call" as const,
            name: "equals",
            arguments: [
              { kind: "column" as const, name: "EvaluatorId" },
              { kind: "literal" as const, value: "monitor_task" },
            ],
          },
        },
        {
          text: "Label = 'unresolved'",
          expression: {
            kind: "call" as const,
            name: "equals",
            arguments: [
              { kind: "column" as const, name: "Label" },
              { kind: "literal" as const, value: "unresolved" },
            ],
          },
        },
      ],
    },
  ],
};

/** A statement with no condition, the one a new evaluation starts from, and a filtered one. */
const UNFILTERED =
  "SELECT TraceId,\n  CapturedInput AS input,\n  CapturedOutput AS output\nFROM traces";
const LIVE_APPLICATION = applicationTrafficConditionOf("trace");
const START = `${UNFILTERED}\nWHERE ${LIVE_APPLICATION}`;
const FILTERED = `SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE ${CHANNEL_CONDITION}`;

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  evaluatorIds: 0,
  monitorCreateFailures: 0,
  assignLabelFailures: 0,
  /** The judge a created evaluator is answered with; absent as it was sent. */
  createdEngine: undefined as unknown,
  /** Procedures whose next call fails, once each. */
  failNext: [] as string[],
  /** What such a call fails with, in place of a plain error. */
  failure: undefined as Error | undefined,
  /** The corrections Add from reviews lists. */
  corrections: [] as unknown[],
  test: { kind: "answer" } as
    | { kind: "answer"; result?: unknown }
    | { kind: "fail"; message: string },
  preview: undefined as unknown,
  previewFails: false,
  hasImages: false,
  allowance: undefined as unknown,
  hasUnsavedChanges: (): boolean => false,
  previewRetries: 0,
  previewed: [] as unknown[],
  decision: { kind: "ready", own: [] as { value: string; label: string }[], hosted: true } as
    | { kind: "ready"; own: { value: string; label: string }[]; hosted: boolean }
    | { kind: "fail" },
  /** The project's model providers, or a failed read of them. */
  providers: [{ provider: "openai", enabled: true }] as
    | { provider: string; enabled: boolean }[]
    | "fail",
  saved: { kind: "none" } as
    | { kind: "none" }
    | { kind: "loading" }
    | { kind: "fail"; code?: string }
    | { kind: "found"; monitor: unknown },
  /** The project's gateway guardrails. */
  guardrails: [] as unknown[],
  versions: { versions: [] as unknown[], labels: [] as unknown[], availableLabels: [] as string[] },
  /** Whether the versions are being read again, with the ones above still shown. */
  isReadingVersions: false,
  estimated: [] as unknown[],
  /** How each estimate was sent: a long draft asks to go in a request's body. */
  estimateContexts: [] as unknown[],
  estimate: undefined as unknown,
  refetched: [] as string[],
  projectMonitors: [] as unknown[],
  isProjectMonitorsFailed: false,
  monitorCreateRefusal: undefined as unknown,
  monitorUpdateRefusal: undefined as unknown,
  /** Statements describe has not answered yet. */
  describePendingFor: undefined as string | undefined,
  /** Statements describe refuses. */
  describeRefusedFor: undefined as string | undefined,
  /** Holds each test call until its trace is released, when set. */
  heldTests: undefined as Map<string, () => void> | undefined,
  describeRefusedAt: undefined as { line: number; column: number } | undefined,
  /** The list's summaries the edit screen reads the prompt cache share from. */
  promptCacheShares: {} as Record<string, number | null>,
  summariesAsked: 0,
  /** The project's PII redaction level, or "fail" when the read fails. */
  piiLevel: "DISABLED" as "DISABLED" | "ESSENTIAL" | "STRICT" | "fail",
  /** Why the PII model cannot run here, as the evaluator catalogue says it. */
  piiTerms: { kind: "charged", pausedUntil: null } as {
    kind: string;
    monthlyMaximumNanoUsd?: number | null;
    pausedUntil: number | null;
  },
  piiUnavailable: undefined as
    | {
        reason: string;
        howToEnable: string;
        upgrade?: boolean;
        link?: { label: string; href: string };
      }
    | undefined,
  turnOnRefusal: undefined as unknown,
  invalidated: [] as string[],
  allowanceReads: [] as { input: unknown; filters: unknown }[],
  /** Holds the project's default model back, as a slow read does. */
  isDefaultModelPending: false,
  /** What the project's default model setting names. */
  defaultModel: null as { model: string } | null,
  listReads: [] as { filters: unknown }[],
  listReadFails: false,
}));

/** Fails a procedure the test listed in `failNext`, once. */
const throwWhenFailing = vi.hoisted(() => (procedure: string) => {
  if (!store.failNext.includes(procedure)) return;
  store.failNext = store.failNext.filter((failing) => failing !== procedure);
  throw store.failure ?? new Error("write_failed");
});

/** The selections between SELECT and FROM. */
function selectionsOf(select: string): PlanInput["selections"] {
  return select
    .replace(/^\s*SELECT\s+/i, "")
    .split(",")
    .map((text) => text.trim())
    .map((text) => ({ text, alias: /\s+AS\s+(\w+)$/i.exec(text)?.[1] ?? null, appFunction: null }));
}

/** The conditions describe draws for the WHERE these tests write. */
function conditionsOf(where: string | undefined) {
  if (where === LIVE_APPLICATION) {
    return [{ text: LIVE_APPLICATION, expression: { kind: "column" as const, name: where } }];
  }
  if (where === AFTER_TASK_RESOLVED) {
    return [{ text: AFTER_TASK_RESOLVED, expression: AFTER_TASK_RESOLVED_EXPRESSION }];
  }
  if (where === TASK_SCORED_LOW) {
    const scoredLow = {
      text: "Score < 0.5",
      expression: {
        kind: "call" as const,
        name: "less",
        arguments: [
          { kind: "column" as const, name: "Score" },
          { kind: "literal" as const, value: 0.5 },
        ],
      },
    };
    return [{ text: TASK_SCORED_LOW, expression: onTaskResolved("in", scoredLow) }];
  }
  if (where === TASK_NEVER_JUDGED) {
    return [{ text: TASK_NEVER_JUDGED, expression: onTaskResolved("notIn") }];
  }
  if (where !== CHANNEL_CONDITION) return [];
  return [
    {
      text: CHANNEL_CONDITION,
      expression: {
        kind: "call" as const,
        name: "equals",
        arguments: [
          {
            kind: "call" as const,
            name: "arrayElement",
            arguments: [
              { kind: "column" as const, name: "Attributes" },
              { kind: "literal" as const, value: "metadata.channel" },
            ],
          },
          { kind: "literal" as const, value: "web" },
        ],
      },
    },
  ];
}

/** Describe as the server answers the statements these tests write. */
/** What describe answers a statement: nothing yet, a refusal, or the parse of it. */
function describeAnswerOf(query: string): { pending: true } | { pending: false; data: unknown } {
  const pending = store.describePendingFor;
  if (pending !== undefined && query.includes(pending)) return { pending: true };
  const refused = store.describeRefusedFor;
  if (refused !== undefined && query.includes(refused)) {
    return {
      pending: false,
      data: {
        valid: false,
        issues: [
          {
            field: "query",
            code: "query_unknown",
            message: "Unknown column.",
            ...(store.describeRefusedAt ? { at: store.describeRefusedAt } : {}),
          },
        ],
      },
    };
  }
  return { pending: false, data: describeStatement(query) };
}

function describeStatement(query: string) {
  const [select = "", rest = ""] = query.split(/\sFROM\s+traces\b/i);
  const where = /^\s*WHERE\s+([\s\S]*)$/i.exec(rest)?.[1]?.trim();
  const conditions = conditionsOf(where);
  const selections = selectionsOf(select);
  const outputsTraceId = selections.some(
    ({ text, alias }) => alias === "TraceId" || (alias === null && /^(TraceId|\*)$/.test(text)),
  );
  return {
    valid: true as const,
    matchPlan: deriveMonitorMatchPlan({
      level: "trace",
      conditions,
      selections,
      endRule: null,
      endConditions: [],
    }),
    deterministicIssues: outputsTraceId ? [] : [TRACE_ID_MISSING],
  };
}

/** What the parse answers a deterministic check would refuse in a query with no TraceId. */
const TRACE_ID_MISSING = {
  field: "query" as const,
  code: "query_trace_id_missing",
  message: "Select TraceId as its own column: each run finds its matches by it.",
};

function wrote(procedure: string): Record<string, unknown>[] {
  return store.writes.filter((write) => write.procedure === procedure).map((write) => write.input);
}

/** A read as react-query answers it. */
function answeredRead(data: unknown, isError = false) {
  return { data, isLoading: false, isFetching: false, isError, error: null, refetch: () => {} };
}

/** A test call's answer, narrowed to the traces it named, once its trace is released. */
async function answerTest(input: Record<string, unknown>): Promise<unknown> {
  const only = input.traceIds as string[] | undefined;
  const held = store.heldTests;
  if (held) await new Promise<void>((resolve) => held.set(only?.[0] ?? "", resolve));
  if (store.test.kind === "fail") throw new Error(store.test.message);
  const result = store.test.result as { traces: { traceId: string }[] };
  if (!only) return result;
  return { ...result, traces: result.traces.filter(({ traceId }) => only.includes(traceId)) };
}

/** The evaluator catalogue as the PII body reads it: whether the PII model runs here. */
function piiCatalogueRead(_input: unknown, options: { enabled: boolean }) {
  if (!options.enabled) return answeredRead(undefined);
  const entry = store.piiUnavailable ? { unavailable: store.piiUnavailable } : {};
  return answeredRead({ "presidio/pii_detection": entry });
}

/** Data privacy's PII redaction level and the action that turns it on. */
function dataPrivacyFixture() {
  return createApiFixture(
    {
      getPiiRedactionLevel: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => {
          if (!options.enabled) return answeredRead(undefined);
          if (store.piiLevel === "fail") return answeredRead(undefined, true);
          return answeredRead({ level: store.piiLevel });
        },
      },
      turnOnPiiRedaction: {
        useMutation: () => ({
          isPending: false,
          mutate: (
            input: Record<string, unknown>,
            handlers: { onSuccess: () => void; onError: (error: unknown) => void },
          ) => {
            store.writes.push({ procedure: "dataPrivacy.turnOnPiiRedaction", input });
            if (store.turnOnRefusal === undefined) handlers.onSuccess();
            else handlers.onError(store.turnOnRefusal);
          },
        }),
      },
    } as never,
    "monitorApi.dataPrivacy",
  );
}

/** One dataset whose columns match none of the query's variables. */
vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: createApiFixture(
    {
      dataset: createApiFixture(
        {
          getAll: {
            useQuery: () => ({
              data: [{ id: "dataset_1", name: "Support QA", columnTypes: [{ name: "question" }] }],
              isLoading: false,
              isError: false,
              refetch: () => Promise.resolve(),
            }),
          },
        } as never,
        "datasetClient.dataset",
      ),
    } as never,
    "datasetClient",
  ),
}));

/** What the image check reads, which the preview refuses without a variable; else undefined. */
function imagesAnswerOf(query: string): { traces: { traceId: string }[] } | undefined {
  if (!query.includes("media_refs")) return undefined;
  const isRead = store.hasImages && /TraceId, .+ AS \w+ FROM/.test(query);
  return { traces: isRead ? [{ traceId: "trace_1" }] : [] };
}

/** The list's cache read again after a save, which can fail. */
async function readListAgain(_input: unknown, filters: unknown): Promise<void> {
  store.listReads.push({ filters });
  if (store.listReadFails) throw new Error("offline");
}

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: {
    gatewayGuardrails: { list: { useQuery: () => ({ data: store.guardrails }) } },
  },
}));

vi.mock("../../../behavior/monitor-api.ts", () => {
  const invalidate = { invalidate: () => Promise.resolve() };
  const mutation = (procedure: string, answer: (input: Record<string, unknown>) => unknown) => ({
    useMutation: () => ({
      mutateAsync: async (input: Record<string, unknown>) => {
        store.writes.push({ procedure, input });
        throwWhenFailing(procedure);
        return answer(input);
      },
    }),
  });
  const answered = (data: unknown) => ({
    data,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: () => Promise.resolve(),
  });
  const UNREAD = { ...answered(undefined), isLoading: true };
  /** An unanswered read whose refetch is recorded: react-query runs one even while disabled. */
  const refetching = (procedure: string) => ({
    ...answered(undefined),
    refetch: () => {
      store.refetched.push(procedure);
      return Promise.resolve();
    },
  });
  return {
    monitorApi: createApiFixture<MonitorApiMap & { useUtils: unknown }>(
      {
        useUtils: (() => ({
          monitors: {
            getAllForProject: { invalidate: readListAgain },
            getById: invalidate,
            getPiiCheckTerms: { ...invalidate, setData: () => {} },
          },
          evaluations: {
            availableEvaluators: {
              invalidate: () => {
                store.invalidated.push("evaluations.availableEvaluators");
                return Promise.resolve();
              },
            },
          },
          evaluators: {
            listVersions: {
              ...invalidate,
              fetch: async () => {
                throwWhenFailing("evaluators.listVersions");
                return store.versions;
              },
            },
            getAll: invalidate,
            getCreationAllowance: {
              invalidate: (input: unknown, filters: unknown) => {
                store.allowanceReads.push({ input, filters });
                return Promise.resolve();
              },
            },
          },
          evaluationReviews: { getCorrections: invalidate },
          dataPrivacy: Object.fromEntries(
            ["getPiiRedactionLevel", "getSnapshot", "getOrganizationSnapshot"].map((read) => [
              read,
              {
                invalidate: () => {
                  store.invalidated.push(`dataPrivacy.${read}`);
                  return Promise.resolve();
                },
              },
            ]),
          ),
        })) as never,
        dataPrivacy: dataPrivacyFixture() as never,
        plan: { getActivePlan: { useQuery: () => answeredRead({ type: "FREE" }) } } as never,
        currency: {
          billedCurrency: { useQuery: () => answeredRead(undefined) },
          detectCurrency: { useQuery: () => answeredRead({ currency: "USD" }) },
        } as never,
        monitors: createApiFixture(
          {
            getAllForProject: {
              useQuery: (_input: unknown, options: { enabled: boolean }) =>
                store.isProjectMonitorsFailed
                  ? { ...refetching("monitors.getAllForProject"), isError: true }
                  : answered(options.enabled ? store.projectMonitors : undefined),
            },
            rewriteQuery: { useMutation: () => ({ isPending: false, isError: false }) },
            describeQuery: {
              useQuery: (input: { query: string }, options: { enabled: boolean }) => {
                if (!options.enabled) return answered(undefined);
                const answer = describeAnswerOf(input.query);
                return answer.pending
                  ? { ...answered(undefined), isFetching: true }
                  : answered(answer.data);
              },
            },
            getById: {
              useQuery: () => {
                useReread();
                if (store.saved.kind === "loading") return UNREAD;
                if (store.saved.kind === "fail") {
                  return {
                    ...answered(undefined),
                    isError: true,
                    error: { data: { code: store.saved.code ?? "INTERNAL_SERVER_ERROR" } },
                  };
                }
                return answered(store.saved.kind === "found" ? store.saved.monitor : undefined);
              },
            },
            getPiiCheckTerms: {
              useQuery: () => answeredRead(store.piiTerms),
            },
            acceptPiiChecksPrice: mutation("monitors.acceptPiiChecksPrice", () => ({
              success: true,
            })),
            create: mutation("monitors.create", () => {
              if (store.monitorCreateRefusal !== undefined) throw store.monitorCreateRefusal;
              if (store.monitorCreateFailures > 0) {
                store.monitorCreateFailures -= 1;
                throw new Error("monitor_write_failed");
              }
              return { id: "monitor_new" };
            }),
            update: mutation("monitors.update", (input) => {
              if (store.monitorUpdateRefusal !== undefined) throw store.monitorUpdateRefusal;
              return { id: input.id };
            }),
          } as never,
          "monitorApi.monitors",
        ),
        user: {
          getDismissedTours: {
            useQuery: () => ({ data: { tours: ["online_evaluation_editor"] } }),
          },
          dismissTour: { useMutation: () => ({}) },
        } as never,
        evaluators: createApiFixture(
          {
            create: mutation("evaluators.create", () => {
              store.evaluatorIds += 1;
              return { id: `evaluator_${store.evaluatorIds}`, engine: store.createdEngine };
            }),
            checkUpdate: mutation("evaluators.checkUpdate", () => undefined),
            update: mutation("evaluators.update", () => ({ id: "evaluator_saved", version: 3 })),
            assignLabel: mutation("evaluators.assignLabel", () => {
              if (store.assignLabelFailures > 0) {
                store.assignLabelFailures -= 1;
                throw new Error("label move refused");
              }
              return {};
            }),
            getCreationAllowance: { useQuery: () => answered(store.allowance) },
            listVersions: {
              useQuery: () => ({
                ...answered(store.versions),
                isFetching: store.isReadingVersions,
              }),
            },
            getAll: {
              useQuery: () =>
                answered([{ id: "evaluator_safety", name: "Unsafe content", type: "code" }]),
            },
          } as never,
          "monitorApi.evaluators",
        ),
        evaluationReviews: createApiFixture(
          {
            getCorrections: {
              useQuery: () => answered({ examples: store.corrections, hasMore: false }),
            },
          } as never,
          "monitorApi.evaluationReviews",
        ),
        evaluations: createApiFixture(
          {
            availableEvaluators: { useQuery: piiCatalogueRead },
            listOnlineEvaluationSummaries: {
              useQuery: (_input: unknown, options: { enabled: boolean }) => {
                if (!options.enabled) return answered(undefined);
                store.summariesAsked += 1;
                return answered({
                  evaluations: Object.entries(store.promptCacheShares).map(
                    ([monitorId, promptCacheShare]) => ({ monitorId, promptCacheShare }),
                  ),
                });
              },
            },
            estimateOnlineEvaluationCost: {
              useQuery: (
                input: unknown,
                options: { enabled: boolean; trpc?: { context?: unknown } },
              ) => {
                if (!options.enabled) return answered(undefined);
                store.estimated.push(input);
                store.estimateContexts.push(options.trpc?.context);
                return answered(store.estimate);
              },
            },
            testEvaluator: { useMutation: () => ({}) },
            generateOnlineEvaluationSampleRows: { useMutation: () => ({}) },
            testOnlineEvaluation: mutation("evaluations.testOnlineEvaluation", answerTest),
            backtestOnlineEvaluation: mutation("evaluations.backtestOnlineEvaluation", () => ({
              rows: [],
              rowCount: 0,
              agreement: { matched: 0, compared: 0 },
              totalCostUsd: 0,
              hasLateCosts: false,
            })),
            previewOnlineEvaluationTest: {
              useQuery: (input: unknown, options: { enabled: boolean }) => {
                if (!options.enabled) return answered(undefined);
                const images = imagesAnswerOf((input as { query: string }).query);
                if (images) return answered(images);
                store.previewed.push(input);
                if (store.previewFails) {
                  return {
                    ...answered(undefined),
                    isError: true,
                    refetch: () => {
                      store.previewRetries += 1;
                      return Promise.resolve();
                    },
                  };
                }
                return answered(store.preview);
              },
            },
          } as never,
          "monitorApi.evaluations",
        ),
        modelProvider: {
          listDecisionModelsForProject: {
            useQuery: () =>
              store.decision.kind === "fail"
                ? { ...refetching("modelProvider.listDecisionModelsForProject"), isError: true }
                : answered(store.decision.own),
          },
          getResolvedDefault: {
            useQuery: () => answered(store.isDefaultModelPending ? undefined : store.defaultModel),
          },
          listAllForProjectForFrontend: {
            useQuery: () => ({
              ...refetching("modelProvider.listAllForProjectForFrontend"),
              data: store.providers,
              isError: store.providers === "fail",
            }),
          },
        } as never,
        instantEval: {
          access: {
            useQuery: () =>
              store.decision.kind === "fail"
                ? { ...refetching("instantEval.access"), isError: true }
                : answered({ hostedReleased: store.decision.hosted }),
          },
        } as never,
        traces: { getFieldNames: { useQuery: () => answered(undefined) } } as never,
      },
      "monitorApi",
    ),
  };
});

vi.mock("@langwatch/browser-host/unsaved-changes-guard", () => ({
  UnsavedChangesGuard: ({ hasUnsavedChanges }: { hasUnsavedChanges: () => boolean }) => {
    store.hasUnsavedChanges = hasUnsavedChanges;
    return null;
  },
}));

const TEST_RESULT = {
  window: { from: "2026-12-06T00:00:00Z", to: "2026-12-13T00:00:00Z" },
  traces: [
    {
      traceId: "trace_1",
      variables: { input: "Where is my order?", output: "It ships tomorrow." },
      status: "processed",
      passed: true,
      score: null,
      label: null,
      details: "The output answers the question.",
      costUsd: 0.0004,
    },
    {
      traceId: "trace_2",
      variables: { input: "Cancel my plan", output: "I can help with orders." },
      status: "processed",
      passed: false,
      score: null,
      label: null,
      details: "It does not cancel anything.",
      costUsd: 0.0004,
    },
  ],
  hasMore: true,
  totalCostUsd: 0.0008,
  hasLateCosts: false,
};

const SAVED_JUDGE = {
  id: "evaluator_saved",
  projectId: "proj-1",
  name: "Polite answers",
  type: "evaluator",
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "openai/gpt-5", prompt: "Is {{output}} polite?" },
  },
  engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] },
  workflowId: null,
};

/** A corrected result the judge learns from. */
const CORRECTED = {
  annotationId: "annotation_1",
  variables: { output: "Sure, whatever." },
  expected: { passed: false },
  note: "Dismissive.",
};

function savedMonitor(overrides: Record<string, unknown> = {}) {
  return {
    id: "monitor_1",
    name: "Polite answers",
    checkType: "langevals/llm_boolean",
    query: UNFILTERED,
    level: "trace",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_saved",
    evaluator: SAVED_JUDGE,
    preconditions: [],
    mappings: { mapping: { output: { source: "output" } }, expansions: [] },
    sample: 0.25,
    dailyCapUsd: 10,
    evaluatorLabel: null,
    ...overrides,
  };
}

const SAVED_CODE =
  'class Code:\n    def __call__(self, output: str = None):\n        return {"passed": True}\n';

/** A saved Code evaluation, whose evaluator is at version 1. */
function savedCodeMonitor() {
  return savedMonitor({
    checkType: "code/evaluator_saved",
    evaluatorLabel: "production",
    evaluator: {
      ...SAVED_JUDGE,
      type: "code",
      version: 1,
      config: { code: SAVED_CODE, inputs: [{ identifier: "output", type: "str" }] },
      engine: null,
    },
  });
}

beforeEach(() => {
  store.writes = [];
  store.evaluatorIds = 0;
  store.monitorCreateFailures = 0;
  store.assignLabelFailures = 0;
  store.createdEngine = undefined;
  store.failNext = [];
  store.failure = undefined;
  store.corrections = [];
  store.isReadingVersions = false;
  store.test = { kind: "answer", result: TEST_RESULT };
  store.preview = undefined;
  store.previewFails = false;
  store.hasImages = false;
  store.allowance = undefined;
  store.previewRetries = 0;
  store.previewed = [];
  store.decision = { kind: "ready", own: [], hosted: true };
  store.providers = [{ provider: "openai", enabled: true }];
  store.saved = { kind: "none" };
  store.versions = { versions: [], labels: [], availableLabels: [] };
  store.guardrails = [];
  store.estimated = [];
  store.estimateContexts = [];
  store.estimate = undefined;
  store.refetched = [];
  store.projectMonitors = [];
  store.isProjectMonitorsFailed = false;
  store.monitorCreateRefusal = undefined;
  store.monitorUpdateRefusal = undefined;
  store.promptCacheShares = {};
  store.describePendingFor = undefined;
  store.describeRefusedFor = undefined;
  store.heldTests = undefined;
  store.describeRefusedAt = undefined;
  store.summariesAsked = 0;
  store.piiLevel = "DISABLED";
  store.piiUnavailable = undefined;
  store.piiTerms = { kind: "charged", pausedUntil: null };
  store.turnOnRefusal = undefined;
  store.invalidated = [];
  store.allowanceReads = [];
  store.isDefaultModelPending = false;
  store.defaultModel = null;
  store.listReads = [];
  store.listReadFails = false;
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

const EDITOR_GRANTS = new Set([
  "evaluations:view",
  "evaluations:manage",
  "analytics:view",
  "cost:view",
  "evaluators:deploy",
]);
/** What Add from reviews needs beside them. */
const REVIEW_GRANTS = new Set([
  ...EDITOR_GRANTS,
  "evaluations:update",
  "traces:view",
  "annotations:view",
]);

function renderNew({
  grants = EDITOR_GRANTS,
  editorEnabled,
}: { grants?: ReadonlySet<string>; editorEnabled?: boolean } = {}) {
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants, editorEnabled }),
  );
}

function renderEdit({ grants = EDITOR_GRANTS }: { grants?: ReadonlySet<string> } = {}) {
  return renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({ params: { monitorId: "monitor_1" }, grants }),
  );
}

async function addFromReviews() {
  await user().click(await screen.findByTestId("add-from-reviews"));
  await user().click(await screen.findByRole("checkbox", { name: /whatever/ }));
  await user().click(screen.getByTestId("add-corrections"));
}

async function removeExample() {
  await user().click(await screen.findByRole("button", { name: /Remove example.*whatever/ }));
}

/** Goes back to the page from a save that failed. */
async function closeSaveDialog() {
  await waitFor(() => expect(screen.getByTestId("save-version")).toBeEnabled());
  await user().keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByTestId("save-version-dialog")).toBeNull());
}

async function pickEngine(kind: string) {
  const isQueryResult = kind === "query";
  await user().click(screen.getByTestId(`engine-${isQueryResult ? "exact_checks" : kind}`));
  if (!isQueryResult) return;
  await user().click(within(screen.getByTestId("exact-check-picker")).getByText("Query result"));
}

/**
 * Types the name, opening the field with Edit when the name shows as the title. Nothing is awaited
 * between the two: a field that loses focus closes again.
 */
async function name(text: string) {
  await screen.findByTestId(/^(edit-)?evaluation-name$/);
  const edit = screen.queryByTestId("edit-evaluation-name");
  if (edit) fireEvent.click(edit);
  fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: text } });
}

async function pickResultType(label: string) {
  await user().click(
    within(screen.getByTestId("judge-body")).getByText(label, { selector: "span" }),
  );
}

function answer(nameOf: string) {
  return within(screen.getByTestId(`answer-${nameOf}`)).getAllByRole("button")[0]!;
}

async function save() {
  await user().click(screen.getByTestId("save-evaluation"));
}

async function setPrompt(text: string) {
  fireEvent.change(await screen.findByTestId("judge-prompt"), { target: { value: text } });
}

/** What the icon beside the estimated cost says on hover, once the estimate is in. */
async function expectCostHelp(text: string | RegExp) {
  const hover = userEvent.setup({ pointerEventsCheck: 0 });
  const name = "How the cost is estimated";
  // Another pointer may have left the icon without saying so, and then it would not open again.
  for (const icon of screen.queryAllByRole("button", { name })) fireEvent.pointerLeave(icon);
  await waitFor(
    async () => {
      await hover.hover(screen.getByRole("button", { name }));
      expect(screen.getByRole("tooltip")).toHaveTextContent(text);
    },
    { timeout: 4000 },
  );
}

describe("given a new online evaluation", () => {
  /** @scenario "A new evaluation asks to pick an engine first" */
  it("offers five engines, no agent judge, and asks to pick one", () => {
    renderNew({ editorEnabled: true });
    for (const kind of ["llm_judge", "decision", "code", "exact_checks", "pii"]) {
      expect(screen.getByTestId(`engine-${kind}`)).toBeEnabled();
    }
    expect(screen.queryByTestId("engine-agent")).not.toBeInTheDocument();
    expect(screen.getByTestId("engine-empty")).toHaveTextContent("Pick how to judge");
  });

  /** @scenario "Save without an engine points at How to judge" */
  it("writes nothing and points at How to judge", async () => {
    renderNew();
    await name("Polite answers");
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByTestId("engine-empty")).toHaveTextContent("Pick how to judge.");
  });

  /** @scenario "An LLM judge passes or fails and fails on false by default" */
  it("starts an LLM judge as pass or fail, failing on false", async () => {
    renderNew();
    await pickEngine("llm_judge");
    expect(answer("true")).toHaveAttribute("aria-pressed", "false");
    expect(answer("false")).toHaveAttribute("aria-pressed", "true");
  });

  /** @scenario "The editor starts an LLM judge on a model the project can call" */
  it("starts on an Anthropic model when that is the project's only provider", async () => {
    store.providers = [{ provider: "anthropic", enabled: true }];
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    expect(screen.getByTestId("llm-model")).toHaveTextContent(/^anthropic\//);

    await save();
    await waitFor(() => expect(wrote("evaluators.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: { settings: { model: expect.stringMatching(/^anthropic\//) } },
    });
  });

  /** @scenario "The editor asks for a model provider when the project has none" */
  it("says to add a provider and saves nothing when the project has none", async () => {
    store.providers = [];
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    expect(screen.getByTestId("llm-model-none")).toHaveTextContent("Model providers");

    await save();
    expect(screen.getByText("Pick a model for the LLM judge.")).toBeInTheDocument();
    expect(store.writes).toEqual([]);
  });

  /** @scenario "The project's models that fail to load can be retried" */
  it("offers Retry and names no model when the project's models fail to load", async () => {
    store.providers = "fail";
    renderNew();
    await pickEngine("llm_judge");
    const failed = screen.getByTestId("llm-model-failed");
    expect(screen.queryByTestId("llm-model")).not.toBeInTheDocument();

    await user().click(within(failed).getByRole("button", { name: "Retry" }));
    expect(store.refetched).toContain("modelProvider.listAllForProjectForFrontend");
  });

  /** @scenario "Marking answers sets what counts as a fail" */
  it("marks the answers clicked as failing", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await pickResultType("Category");
    await setPrompt("Which one is {{output}}? Answer with one of: resolved, escalated, wrong_info");
    await user().click(screen.getByTestId("propose-answers"));
    await user().click(answer("escalated"));
    await user().click(answer("wrong_info"));
    expect(answer("escalated")).toHaveAttribute("aria-pressed", "true");
    expect(answer("wrong_info")).toHaveAttribute("aria-pressed", "true");
    expect(answer("resolved")).toHaveAttribute("aria-pressed", "false");
  });

  /** @scenario "Every answer counting as a fail is refused" */
  it("refuses a category judge whose every answer fails", async () => {
    renderNew();
    await name("Outcome");
    await pickEngine("llm_judge");
    await pickResultType("Category");
    await setPrompt("Which one is {{output}}? Answer with one of: resolved, escalated");
    await user().click(screen.getByTestId("propose-answers"));
    await user().click(answer("resolved"));
    await user().click(answer("escalated"));
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByTestId("judge-answers").closest("[data-invalid]")).not.toBeNull();
  });

  /** @scenario "A category judge proposes the answers its prompt names" */
  it("proposes the answers the prompt lists and takes them", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await pickResultType("Category");
    await setPrompt("Read {{output}}. Answer with one of: resolved, escalated, wrong_info");
    const propose = screen.getByTestId("propose-answers");
    expect(propose).toHaveTextContent("resolved, escalated, wrong_info");
    await user().click(propose);
    for (const nameOf of ["resolved", "escalated", "wrong_info"]) {
      expect(screen.getByTestId(`answer-${nameOf}`)).toBeInTheDocument();
    }
  });

  /** @scenario "A score judge has a range and no failing answers" */
  it("shows a 1 to 5 range and no answers to mark", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await pickResultType("Score");
    expect(screen.getByRole("spinbutton", { name: "Lowest score" })).toHaveValue(1);
    expect(screen.getByLabelText("Highest score")).toHaveValue(5);
    expect(screen.queryByTestId("judge-answers")).not.toBeInTheDocument();
  });

  /** @scenario "A prompt variable the query does not select is refused" */
  it("refuses {{context}} when the query selects input and output", async () => {
    renderNew();
    await name("Grounded");
    await pickEngine("llm_judge");
    await setPrompt("Is {{output}} grounded in {{context}}?");
    await save();
    expect(store.writes).toEqual([]);
    expect(
      screen.getByText("The prompt reads {{context}}, which the query does not select."),
    ).toBeInTheDocument();
  });

  /** @scenario "A decision model judge asks only the question in its prompt" */
  it("offers no extra questions and no reasons on fail", async () => {
    store.decision = {
      kind: "ready",
      own: [{ value: "openai/decisions:gpt-6-luna", label: "GPT-6 Luna decisions" }],
      hosted: false,
    };
    renderNew();
    await pickEngine("decision");
    await user().click(screen.getByRole("combobox", { name: "Model" }));
    await user().click(await screen.findByRole("option", { name: /GPT-6 Luna decisions/ }));
    const engine = screen.getByTestId("how-to-judge");
    expect(within(engine).queryByRole("button", { name: /Add question/ })).toBeNull();
    expect(within(engine).queryByRole("button", { name: /Add reason/ })).toBeNull();
    expect(engine).not.toHaveTextContent("Also ask");
    expect(engine).not.toHaveTextContent("Reasons on fail");
  });

  /** @scenario "A decision model judge without decision models says where to add one" */
  it("says the project has no decision model yet", async () => {
    store.decision = { kind: "ready", own: [], hosted: false };
    renderNew();
    await pickEngine("decision");
    expect(screen.getByTestId("no-decision-models")).toHaveTextContent(
      "Turn on Instant Evals in the trace search bar",
    );
    expect(screen.getByTestId("no-decision-models")).toHaveTextContent("Model providers");
    expect(screen.getByTestId("no-decision-models")).not.toHaveTextContent("Instant (preview)");
  });

  /** @scenario "The judge editor never shows a saved model it does not offer by its raw id" */
  it("keeps a saved model that is no longer offered selectable when nothing else is offered", () => {
    store.decision = { kind: "ready", own: [], hosted: false };
    store.saved = {
      kind: "found",
      monitor: savedMonitor({
        evaluator: {
          ...SAVED_JUDGE,
          config: {
            evaluatorType: "langevals/llm_boolean",
            settings: { model: "typesafe/decisions:jev-1.14.0", prompt: "Is {{output}} polite?" },
          },
        },
      }),
    };
    renderEdit();

    expect(screen.queryByTestId("no-decision-models")).not.toBeInTheDocument();
    const engine = within(screen.getByTestId("how-to-judge"));
    const picker = engine.getByRole("combobox", { name: "Model" });
    expect(picker).toHaveTextContent("Model no longer offered");
    expect(picker).not.toHaveTextContent("jev-1.14.0");
  });

  /** @scenario "The decision models that fail to load can be retried" */
  it("says it couldn't load the decision models and offers Retry", async () => {
    store.decision = { kind: "fail" };
    renderNew();
    await pickEngine("decision");
    expect(screen.getByText("Couldn't load the decision models.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  /** @scenario "Retrying the decision models without analytics:view asks only for the project's own" */
  it("retries only the project's own decision models without analytics:view", async () => {
    store.decision = { kind: "fail" };
    renderNew({ grants: new Set(["evaluations:view", "evaluations:manage"]) });
    await pickEngine("decision");
    await user().click(screen.getByRole("button", { name: "Retry" }));
    expect(store.refetched).toEqual(["modelProvider.listDecisionModelsForProject"]);
  });

  /** @scenario "The prompt is written in the prompt editor the Prompts page uses" */
  it("hands the lent prompt editor the query's input and output", async () => {
    renderNew();
    await pickEngine("llm_judge");
    const prompt = await screen.findByTestId("judge-prompt");
    expect(prompt).toHaveAttribute("data-variables", "input,output");
    expect(prompt).toHaveAccessibleName("Prompt");
  });

  /** @scenario "An LLM judge's prompt can be written as messages, from its own label" */
  it("switches the prompt to messages, with the prompt as the system message", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await setPrompt("You check politeness.");
    const toggle = await screen.findByTestId("editing-mode-switch");
    expect(toggle).toHaveTextContent("Use messages");
    await user().click(toggle);
    expect(toggle).toHaveTextContent("Use one prompt");

    const messages = await screen.findByTestId("judge-messages");
    expect(messages).toHaveAttribute("data-variables", "input,output");
    expect(screen.getByLabelText("system message")).toHaveValue("You check politeness.");
    await user().click(screen.getByTestId("add-user-message"));
    expect(screen.getByLabelText("user message")).toHaveValue("");
  });

  /** @scenario "An LLM judge written as messages saves them and opens with them" */
  it("saves the messages with their text as the prompt", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await setPrompt("You check politeness.");
    await user().click(await screen.findByTestId("editing-mode-switch"));
    await user().click(await screen.findByTestId("add-user-message"));
    fireEvent.change(screen.getByLabelText("user message"), {
      target: { value: "Is {{output}} polite?" },
    });
    await save();

    await waitFor(() => expect(wrote("evaluators.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: {
        settings: {
          prompt: "You check politeness.\n\nIs {{output}} polite?",
          messages: [
            { role: "system", content: "You check politeness." },
            { role: "user", content: "Is {{output}} polite?" },
          ],
        },
      },
    });
  });

  /** @scenario "Switching an LLM judge back to a single prompt saves only the prompt" */
  it("saves the system message as the prompt and no messages", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await user().click(await screen.findByTestId("editing-mode-switch"));
    fireEvent.change(await screen.findByLabelText("system message"), {
      target: { value: "Is {{output}} polite?" },
    });
    await user().click(screen.getByTestId("add-user-message"));
    fireEvent.change(screen.getByLabelText("user message"), { target: { value: "{{input}}" } });
    await user().click(await screen.findByTestId("editing-mode-switch"));
    expect(await screen.findByTestId("judge-prompt")).toHaveValue("Is {{output}} polite?");
    await save();

    await waitFor(() => expect(wrote("evaluators.create")).toHaveLength(1));
    const settings = (wrote("evaluators.create")[0]!.config as { settings: object }).settings;
    expect(settings).toMatchObject({ prompt: "Is {{output}} polite?" });
    expect(settings).not.toHaveProperty("messages");
  });

  /** @scenario "A decision model judge takes a single question, so it offers no messages" */
  it("offers no messages for a decision model's question", async () => {
    store.decision = {
      kind: "ready",
      own: [{ value: "openai/decisions:gpt-6-luna", label: "GPT-6 Luna decisions" }],
      hosted: false,
    };
    renderNew();
    await pickEngine("decision");
    expect(await screen.findByTestId("judge-prompt")).toBeInTheDocument();
    expect(screen.queryByTestId("editing-mode-switch")).toBeNull();
  });

  /** @scenario "A decision model judge starts on LangWatch's own model" */
  it("starts on LangWatch Instant, with nothing left to pick", async () => {
    renderNew();
    await pickEngine("decision");
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("LangWatch Instant");
    expect(screen.queryByText("Choose a model")).toBeNull();
  });

  /** @scenario "A decision model judge starts on LangWatch's own model" */
  it("starts on the project's own model where LangWatch's is not offered", async () => {
    store.decision = {
      kind: "ready",
      own: [{ value: "openai/decisions:gpt-6-luna", label: "GPT-6 Luna decisions" }],
      hosted: false,
    };
    renderNew();
    await pickEngine("decision");
    expect(await screen.findByRole("combobox", { name: "Model" })).toHaveTextContent(
      "GPT-6 Luna decisions",
    );
  });

  /** @scenario "A message reading a variable the query does not select is refused" */
  it("refuses a message reading {{context}}", async () => {
    renderNew();
    await name("Grounded");
    await pickEngine("llm_judge");
    await user().click(await screen.findByTestId("editing-mode-switch"));
    await user().click(await screen.findByTestId("add-user-message"));
    fireEvent.change(screen.getByLabelText("user message"), {
      target: { value: "Is {{output}} grounded in {{context}}?" },
    });
    await save();
    expect(store.writes).toEqual([]);
    expect(
      screen.getByText("The prompt reads {{context}}, which the query does not select."),
    ).toBeInTheDocument();
  });

  /** @scenario "An empty message is refused" */
  it("asks to write or remove an empty message", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await user().click(await screen.findByTestId("editing-mode-switch"));
    await user().click(await screen.findByTestId("add-user-message"));
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByText("Write each message, or remove the empty one.")).toBeInTheDocument();
  });

  /** @scenario "Renaming a variable renames it in the judge's prompt" */
  it("rewrites {{output}} to {{answer}} when the query renames output", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await setPrompt("Is {{output}} polite? Read {{input}} too.");
    await user().click(screen.getByText("Query", { selector: "span" }));
    const typeQuery = async (value: string) => {
      fireEvent.change(screen.getByTestId("query-statement"), { target: { value } });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 600));
      });
    };
    await typeQuery("SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces");
    await typeQuery("SELECT TraceId, CapturedInput AS input, CapturedOutput AS answer FROM traces");

    const prompt = (await screen.findByTestId("judge-prompt")) as HTMLTextAreaElement;
    await waitFor(() => expect(prompt.value).toBe("Is {{answer}} polite? Read {{input}} too."));
    expect(prompt).toHaveAttribute("data-variables", "input,answer");
  });

  /** @scenario "Code that already uses a variable's name for something else says so" */
  it("keeps the code and says the new name is taken when a rename meets a name in use", async () => {
    renderNew();
    await pickEngine("code");
    const code =
      "class Code:\n    def __call__(self, input, output):\n        answer = output.strip()\n        return {}\n";
    fireEvent.change(await screen.findByTestId("judge-code"), { target: { value: code } });
    await user().click(screen.getByText("Query", { selector: "span" }));
    fireEvent.change(screen.getByTestId("query-statement"), {
      target: {
        value: "SELECT TraceId, CapturedInput AS input, CapturedOutput AS answer FROM traces",
      },
    });

    const notice = await screen.findByTestId("code-inputs-differ", undefined, { timeout: 2_000 });
    expect(notice).toHaveTextContent(
      "The code already uses the name answer for something else. Rename the variable, or change that name in the code.",
    );
    expect(within(notice).queryByRole("button", { name: "Take those variables" })).toBeNull();
    expect(screen.getByTestId("judge-code")).toHaveValue(code);
  });

  /** @scenario "Code is written in the workflow code editor" */
  it("hands the lent code editor the query's variables as its inputs", async () => {
    renderNew();
    await pickEngine("code");
    const editor = await screen.findByTestId("judge-code");
    expect(editor).toHaveAttribute("data-inputs", "input,output");
    expect(editor).toHaveAttribute("data-outputs", "passed,score,label,details");
    expect(editor).toHaveAttribute("data-required-outputs", "");
  });

  /** @scenario "Code takes the variables from What to evaluate by name" */
  it("starts code on the query's own variables and saves them as its inputs", async () => {
    renderNew();
    await name("Not empty");
    await user().click(screen.getByText("Query", { selector: "span" }));
    fireEvent.change(screen.getByTestId("query-statement"), {
      target: {
        value: "SELECT TraceId, CapturedInput AS question, CapturedOutput AS answer FROM traces",
      },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await pickEngine("code");
    expect(((await screen.findByTestId("judge-code")) as HTMLTextAreaElement).value).toContain(
      "def __call__(self, question: str = None, answer: str = None)",
    );
    await save();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      type: "code",
      config: {
        inputs: [
          { identifier: "question", type: "str" },
          { identifier: "answer", type: "str" },
        ],
      },
    });
    expect(wrote("monitors.create")[0]).toMatchObject({ checkType: "code/evaluator_1" });
  });

  /** @scenario "Code whose parameters differ from the variables is pointed out" */
  it("points out code that takes other parameters and offers to take the variables", async () => {
    renderNew();
    await pickEngine("code");
    fireEvent.change(await screen.findByTestId("judge-code"), {
      target: { value: "class Code:\n    def __call__(self, question: str):\n        return {}\n" },
    });
    expect(screen.getByTestId("code-inputs-differ")).toHaveTextContent(
      "It takes question; What to evaluate passes input, output.",
    );
    await user().click(screen.getByRole("button", { name: "Take those variables" }));
    expect(screen.queryByTestId("code-inputs-differ")).not.toBeInTheDocument();
  });

  /** @scenario "The judge's prompt and answers say what to do in plain words" */
  it("shows no helper line under the prompt, the answers or the range", async () => {
    renderNew();
    await pickEngine("llm_judge");
    const engine = screen.getByTestId("how-to-judge");
    await setPrompt("Is {{output}} polite?");
    for (const words of ["where the judge should read", "nothing to judge", "Click an answer"]) {
      expect(engine).not.toHaveTextContent(words);
    }
    await pickResultType("Score");
    expect(engine).not.toHaveTextContent("never fails");
    await pickEngine("query");
    expect(engine).not.toHaveTextContent("true or 1 reads as Matched");
  });

  /** @scenario "The cost strip prices the engine How to judge picked" */
  it("asks the estimate for the LLM judge's model and prompt", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await waitFor(() =>
      expect(store.estimated.at(-1)).toMatchObject({
        engine: { kind: "llm_judge", model: "openai/gpt-6-luna" },
      }),
    );
    expect((store.estimated.at(-1) as { engine: { prompt: string } }).engine.prompt).toContain(
      "{{input}}",
    );
  });

  /** @scenario "The estimate is told each question a save asks, in its own words" */
  it("asks the estimate for a Decision model with what its verdict answers", async () => {
    renderNew();
    await pickEngine("decision");
    await waitFor(() =>
      expect(store.estimated.at(-1)).toMatchObject({
        engine: { kind: "decision", questions: 1, resultType: "pass_fail" },
      }),
    );
  });
});

describe("given an estimate before an engine is picked", () => {
  /** @scenario "The cost strip names no engine before one is picked" */
  it("names no engine's price until How to judge picks one", async () => {
    store.estimate = {
      valid: true,
      window: { days: 7, start: "2026-12-01T00:00:00Z", end: "2026-12-08T00:00:00Z" },
      traces: { perDay: 100, isAtLeast: false },
      matched: { perDay: 100, isAtLeast: false },
      matchedUnit: "trace",
      calls: { perDay: 100, isAtLeast: false },
      costPerCallUsd: 0.0004,
      costPerDayUsd: 0.04,
      pricing: { basis: "decision_rate", tokensPerCall: 300, sizedFrom: "sample" },
      countedAt: "2026-12-08T00:00:00Z",
      isCached: false,
    };
    renderNew();
    await expectCostHelp("Estimated on the last 7 days");
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("priced as");
    expect(screen.queryByTestId("cost-strip-note")).toBeNull();

    await pickEngine("llm_judge");
    // Off the tile too: its own hint, opening late, would close the one read here.
    fireEvent.pointerLeave(screen.getByTestId("engine-llm_judge"));
    await expectCostHelp("priced as the LLM judge's model");
  });
});

describe("given a priced model", () => {
  /** @scenario "The model shows what it costs per 1,000 decisions" */
  it("shows the decision model's price per 1,000 decisions next to it", async () => {
    store.estimate = {
      valid: true,
      window: { days: 7, start: "2026-12-01T00:00:00Z", end: "2026-12-08T00:00:00Z" },
      traces: { perDay: 100, isAtLeast: false },
      matched: { perDay: 100, isAtLeast: false },
      matchedUnit: "trace",
      calls: { perDay: 100, isAtLeast: false },
      costPerCallUsd: 0.0004,
      costPerDayUsd: 0.04,
      pricing: { basis: "decision_rate", tokensPerCall: 300, sizedFrom: "sample" },
      countedAt: "2026-12-08T00:00:00Z",
      isCached: false,
    };
    renderNew();
    await pickEngine("decision");
    await user().click(await screen.findByRole("combobox", { name: "Model" }));
    await user().click(await screen.findByRole("option", { name: /LangWatch Instant/ }));
    expect(
      await screen.findByText("$0.40 per 1,000 decisions", undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
  });

  const estimateOf = (over: Record<string, unknown>) => ({
    valid: true,
    window: { days: 7, start: "2026-12-01T00:00:00Z", end: "2026-12-08T00:00:00Z" },
    traces: { perDay: 100, isAtLeast: false },
    matched: { perDay: 100, isAtLeast: false },
    calls: { perDay: 100, isAtLeast: false },
    costPerCallUsd: 0.0004,
    costPerDayUsd: 0.04,
    pricing: { basis: "decision_rate", tokensPerCall: 300, sizedFrom: "sample" },
    countedAt: "2026-12-08T00:00:00Z",
    isCached: false,
    ...over,
  });
  const pickModel = async (name: RegExp) => {
    await user().click(await screen.findByRole("combobox", { name: "Model" }));
    await user().click(await screen.findByRole("option", { name }));
  };
  const strip = () => screen.getByTestId("cost-strip");
  const stripNote = () => screen.getByTestId("cost-strip-note");

  const MATCHED_PREVIEW = {
    window: TEST_RESULT.window,
    traces: [{ traceId: "trace_1", variables: { input: "question" } }],
    hasMore: true,
    cutToDays: null,
  };

  const openSavedJudgeOn = (model: string, grants: ReadonlySet<string> = EDITOR_GRANTS) => {
    store.saved = {
      kind: "found",
      monitor: savedMonitor({
        evaluator: {
          ...SAVED_JUDGE,
          config: {
            evaluatorType: "langevals/llm_boolean",
            settings: { model, prompt: "Is {{output}} polite?" },
          },
        },
      }),
    };
    renderEdit({ grants });
  };

  /** @scenario "The cost strip names the hosted model once, as the picker does" */
  it("names the picked hosted model by the picker's name, and in full on hover", async () => {
    store.estimate = estimateOf({
      pricing: {
        basis: "decision_rate",
        detail: "routed_judge_price",
        tokensPerCall: 300,
        sizedFrom: "sample",
      },
    });
    renderNew();
    await pickEngine("decision");
    await pickModel(/LangWatch Instant/);
    await expectCostHelp("priced at the LangWatch Instant (preview) rate");
    expect(screen.queryByTestId("cost-strip-note")).toBeNull();
  });

  /** @scenario "The matches stay on screen while only the judge changes" */
  it("keeps the matched figures when the judge changes, and only works out the cost", async () => {
    store.estimate = estimateOf({ matched: { perDay: 321, isAtLeast: false } });
    renderNew();
    await pickEngine("llm_judge");
    await waitFor(() => expect(strip()).toHaveTextContent("321 a day"), { timeout: 3000 });
    await pickEngine("decision");
    expect(strip()).toHaveTextContent("321 a day");
    expect(strip()).toHaveTextContent("100 a day");
    expect(strip()).not.toHaveTextContent("$0.04");
  });

  /** @scenario "The cost strip prices no Decision model while there is none to start on" */
  it("shows no cost while no model is chosen and the list of them fails to load", async () => {
    store.preview = MATCHED_PREVIEW;
    store.decision = { kind: "fail" };
    store.estimate = estimateOf({});
    renderNew();
    await pickEngine("decision");
    await waitFor(() => expect(stripNote()).toHaveTextContent("Choose a model to see a cost"), {
      timeout: 3000,
    });
    expect(screen.queryByRole("button", { name: "How the cost is estimated" })).toBeNull();
    expect(screen.queryByText(/per 1,000/)).toBeNull();
    expect(strip()).toHaveTextContent("None yet");
    expect(screen.getByTestId("test-plan")).not.toHaveTextContent("to run");
  });

  /** @scenario "A picked hosted model keeps its price for a member who cannot read its release" */
  it("prices a saved hosted model without analytics:view, though none is listed", async () => {
    store.estimate = estimateOf({});
    openSavedJudgeOn(
      "langwatch/instant-evals",
      new Set(["evaluations:view", "evaluations:manage"]),
    );
    await expectCostHelp("priced as the Decision model");
    expect(strip()).toHaveTextContent("$0.04 a day");
  });

  /** @scenario "The cost strip prices no LLM judge model the project cannot call" */
  it("shows no cost when the project has no provider to pick an LLM judge model from", async () => {
    store.providers = [{ provider: "custom", enabled: true }];
    store.estimate = estimateOf({
      pricing: {
        basis: "decision_rate",
        detail: "routed_judge_price",
        tokensPerCall: 300,
        sizedFrom: "sample",
      },
    });
    renderNew();
    await pickEngine("llm_judge");
    await waitFor(
      () =>
        expect(stripNote()).toHaveTextContent("Choose a model your project can call to see a cost"),
      { timeout: 3000 },
    );
    expect(stripNote()).not.toHaveTextContent("priced as");
    expect(strip()).toHaveTextContent("None yet");
    expect(strip()).toHaveTextContent("100 a day");
    expect(screen.queryByText(/per 1,000/)).toBeNull();
  });

  /** @scenario "The cost strip prices no LLM judge model the project cannot call" */
  it("shows no cost for a named model whose provider is switched off", async () => {
    store.providers = [
      { provider: "openai", enabled: true },
      { provider: "anthropic", enabled: false },
    ];
    store.estimate = estimateOf({ pricing: { basis: "model_rate", tokensPerCall: 300 } });
    openSavedJudgeOn("anthropic/claude-opus-5-6");
    await waitFor(
      () =>
        expect(stripNote()).toHaveTextContent("Choose a model your project can call to see a cost"),
      { timeout: 3000 },
    );
    expect(strip()).toHaveTextContent("None yet");
    expect(screen.queryByText(/per 1,000/)).toBeNull();
  });

  /** @scenario "The cost strip prices no LLM judge model the project cannot call" */
  it("keeps the price when the project's providers cannot be read", async () => {
    store.providers = "fail";
    store.estimate = estimateOf({ pricing: { basis: "model_rate", tokensPerCall: 300 } });
    openSavedJudgeOn("anthropic/claude-opus-5-6");
    await expectCostHelp("priced as the LLM judge's model");
    expect(strip()).toHaveTextContent("$0.04 a day");
  });

  /** @scenario "The cost strip prices no LLM judge model the project cannot call" */
  it("still prices an LLM judge model whose provider is enabled", async () => {
    store.estimate = estimateOf({});
    renderNew();
    await pickEngine("llm_judge");
    await expectCostHelp("priced as the LLM judge's model");
    expect(strip()).toHaveTextContent("$0.04 a day");
  });

  /** @scenario "The cost strip bridges a per call price to a per token one" */
  it("names the unit and the size of a call beside a picked hosted model's price", async () => {
    store.estimate = estimateOf({
      pricing: {
        basis: "decision_rate",
        detail: "routed_judge_price",
        tokensPerCall: 300,
        sizedFrom: "sample",
      },
    });
    renderNew();
    await pickEngine("decision");
    await pickModel(/LangWatch Instant/);
    expect(
      await screen.findByText("$0.40 per 1,000 decisions", undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    await expectCostHelp("about 300 tokens a call");
  });

  /** @scenario "An own decision model is not priced at the hosted rate" */
  it("shows no price for the project's own decision model and says its provider bills it", async () => {
    store.preview = MATCHED_PREVIEW;
    store.decision = {
      kind: "ready",
      own: [{ value: "openai/decisions:gpt-6-luna", label: "GPT-6 Luna decisions" }],
      hosted: true,
    };
    store.estimate = estimateOf({
      costPerCallUsd: null,
      costPerDayUsd: null,
      pricing: { basis: "unpriced", detail: "own_model", tokensPerCall: 300, sizedFrom: "sample" },
    });
    renderNew();
    await pickEngine("decision");
    await pickModel(/GPT-6 Luna decisions/);
    await expectCostHelp("billed by its provider");
    expect(strip()).toHaveTextContent("Not priced");
    expect(screen.queryByText(/per 1,000/)).toBeNull();
    expect(screen.getByTestId("test-plan")).not.toHaveTextContent("billed");
    expect(screen.getByTestId("test-plan")).not.toHaveTextContent("to run");
  });

  /** @scenario "The cost strip says hosted models are off for the organization" */
  it("says hosted models are off, not that the model has no price", async () => {
    store.preview = MATCHED_PREVIEW;
    store.estimate = estimateOf({
      costPerCallUsd: null,
      costPerDayUsd: null,
      pricing: { basis: "unpriced", detail: "hosted_off", tokensPerCall: 300, sizedFrom: "sample" },
    });
    renderNew();
    await pickEngine("decision");
    await pickModel(/LangWatch Instant/);
    await waitFor(
      () => expect(stripNote()).toHaveTextContent(/^Hosted models are off for this organization$/),
      { timeout: 3000 },
    );
    expect(strip()).toHaveTextContent("Not priced");
    expect(screen.getByTestId("test-plan")).not.toHaveTextContent("billed");
    expect(store.estimateContexts.at(-1)).toEqual({ longInput: true });
  });

  /** @scenario "A call whose size could not be read is not billed to an own model" */
  it("says the size could not be read, not that the provider bills it, for a hosted model", async () => {
    store.preview = MATCHED_PREVIEW;
    store.estimate = estimateOf({
      costPerCallUsd: null,
      costPerDayUsd: null,
      pricing: { basis: "unpriced", tokensPerCall: null, sizedFrom: null },
    });
    renderNew();
    await pickEngine("decision");
    await pickModel(/LangWatch Instant/);
    await expectCostHelp("size of a call could not be read");
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("provider");
    expect(strip()).toHaveTextContent("Not priced");
    expect(await screen.findByTestId("test-plan")).toHaveTextContent(
      "Each call is billed as a test",
    );
  });

  /** @scenario "The cost strip says an own decision model that is off cannot run" */
  it("says the own model can't run, not that it has no price", async () => {
    store.preview = MATCHED_PREVIEW;
    store.decision = {
      kind: "ready",
      own: [{ value: "openai/decisions:gpt-6-luna", label: "GPT-6 Luna decisions" }],
      hosted: true,
    };
    store.estimate = estimateOf({
      costPerCallUsd: null,
      costPerDayUsd: null,
      pricing: {
        basis: "unpriced",
        detail: "own_unavailable",
        tokensPerCall: 300,
        sizedFrom: "sample",
      },
    });
    renderNew();
    await pickEngine("decision");
    await pickModel(/GPT-6 Luna decisions/);
    await waitFor(() => expect(stripNote()).toHaveTextContent(/^This model can't run here$/), {
      timeout: 3000,
    });
    expect(strip()).toHaveTextContent("Not priced");
    expect(screen.getByTestId("test-plan")).not.toHaveTextContent("billed");
  });

  /** @scenario "The cost strip says an own decision model that is off cannot run" */
  it("says a saved own model can't run once its provider is off and no model is listed", async () => {
    store.preview = MATCHED_PREVIEW;
    store.decision = { kind: "ready", own: [], hosted: false };
    store.saved = {
      kind: "found",
      monitor: savedMonitor({
        evaluator: {
          ...SAVED_JUDGE,
          config: {
            evaluatorType: "langevals/llm_boolean",
            settings: { model: "openai/decisions:gpt-6-luna", prompt: "Is {{output}} polite?" },
          },
        },
      }),
    };
    store.estimate = estimateOf({
      costPerCallUsd: null,
      costPerDayUsd: null,
      pricing: {
        basis: "unpriced",
        detail: "own_unavailable",
        tokensPerCall: 300,
        sizedFrom: "sample",
      },
    });
    renderEdit();
    await waitFor(() => expect(stripNote()).toHaveTextContent(/^This model can't run here$/), {
      timeout: 3000,
    });
    expect(strip()).toHaveTextContent("Not priced");
  });

  /** @scenario "The cost strip says how a routed Decision model is priced" */
  it("says a picked model on the decision rate is priced as the Decision model", async () => {
    store.estimate = estimateOf({});
    renderNew();
    await pickEngine("decision");
    await pickModel(/LangWatch Instant/);
    await expectCostHelp("priced as the Decision model");
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("default");
  });

  /** @scenario "A model with no known price says so" */
  it("says an LLM judge model with no known price has none, not that it is the judge's model", async () => {
    store.estimate = estimateOf({
      costPerCallUsd: null,
      costPerDayUsd: null,
      pricing: { basis: "unpriced", tokensPerCall: 300, sizedFrom: "sample" },
    });
    renderNew();
    await pickEngine("llm_judge");
    await expectCostHelp("this model has no known price");
    expect(strip()).toHaveTextContent("Not priced");
  });

  /** @scenario "A project with no decision model shows no cost for one" */
  it("shows no cost and says to add a decision model when the project has none", async () => {
    store.decision = { kind: "ready", own: [], hosted: false };
    store.estimate = estimateOf({});
    renderNew();
    await pickEngine("decision");
    await waitFor(
      () => expect(stripNote()).toHaveTextContent(/^Set up a decision model to see a cost$/),
      { timeout: 3000 },
    );
    expect(strip()).not.toHaveTextContent("$0.04");
    expect(strip()).toHaveTextContent("None yet");
    expect(strip()).toHaveTextContent("100 a day");
  });

  /** @scenario "The answers read as coloured chips" */
  /** @scenario "An LLM judge passes or fails and fails on false by default" */
  it("reads Pass in green and Fail in red, with no line on skipping", async () => {
    renderNew();
    await pickEngine("llm_judge");
    expect(screen.getByTestId("answer-true")).toHaveTextContent(/^Pass$/);
    expect(screen.getByTestId("answer-false")).toHaveTextContent(/^Fail$/);
    expect(screen.queryByTestId("answer-skip")).toBeNull();
    expect(screen.getByTestId("how-to-judge")).not.toHaveTextContent("skipped");
    expect(answer("false")).toHaveAttribute("aria-pressed", "true");
    expect(answer("true")).toHaveAttribute("aria-pressed", "false");
  });

  /** @scenario "A judge that fails on true reads True and False, so no red answer says Pass" */
  it("reads True and False once a true answer is the fail", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await user().click(answer("true"));
    await user().click(answer("false"));
    expect(screen.getByTestId("answer-true")).toHaveTextContent(/^True$/);
    expect(screen.getByTestId("answer-false")).toHaveTextContent(/^False$/);
    expect(answer("true")).toHaveAttribute("aria-pressed", "true");
    expect(answer("false")).toHaveAttribute("aria-pressed", "false");
  });

  /** @scenario "A decision model is picked from the picker the other models use" */
  it("names the picked decision model in full, and says what each one is in the list", async () => {
    store.decision = {
      kind: "ready",
      own: [{ value: "openai/decisions:gpt-6-luna", label: "GPT-6 Luna decisions" }],
      hosted: true,
    };
    renderNew();
    await pickEngine("decision");
    const picker = await screen.findByRole("combobox", { name: "Model" });
    await user().click(picker);
    const hosted = await screen.findByRole("option", { name: /LangWatch Instant \(preview\)/ });
    expect(within(hosted).getByTestId("model-option-subtitle")).not.toBeEmptyDOMElement();
    await user().click(hosted);
    expect(picker).toHaveTextContent("LangWatch Instant (preview)");
    expect(picker.querySelector("svg, img")).not.toBeNull();
  });

  /** @scenario "A variable the prompt never names is marked on its own row" */
  it("marks the variable the prompt does not name, on its row alone", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await setPrompt("Is {{output}} polite?");
    await user().click(screen.getByText("Variables", { selector: "span" }));
    expect(await screen.findByTestId("variable-note-input")).toHaveTextContent(
      "Not in the prompt yet",
    );
    expect(screen.queryByTestId("variable-note-output")).toBeNull();
    await user().hover(screen.getByText("Not in the prompt yet"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("The judge does not see input");
  });

  /** @scenario "A variable is added to the prompt from its row" */
  it("adds the variable to the end of the prompt under its label", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await setPrompt("Is {{output}} polite?");
    await user().click(screen.getByText("Variables", { selector: "span" }));
    await user().click(await screen.findByRole("button", { name: "Add to the prompt" }));

    expect(screen.queryByTestId("variable-note-input")).toBeNull();
    expect(screen.getByTestId("judge-prompt")).toHaveValue(
      "Is {{output}} polite?\n\nInput:\n{{input}}",
    );
  });
});

describe("given an LLM judge whose model has no price (10986)", () => {
  const estimateOf = (pricing: { basis: string; tokensPerCall: number | null }) => ({
    valid: true,
    window: { days: 7, start: "2026-12-01T00:00:00Z", end: "2026-12-08T00:00:00Z" },
    traces: { perDay: 100, isAtLeast: false },
    matched: { perDay: 100, isAtLeast: false },
    calls: { perDay: 100, isAtLeast: false },
    costPerCallUsd: pricing.basis === "unpriced" ? null : 0.0004,
    costPerDayUsd: pricing.basis === "unpriced" ? null : 0.04,
    pricing: { ...pricing, sizedFrom: "sample" },
    countedAt: "2026-12-08T00:00:00Z",
    isCached: false,
  });

  /** @scenario "The daily cap says it cannot count a judge model with no price" */
  it("says under a set cap that the cap cannot count the model", async () => {
    store.estimate = estimateOf({ basis: "unpriced", tokensPerCall: 900 });
    renderNew();
    await pickEngine("llm_judge");
    await expectCostHelp("this model has no known price");
    const cap = screen.getByTestId("daily-cap");
    expect(cap).toHaveValue("1");
    expect(screen.getByTestId("daily-cap-unpriced")).toBeVisible();

    await user().clear(cap);
    expect(screen.queryByTestId("daily-cap-unpriced")).toBeNull();

    await user().type(cap, "2");
    expect(await screen.findByTestId("daily-cap-unpriced")).toHaveTextContent(
      "This model has no price, so the cap can't count it",
    );
  });

  /** @scenario "The daily cap says it cannot count a judge model with no price" */
  it("says nothing under the cap while no model is picked", async () => {
    store.providers = [];
    store.estimate = estimateOf({ basis: "unpriced", tokensPerCall: 900 });
    renderNew();
    await pickEngine("llm_judge");
    await waitFor(() =>
      expect(screen.getByTestId("cost-strip-note")).toHaveTextContent(
        "Choose a model your project can call to see a cost",
      ),
    );
    expect(screen.getByTestId("daily-cap")).toHaveValue("1");
    expect(screen.queryByTestId("daily-cap-unpriced")).toBeNull();
  });

  /** @scenario "The daily cap says it cannot count a judge model with no price" */
  it("says nothing under the cap for a priced model or an unsized call", async () => {
    store.estimate = estimateOf({ basis: "model_rate", tokensPerCall: 900 });
    const priced = renderNew();
    await pickEngine("llm_judge");
    expect(screen.getByTestId("daily-cap")).toHaveValue("1");
    await expectCostHelp("LLM judge's model");
    expect(screen.queryByTestId("daily-cap-unpriced")).toBeNull();
    priced.unmount();

    store.estimate = estimateOf({ basis: "unpriced", tokensPerCall: null });
    renderNew();
    await pickEngine("llm_judge");
    expect(screen.getByTestId("daily-cap")).toHaveValue("1");
    await expectCostHelp("the size of a call could not be read");
    expect(screen.queryByTestId("daily-cap-unpriced")).toBeNull();
  });
});

describe("given a new evaluation's default scope", () => {
  /** @scenario "The cost estimate and Test it use the default scope" */
  it("asks the estimate, lists the traces and tests with the live application condition", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await waitFor(() => expect(store.estimated.at(-1)).toMatchObject({ query: START }));
    await waitFor(() => expect(store.previewed.at(-1)).toMatchObject({ query: START }));
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(1));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({ draft: { query: START } });
  });
});

describe("given Test it", () => {
  /** @scenario "Test it runs the draft on recent traces and shows each verdict" */
  it("runs the draft and shows each verdict with the fails and the cost", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));

    const rows = await screen.findByTestId("test-rows");
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      projectId: "proj-1",
      limit: 5,
      window: { days: 7 },
      draft: {
        level: "trace",
        query: START,
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-6-luna" },
      },
    });
    expect(
      within(rows)
        .getAllByTestId("test-verdict")
        .map((chip) => chip.textContent),
    ).toEqual(["pass", "fail"]);
    expect(screen.getByTestId("test-summary")).toHaveTextContent("pass 1, fail 1 ·");
    expect(screen.getByTestId("test-has-more")).toBeInTheDocument();
    expect(wrote("evaluations.testOnlineEvaluation")[0]).not.toHaveProperty("monitorId");
    expect(screen.queryByTestId("test-agreement")).toBeNull();
  });

  /** @scenario "Test it runs on the member's own traces or on a dataset" */
  it("keeps the verdicts and the picked dataset when the tab changes", async () => {
    renderNew();
    await pickEngine("llm_judge");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(
      expect.arrayContaining(["Your traces", "Dataset"]),
    );
    await user().click(screen.getByTestId("run-test"));
    await screen.findByTestId("test-summary");
    await user().click(screen.getByTestId("dataset-tab"));
    await user().selectOptions(await screen.findByTestId("backtest-dataset"), "dataset_1");

    await user().click(screen.getByRole("tab", { name: "Your traces" }));
    expect(screen.getByTestId("test-summary")).toHaveTextContent("pass 1, fail 1");
    await user().click(screen.getByTestId("dataset-tab"));
    expect(screen.getByTestId("backtest-dataset")).toHaveValue("dataset_1");
  });

  /** @scenario "A test of a saved evaluation counts how many verdicts agree with the current version" */
  it("sends the saved evaluation and shows what its current version answered", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    const [first, second] = TEST_RESULT.traces;
    const stored = { status: "processed", passed: true, score: null, label: null };
    store.test = {
      kind: "answer",
      result: {
        ...TEST_RESULT,
        traces: [
          { ...first, previous: stored, agrees: true },
          { ...second, previous: stored, agrees: false },
        ],
      },
    };
    renderEdit();
    await user().click(await screen.findByTestId("run-test"));

    expect(await screen.findByTestId("test-agreement")).toHaveTextContent(
      "1 of 2 agree with the current version",
    );
    expect(screen.getByTestId("test-was")).toHaveTextContent("was pass");
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      monitorId: savedMonitor().id,
    });
  });

  /** @scenario "Test it judges with the examples the saved judge learns from" */
  it("tests the draft with the examples the saved judge holds", async () => {
    const engine = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    const monitor = savedMonitor({ evaluator: { ...SAVED_JUDGE, engine } });
    store.saved = { kind: "found", monitor };
    renderEdit();
    await waitFor(() => expect(screen.getByTestId("run-test")).toBeEnabled());
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      draft: {
        engine: { kind: "llm_judge", examples: [CORRECTED] },
        examplesOf: { evaluatorId: "evaluator_saved" },
      },
    });
  });

  /** @scenario "Every run of a saved moved check keeps its required fields" */
  it("names the saved judge it tests, whose required fields the test keeps", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    await waitFor(() => expect(screen.getByTestId("run-test")).toBeEnabled());
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      draft: { evaluatorId: "evaluator_saved" },
    });
  });

  /** @scenario "Test it names the saved judge only when it holds examples" */
  it("names no evaluator to read examples from for a judge without any", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    await waitFor(() => expect(screen.getByTestId("run-test")).toBeEnabled());
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).not.toHaveProperty("draft.examplesOf");
  });

  /** @scenario "Test it judges with the examples as the member changed them" */
  it("tests the draft without an example the member removed and has not saved", async () => {
    const kept = { ...CORRECTED, annotationId: "annotation_2", variables: { output: "Kept." } };
    const engine = { ...SAVED_JUDGE.engine, examples: [CORRECTED, kept] };
    const monitor = savedMonitor({ evaluator: { ...SAVED_JUDGE, engine } });
    store.saved = { kind: "found", monitor };
    renderEdit();
    await user().click(await screen.findByRole("button", { name: /Remove example.*whatever/ }));
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    const [sent] = wrote("evaluations.testOnlineEvaluation");
    expect(sent).toHaveProperty("draft.engine.examples", [kept]);
    expect(sent).not.toHaveProperty("draft.examplesOf");
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "Test it reads the editor's own examples until the whole save is done" */
  it("tests with an example put back after the save that removed it stopped half way", async () => {
    const engine = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    store.corrections = [CORRECTED];
    store.saved = {
      kind: "found",
      monitor: savedMonitor({
        evaluator: { ...SAVED_JUDGE, engine },
        evaluatorLabel: "production",
      }),
    };
    store.versions = { versions: [], labels: [], availableLabels: ["production"] };
    store.assignLabelFailures = 1;
    const { host } = renderEdit({ grants: REVIEW_GRANTS });
    await removeExample();
    await save();
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));

    await closeSaveDialog();
    await addFromReviews();
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    const [sent] = wrote("evaluations.testOnlineEvaluation");
    expect(sent).toHaveProperty("draft.engine.examples", [CORRECTED]);
    expect(sent).not.toHaveProperty("draft.examplesOf");
  });

  /** @scenario "Picking another version clears the verdicts its examples did not judge" */
  it("clears the verdicts when the label picked in History changes", async () => {
    const engine = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    store.saved = {
      kind: "found",
      monitor: savedMonitor({ evaluator: { ...SAVED_JUDGE, engine } }),
    };
    store.versions = {
      versions: [],
      labels: [{ label: "staging", version: 1 }],
      availableLabels: ["staging"],
    };
    renderEdit();
    await waitFor(() => expect(screen.getByTestId("run-test")).toBeEnabled());
    await user().click(screen.getByTestId("run-test"));
    expect(await screen.findAllByTestId("test-verdict")).not.toHaveLength(0);

    await user().click(screen.getByTestId("open-history"));
    await user().click(await screen.findByTestId("pin-version-open"));
    await user().click(within(screen.getByTestId("pin-version")).getByRole("combobox"));
    await user().click(await screen.findByRole("option", { name: /staging/ }));
    await waitFor(() => expect(screen.queryAllByTestId("test-verdict")).toHaveLength(0));
  });

  /** @scenario "Picking another version shows the examples it holds" */
  it("lists, tests and saves the label's examples with the one the member added", async () => {
    const added = { ...CORRECTED, annotationId: "annotation_2", variables: { output: "Mine." } };
    const row = { config: SAVED_JUDGE.config, type: "evaluator", author: null, labels: [] };
    const taught = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    const createdAt = new Date("2026-12-12T10:00:00Z");
    store.saved = {
      kind: "found",
      monitor: savedMonitor({ evaluator: { ...SAVED_JUDGE, version: 2 } }),
    };
    store.corrections = [added];
    store.versions = {
      versions: [
        { ...row, createdAt, id: "v2", version: 2, engine: SAVED_JUDGE.engine },
        { ...row, createdAt, id: "v1", version: 1, engine: taught, labels: ["staging"] },
      ],
      labels: [{ label: "staging", version: 1 }],
      availableLabels: ["staging"],
    };
    renderEdit({ grants: REVIEW_GRANTS });
    await user().click(await screen.findByTestId("add-from-reviews"));
    await user().click(await screen.findByRole("checkbox", { name: /Mine/ }));
    await user().click(screen.getByTestId("add-corrections"));

    await user().click(screen.getByTestId("open-history"));
    await user().click(await screen.findByTestId("pin-version-open"));
    await user().click(within(screen.getByTestId("pin-version")).getByRole("combobox"));
    await user().click(await screen.findByRole("option", { name: /staging/ }));
    await user().keyboard("{Escape}");
    await waitFor(() => expect(screen.getAllByTestId("review-example")).toHaveLength(2));
    expect(screen.getByTestId("judge-examples")).toHaveTextContent("Sure, whatever.");

    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    const [sent] = wrote("evaluations.testOnlineEvaluation");
    expect(sent).toHaveProperty("draft.engine.examples", [CORRECTED, added]);

    await save();
    expect(await screen.findByTestId("examples-change")).toHaveTextContent(
      "2 examples added, compared with v2",
    );
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).toMatchObject({
      examples: { add: [CORRECTED, added], remove: [] },
    });
  });

  /** @scenario "A judge call that errored is counted apart from the fails" */
  it("counts an errored judge call apart from the fails", async () => {
    const errored = {
      ...TEST_RESULT.traces[0],
      traceId: "trace_3",
      status: "error",
      passed: null,
      details: "The judge model call failed.",
    };
    store.test = {
      kind: "answer",
      result: { ...TEST_RESULT, traces: [...TEST_RESULT.traces, errored] },
    };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));

    const rows = await screen.findByTestId("test-rows");
    expect(
      within(rows)
        .getAllByTestId("test-verdict")
        .map((chip) => chip.textContent),
    ).toEqual(["pass", "fail", "error"]);
    expect(screen.getByTestId("test-summary")).toHaveTextContent("pass 1, fail 1, error 1 ·");
  });

  /** @scenario "Opening a tested trace shows what the judge read and why" */
  it("opens a trace with its variables, its reason and its cost", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    await user().click(await screen.findByTestId("test-row-trace_2"));
    const detail = screen.getByTestId("test-detail-trace_2");
    expect(detail).toHaveTextContent("It does not cancel anything.");
    expect(detail).toHaveTextContent("$0.0004");
    expect(detail).not.toHaveTextContent("Cancel my plan");
    await user().click(within(detail).getByRole("button", { name: /Data sent/ }));
    expect(within(detail).getByTestId("data-sent-values")).toHaveTextContent("Cancel my plan");
  });

  /** @scenario "Test it hides cost from a member without cost:view" */
  it("shows the verdicts with every cost hidden", async () => {
    store.test = {
      kind: "answer",
      result: {
        ...TEST_RESULT,
        totalCostUsd: null,
        traces: TEST_RESULT.traces.map((trace) => ({ ...trace, costUsd: null })),
      },
    };
    renderNew({ grants: new Set(["evaluations:view", "evaluations:manage"]) });
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    expect(await screen.findByTestId("test-summary")).toHaveTextContent(
      "pass 1, fail 1 · cost hidden",
    );
    await user().click(screen.getByTestId("test-row-trace_2"));
    expect(screen.getByTestId("test-detail-trace_2")).not.toHaveTextContent("$");
  });

  /** @scenario "Test it leaves the cost out where no run reported one" */
  it("calls no cost hidden for a member who may see costs", async () => {
    store.test = {
      kind: "answer",
      result: {
        ...TEST_RESULT,
        totalCostUsd: null,
        traces: TEST_RESULT.traces.map((trace) => ({
          ...trace,
          status: "error",
          passed: null,
          costUsd: null,
        })),
      },
    };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    expect((await screen.findByTestId("test-summary")).textContent).toBe("error 2");
  });

  /** @scenario "Test it waits for a query that parses and a finished judge" */
  it("keeps Run disabled until How to judge is finished", () => {
    renderNew();
    expect(screen.getByTestId("run-test")).toBeDisabled();
    expect(screen.getByTestId("test-blocked")).toHaveTextContent("Finish How to judge to test it.");
  });

  /** @scenario "Code is tested before it is saved" */
  it("tests new code as written", async () => {
    renderNew();
    await pickEngine("code");
    await waitFor(() => expect(screen.getByTestId("run-test")).toBeEnabled());
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      draft: {
        evaluatorType: "code/",
        code: { code: expect.stringContaining("def __call__(self, input") },
      },
    });
  });

  /** @scenario "Code is tested as the editor shows it" */
  it("tests saved code as its label shows it", async () => {
    store.saved = { kind: "found", monitor: savedCodeMonitor() };
    renderEdit();
    await waitFor(() => expect(screen.getByTestId("run-test")).toBeEnabled());
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(1));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      draft: {
        evaluatorType: "code/evaluator_saved",
        code: { code: SAVED_CODE },
      },
    });
  });

  /** @scenario "A test with no matching traces says so" */
  it("says no trace matches", async () => {
    store.test = { kind: "answer", result: { ...TEST_RESULT, traces: [], hasMore: false } };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    expect(await screen.findByTestId("test-empty")).toHaveTextContent(
      "No trace in this window matches the query.",
    );
  });

  /** @scenario "Changing the draft clears the results of an earlier test" */
  it("clears the verdicts when the prompt changes", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    await screen.findByTestId("test-rows");
    await setPrompt("Is {{output}} polite and short?");
    await waitFor(() => expect(screen.queryByTestId("test-rows")).not.toBeInTheDocument());
    await user().click(screen.getByTestId("run-test"));
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
    expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(2);
  });

  /** @scenario "A failed test can be run again" */
  it("says it couldn't run the test and runs it again on Retry", async () => {
    store.test = { kind: "fail", message: "boom" };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    const failed = await screen.findByTestId("test-failed");
    expect(failed).toHaveTextContent("Couldn't run the test.");
    store.test = { kind: "answer", result: TEST_RESULT };
    await user().click(within(failed).getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
  });

  /** @scenario "Test it off for the project says so" */
  it("says Test it is not on for this project", async () => {
    store.test = { kind: "fail", message: "online_evaluation_test_unavailable" };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    expect(await screen.findByTestId("test-failed")).toHaveTextContent(
      "Test it is not on for this project.",
    );
  });

  /** @scenario "Test it lists the matching traces before anything runs" */
  /** @scenario "Test it lists traces as the Trace Explorer draws them" */
  it("lists each matching trace as the trace list row before a run", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: TEST_RESULT.traces.map(({ traceId, variables }) => ({ traceId, variables })),
      hasMore: true,
    };
    renderNew();
    await pickEngine("llm_judge");

    const rows = await screen.findByTestId("test-rows");
    expect(await within(rows).findByTestId("trace-list-row-trace_1")).toBeInTheDocument();
    expect(within(rows).getByTestId("trace-list-row-trace_2")).toBeInTheDocument();
    expect(within(rows).queryByTestId("trace-list-match-trace_1")).toBeNull();
    expect(within(rows).getByTestId("trace-list-row-trace_1")).toHaveAttribute(
      "data-opens",
      "trace",
    );
    expect(screen.getByTestId("run-test")).toHaveTextContent("Test it");
    expect(within(rows).getByTestId("test-run-trace_1")).toBeInTheDocument();
    expect(within(rows).queryAllByTestId("test-verdict")).toHaveLength(0);
    expect(store.previewed.at(-1)).toMatchObject({
      projectId: "proj-1",
      query: START,
      window: { days: 7 },
      limit: 5,
    });
    expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(0);
  });

  /** @scenario "Test it says the judge reads text only when a listed trace holds an image" */
  it("says the judge reads text only, only when a listed trace holds an image", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: TEST_RESULT.traces.map(({ traceId, variables }) => ({ traceId, variables })),
      hasMore: false,
    };
    const view = renderNew();
    await pickEngine("llm_judge");
    await screen.findByTestId("test-rows");
    expect(screen.queryByTestId("test-unread-images")).toBeNull();
    view.unmount();

    store.hasImages = true;
    renderNew();
    await pickEngine("llm_judge");
    expect(await screen.findByTestId("test-unread-images")).toHaveTextContent(
      "Some of these traces hold images. The judge reads text only.",
    );
  });

  /** @scenario "A new online evaluation says how many evaluators the plan has left" */
  it("says how many evaluators are left on a capped plan, only for a new evaluation", async () => {
    const uncapped = renderNew();
    expect(screen.queryByTestId("evaluators-left")).toBeNull();
    uncapped.unmount();

    store.allowance = { capped: true, used: 2, max: 3 };
    const capped = renderNew();
    expect(screen.getByTestId("evaluators-left")).toHaveTextContent("1 of 3 evaluators left");
    capped.unmount();
    expect(store.allowanceReads).toEqual([]);

    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    expect(await screen.findByTestId("save-evaluation")).toHaveTextContent("Save changes");
    expect(screen.queryByTestId("evaluators-left")).toBeNull();
  });

  /** @scenario "Creating an evaluation counts it against the evaluators left" */
  it("reads the evaluators left again once a save created one", async () => {
    store.monitorCreateFailures = 1;
    const { host } = renderNew();
    await pickEngine("llm_judge");
    await name("Tone");
    await save();
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(store.allowanceReads).toEqual([{ input: undefined, filters: { refetchType: "all" } }]);
  });

  /** @scenario "Test it says the judge reads text only when a listed trace holds an image" */
  it("takes the image line away when the member switches to a code judge", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: TEST_RESULT.traces.map(({ traceId, variables }) => ({ traceId, variables })),
      hasMore: false,
    };
    store.hasImages = true;
    renderNew();
    await pickEngine("llm_judge");
    await screen.findByTestId("test-unread-images");
    await pickEngine("code");
    expect(screen.queryByTestId("test-unread-images")).toBeNull();
  });

  /** @scenario "Leaving the editor with nothing changed asks nothing" */
  it("counts no change when the default model arrives after a click", async () => {
    const settings = { model: "", prompt: "Is {{output}} polite?" };
    const evaluator = { ...SAVED_JUDGE, config: { ...SAVED_JUDGE.config, settings } };
    store.saved = { kind: "found", monitor: savedMonitor({ evaluator }) };
    store.isDefaultModelPending = true;
    renderEdit();
    await user().click(await screen.findByTestId("dataset-tab"));
    expect(screen.getByTestId("llm-model-loading")).toBeInTheDocument();
    expect(store.hasUnsavedChanges()).toBe(false);

    store.isDefaultModelPending = false;
    await name("Tone");
    expect(screen.queryByTestId("llm-model-loading")).toBeNull();
    expect(store.hasUnsavedChanges()).toBe(true);
    await name("Polite answers");
    expect(store.hasUnsavedChanges()).toBe(false);
  });

  /** @scenario "A judge on the project's default model shows no other model" */
  it("shows a judge without a model on the project's default, or says there is none", async () => {
    const { model: _model, ...settings } = SAVED_JUDGE.config.settings;
    const evaluator = { ...SAVED_JUDGE, config: { ...SAVED_JUDGE.config, settings } };
    store.saved = { kind: "found", monitor: savedMonitor({ evaluator }) };
    store.providers = [{ provider: "anthropic", enabled: true }];
    const { unmount } = renderEdit();
    expect(await screen.findByTestId("llm-model-no-default")).toHaveTextContent("default model");
    expect(screen.getByTestId("llm-model")).toHaveTextContent(/^$/);
    unmount();

    store.defaultModel = { model: "anthropic/latest" };
    renderEdit();
    expect(await screen.findByTestId("llm-model")).toHaveTextContent(/^anthropic\/claude/);
    expect(screen.queryByTestId("llm-model-no-default")).toBeNull();
  });

  /** @scenario "Leaving the editor with unsaved changes asks first" */
  /** @scenario "Leaving the editor with nothing changed asks nothing" */
  it("counts as unsaved only what the member changed, and nothing once saved", async () => {
    renderNew();
    await user().click(screen.getByTestId("plain-level"));
    await waitFor(() => expect(document.body).toHaveStyle({ pointerEvents: "none" }));
    await user().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("level-settings")).toBeNull());
    await user().click(screen.getByTestId("dataset-tab"));
    expect(store.hasUnsavedChanges()).toBe(false);

    await name("Tone");
    expect(store.hasUnsavedChanges()).toBe(true);
    await name("");
    expect(store.hasUnsavedChanges()).toBe(false);
  });

  /** @scenario "Leaving the editor with nothing changed asks nothing" */
  it("goes to the list after a save without counting anything as unsaved", async () => {
    const { host } = renderNew();
    await pickEngine("llm_judge");
    await name("Tone");
    await user().click(screen.getByTestId("save-evaluation"));
    await waitFor(() => expect(host.navigations).toEqual(["/web-app/online-evaluations"]));
    expect(store.hasUnsavedChanges()).toBe(false);
  });

  /** @scenario "Test it reads the range the member picks" */
  it("lists and runs over the picked range, and over a custom start and end", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("test-range"));
    await user().click(await screen.findByText("Last 24 hours"));
    await waitFor(() => expect(store.previewed.at(-1)).toMatchObject({ window: { days: 1 } }));

    await user().click(screen.getByTestId("test-range"));
    fireEvent.change(await screen.findByLabelText("Start date"), {
      target: { value: "2026-12-01T00:00" },
    });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-12-05T00:00" } });
    const custom = {
      from: toZonedDateTime("2026-12-01T00:00").toInstant().toString(),
      to: toZonedDateTime("2026-12-05T00:00").toInstant().toString(),
    };
    await waitFor(() => expect(store.previewed.at(-1)).toMatchObject({ window: custom }));
    expect(screen.getByTestId("test-range")).toHaveTextContent("1 Dec to 5 Dec");
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() =>
      expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({ window: custom }),
    );
  });

  /** @scenario "A custom range that cannot be read says why" */
  it("blocks the run and reads nothing for a range that ends before it starts", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("test-range"));
    fireEvent.change(await screen.findByLabelText("End date"), {
      target: { value: "2020-01-01T00:00" },
    });
    const listed = store.previewed.length;

    expect(await screen.findByTestId("test-blocked")).toHaveTextContent(
      "The start date must be before the end date.",
    );
    expect(screen.getByTestId("run-test")).toBeDisabled();
    expect(store.previewed).toHaveLength(listed);
  });

  /** @scenario "Test it runs on as many examples as the member picks" */
  /** @scenario "Test it says how many matched and what a run is expected to cost" */
  it("runs 50 listed traces a few to a request, each judged once", async () => {
    const traces = Array.from({ length: 50 }, (_, index) => ({
      traceId: `trace_${index}`,
      variables: { input: `question ${index}` },
    }));
    const verdict = TEST_RESULT.traces[0];
    store.preview = { window: TEST_RESULT.window, traces, hasMore: true, cutToDays: null };
    store.test = {
      kind: "answer",
      result: { ...TEST_RESULT, traces: traces.map((trace) => ({ ...verdict, ...trace })) },
    };
    store.estimate = {
      valid: true,
      window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
      traces: { perDay: 200, isAtLeast: false },
      matched: { perDay: 180, isAtLeast: false },
      calls: { perDay: 180, isAtLeast: false },
      costPerCallUsd: 0.0004,
      costPerDayUsd: 0.07,
      pricing: { basis: "model_rate", tokensPerCall: 900, sizedFrom: "sample" },
      countedAt: "2026-12-13T00:00:00Z",
      isCached: false,
    };
    renderNew();
    await pickEngine("llm_judge");
    await user().selectOptions(screen.getByTestId("test-count"), "50");
    await waitFor(() => expect(store.previewed.at(-1)).toMatchObject({ limit: 50 }));
    await waitFor(
      () =>
        expect(screen.getByTestId("test-plan")).toHaveTextContent(
          "Latest 50 of about 1,260 · about $0.02 to run",
        ),
      { timeout: 3_000 },
    );
    await user().click(screen.getByTestId("run-test"));

    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(10));
    const named = wrote("evaluations.testOnlineEvaluation").flatMap(
      (input) => input.traceIds as string[],
    );
    expect(new Set(named).size).toBe(50);
    expect(named).toHaveLength(50);
    await waitFor(() => expect(screen.getAllByTestId("test-verdict")).toHaveLength(50));
  });

  /** @scenario "Test it says its calls are billed when a judge call has no price" */
  it("says each call is billed as a test beside the listed traces", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: TEST_RESULT.traces.map(({ traceId, variables }) => ({ traceId, variables })),
      hasMore: false,
      cutToDays: null,
    };
    store.estimate = {
      valid: true,
      window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
      traces: { perDay: 200, isAtLeast: false },
      matched: { perDay: 180, isAtLeast: false },
      calls: { perDay: 180, isAtLeast: false },
      costPerCallUsd: null,
      costPerDayUsd: null,
      pricing: { basis: "unpriced", tokensPerCall: 900, sizedFrom: "sample" },
      countedAt: "2026-12-13T00:00:00Z",
      isCached: false,
    };
    renderNew();
    await pickEngine("llm_judge");

    await waitFor(
      () =>
        expect(screen.getByTestId("test-plan")).toHaveTextContent("Each call is billed as a test"),
      { timeout: 3_000 },
    );
  });

  /** @scenario "Listed traces that did not run are counted" */
  it("counts a listed trace the run left out beside the verdicts", async () => {
    const listed = [...TEST_RESULT.traces, { traceId: "trace_gone", variables: { input: "Hi" } }];
    store.preview = {
      window: TEST_RESULT.window,
      traces: listed.map(({ traceId, variables }) => ({ traceId, variables })),
      hasMore: false,
      cutToDays: 14,
    };
    renderNew();
    await pickEngine("llm_judge");
    expect(await screen.findByTestId("test-range-cut")).toHaveTextContent(
      "This project keeps traces for 14 days, so older ones are not read.",
    );
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() =>
      expect(screen.getByTestId("test-summary")).toHaveTextContent(
        "pass 1, fail 1 · 1 did not run",
      ),
    );
  });

  /** @scenario "Test runs every listed trace side by side" */
  it("runs each listed trace in its own call and keeps the list while they run", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: TEST_RESULT.traces.map(({ traceId, variables }) => ({ traceId, variables })),
      hasMore: false,
    };
    renderNew();
    await pickEngine("llm_judge");
    await screen.findByTestId("test-run-trace_1");
    const held = new Map<string, () => void>();
    store.heldTests = held;
    await user().click(screen.getByTestId("run-test"));

    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(2));
    const row = (id: string) => within(screen.getByTestId(`test-trace-${id}`));
    expect(row("trace_1").getByTestId("test-running-trace_1")).toBeInTheDocument();
    expect(row("trace_2").getByTestId("test-running-trace_2")).toBeInTheDocument();
    expect(
      wrote("evaluations.testOnlineEvaluation")
        .map((input) => (input as { traceIds: string[] }).traceIds.join(","))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["trace_1", "trace_2"]);

    held.get("trace_2")?.();
    expect(await row("trace_2").findByTestId("test-verdict")).toHaveTextContent("fail");
    expect(row("trace_1").getByTestId("test-running-trace_1")).toBeInTheDocument();
    held.get("trace_1")?.();
    expect(await row("trace_1").findByTestId("test-verdict")).toHaveTextContent("pass");
  });

  /** @scenario "A skipped row says why on hover" */
  it("says in plain words why a skipped row has no verdict", async () => {
    const skipped = {
      ...TEST_RESULT.traces[0],
      status: "skipped",
      passed: null,
      details: "Skipped: nothing_to_judge",
    };
    store.test = { kind: "answer", result: { ...TEST_RESULT, traces: [skipped] } };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));

    await screen.findByTestId("trace-list-row-trace_1");
    const why = screen.getByTestId("verdict-why");
    await user().hover(why);
    expect(
      await screen.findByText(
        "The judge had nothing to read: the variables it reads were empty.",
        undefined,
        { timeout: 2_000 },
      ),
    ).toBeInTheDocument();
  });

  /** @scenario "A verdict the member disagrees with goes to Langy with a note" */
  it("sends the disagreed verdict, the prompt and the note to Langy", async () => {
    langyAsks.length = 0;
    renderNew();
    await pickEngine("llm_judge");
    await setPrompt("Is {{output}} polite and short?");
    await user().click(screen.getByTestId("run-test"));
    await user().click(await screen.findByTestId("test-disagree-trace_2"));

    const feedback = await screen.findByTestId("test-feedback");
    await user().type(within(feedback).getByRole("textbox"), "It was polite.");
    await user().click(within(feedback).getByTestId("test-feedback-ask"));
    await waitFor(() => expect(langyAsks).toHaveLength(1));
    const question = (langyAsks[0] as { question: string }).question;
    expect(question).toContain("Is {{output}} polite and short?");
    expect(question).toContain("- trace trace_2: the judge said fail");
    expect(question).toContain("Why I disagree: It was polite.");
  });

  /** @scenario "Pressing Disagree asks why, in view and ready to type" */
  it("opens the question in view with the cursor in its box", async () => {
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown;
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("run-test"));
    await user().click(await screen.findByTestId("test-disagree-trace_2"));

    const why = await screen.findByRole("textbox", { name: "Why do you disagree?" });
    expect(why).toHaveFocus();
    expect(shown).toHaveBeenCalled();
    expect(screen.getByTestId("test-feedback-ask")).toHaveTextContent("Ask Langy to improve it");
  });

  const pick = async () => {
    await user().click(await screen.findByTestId("pick-traces"));
    const picker = await screen.findByRole("dialog", { name: "Trace Explorer" });
    expect(picker).toHaveTextContent("Select the traces you want to use for testing");
    await user().click(within(picker).getByText("Use to test the evaluator"));
  };

  /** @scenario "Test it runs on traces picked in the Trace Explorer" */
  it("lists and judges the picked traces until the member goes back", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await pick();
    expect(screen.queryByRole("dialog", { name: "Trace Explorer" })).toBeNull();
    expect(screen.getByTestId("picked-traces")).toHaveTextContent("Your 3 traces");
    expect(screen.queryByTestId("test-count")).toBeNull();
    await waitFor(() =>
      expect(store.previewed.at(-1)).toMatchObject({
        query: expect.stringContaining("WHERE TraceId IN ('picked_1', 'picked_2', 'picked_3')"),
        limit: 3,
        window: { from: "2026-11-30T23:00:00Z", to: "2026-12-03T01:00:00Z" },
      }),
    );
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      draft: { query: expect.stringContaining("TraceId IN ('picked_1'") },
    });

    await user().click(screen.getByTestId("picked-traces-clear"));
    expect(screen.queryByTestId("picked-traces")).toBeNull();
    await waitFor(() => expect(store.previewed.at(-1)).toMatchObject({ query: START, limit: 5 }));
  });

  /** @scenario "Langy is asked about what the judge runs on" */
  it("sends the code a Code judge runs, not a prompt it never reads", async () => {
    langyAsks.length = 0;
    store.saved = { kind: "found", monitor: savedCodeMonitor() };
    renderEdit();
    await waitFor(() => expect(screen.getByTestId("run-test")).toBeEnabled());
    await user().click(screen.getByTestId("run-test"));
    await user().click(await screen.findByTestId("test-disagree-trace_2"));

    const feedback = await screen.findByTestId("test-feedback");
    expect(feedback).toHaveTextContent("Why do you disagree?");
    await user().click(within(feedback).getByTestId("test-feedback-ask"));
    await waitFor(() => expect(langyAsks).toHaveLength(1));
    const question = (langyAsks[0] as { question: string }).question;
    expect(question).toContain(SAVED_CODE);
    expect(question).not.toContain("{{output}}");
  });

  /** @scenario "The Dataset tab says what it still needs before it can run" */
  it("opens Dataset and names what it needs before its Test it turns on", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await user().click(screen.getByTestId("dataset-tab"));

    expect(await screen.findByTestId("backtest-waiting")).toHaveTextContent(
      "Pick a dataset to run the judge on.",
    );
    expect(screen.getByTestId("run-backtest")).toBeDisabled();
    await user().selectOptions(screen.getByTestId("backtest-dataset"), "dataset_1");
    expect(screen.getByTestId("backtest-waiting")).toHaveTextContent(
      "Point {{input}}, {{output}} at a column.",
    );
    expect(screen.getByTestId("run-backtest")).toBeDisabled();
  });

  /** @scenario "Test it says when it cannot list the matching traces and offers Retry" */
  it("names the failed listing and reads it again on Retry", async () => {
    store.previewFails = true;
    renderNew();
    await pickEngine("llm_judge");

    const failed = await screen.findByTestId("test-preview-failed");
    expect(failed).toHaveTextContent("Couldn't list the traces the query matches.");
    await user().click(within(failed).getByRole("button", { name: "Retry" }));
    expect(store.previewRetries).toBe(1);
    expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(0);
  });

  /** @scenario "Test it runs one listed trace on its own" */
  it("runs only the trace whose Run was pressed", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: TEST_RESULT.traces.map(({ traceId, variables }) => ({ traceId, variables })),
      hasMore: false,
    };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(await screen.findByTestId("test-run-trace_2"));

    const rows = screen.getByTestId("test-rows");
    await waitFor(() =>
      expect(
        within(rows)
          .getAllByTestId("test-verdict")
          .map((chip) => chip.textContent),
      ).toEqual(["fail"]),
    );
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({ traceIds: ["trace_2"] });
    expect(within(rows).getByTestId("test-run-trace_1")).toBeEnabled();
  });

  /** @scenario "Test it runs one listed trace on its own" */
  it("sends the conversation a listed row was previewed with", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: [
        {
          traceId: "trace_2",
          conversationId: "conversation_2",
          variables: { input: "Where is it?", output: "Here." },
        },
      ],
      hasMore: false,
    };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(await screen.findByTestId("test-run-trace_2"));

    await waitFor(() =>
      expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
        traceIds: ["trace_2"],
        conversationIds: ["conversation_2"],
      }),
    );
  });

  /** @scenario "Test it says when a listed trace no longer matches the query" */
  it("marks the row when the test leaves the trace out", async () => {
    store.preview = {
      window: TEST_RESULT.window,
      traces: [{ traceId: "trace_gone", variables: { input: "Where is it?", output: "Here." } }],
      hasMore: false,
    };
    renderNew();
    await pickEngine("llm_judge");
    await user().click(await screen.findByTestId("test-run-trace_gone"));

    expect(await screen.findByTestId("test-gone-trace_gone")).toHaveTextContent(
      "No longer matches the query",
    );
    expect(screen.queryByTestId("test-run-trace_gone")).toBeNull();
  });
});

describe("given Save on a new evaluation", () => {
  /** @scenario "Saving a new evaluation writes its evaluator and the online evaluation" */
  it("creates the evaluator, then the online evaluation, and returns to the list", async () => {
    const { host } = renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    fireEvent.change(screen.getByLabelText("Daily cap"), { target: { value: "5" } });
    await user().click(screen.getByText("Sample", { selector: "span" }));
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      projectId: "proj-1",
      name: "Polite answers",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-6-luna" },
      },
    });
    expect(wrote("monitors.create")[0]).toMatchObject({
      name: "Polite answers",
      query: START,
      level: "trace",
      executionMode: "ON_MESSAGE",
      evaluatorId: "evaluator_1",
      checkType: "langevals/llm_boolean",
      dailyCapUsd: 5,
      sample: 0.5,
      settings: {},
    });
    expect(host.successes).toEqual([{ title: "Online evaluation saved" }]);
    expect(host.navigations).toEqual(["/web-app/online-evaluations"]);
  });

  /** @scenario "A new evaluation starts with a daily cap of 1 USD" */
  it("starts a blank evaluation with a visible 1 USD cap and sends it", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    expect(screen.getByLabelText("Daily cap")).toHaveValue("1");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({ dailyCapUsd: 1 });
  });

  /** @scenario "A new evaluation starts with a daily cap of 1 USD" */
  it("opens a saved evaluation without a cap with none", () => {
    store.saved = { kind: "found", monitor: savedMonitor({ dailyCapUsd: null }) };
    renderEdit();
    expect(screen.getByLabelText("Daily cap")).toHaveValue("");
  });

  /** @scenario "The list opens with the evaluation just saved" */
  it.each([
    ["is read again", false],
    ["cannot be read", true],
  ])("opens the list after the save when it %s", async (_case, fails) => {
    store.listReadFails = fails;
    const { host } = renderNew();
    const readsAtOpen: number[] = [];
    const navigate = host.navigate.bind(host);
    host.navigate = (href) => {
      readsAtOpen.push(store.listReads.length);
      navigate(href);
    };
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();

    await waitFor(() => expect(host.navigations).toEqual(["/web-app/online-evaluations"]));
    expect(readsAtOpen).toEqual([1]);
    expect(store.listReads).toEqual([{ filters: { refetchType: "all" } }]);
    expect(host.failures).toEqual([]);
  });

  /** @scenario "The Sample slider sets the share of matches judged" */
  it("is off under Every match and writes the share it is moved to", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    expect(screen.getByRole("slider")).toHaveAttribute("aria-disabled", "true");

    await user().click(screen.getByText("Sample", { selector: "span" }));
    const slider = screen.getByRole("slider");
    slider.focus();
    await user().keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByTestId("sample-percent")).toHaveValue("52");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({ sample: 0.52 });
  });

  /** @scenario "Query result says why it is off where checks do not run every minute" */
  it("says why Query result is off", async () => {
    renderNew();
    await pickEngine("exact_checks");
    const picker = screen.getByTestId("exact-check-picker");
    expect(within(picker).getByRole("radio", { name: /^Query result/ })).toBeDisabled();
    const why =
      "Query result needs checks that run every minute, which this project does not have.";
    const off = screen.getByRole("note", { name: `Query result. ${why}` });
    expect(off).toHaveAttribute("tabindex", "0");
    await user().hover(off);
    expect(await screen.findByText(why)).toBeInTheDocument();
  });

  /** @scenario "The editor has no Cancel button" */
  it("offers Save and no Cancel", () => {
    renderNew();
    expect(screen.getByTestId("save-evaluation")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  /** @scenario "Save names what is missing" */
  it("asks for a name", async () => {
    renderNew();
    await pickEngine("llm_judge");
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByText("Name this evaluation.")).toBeInTheDocument();
  });

  /** @scenario "A new evaluation with no name opens on the name field" */
  it("opens on the name field and marks it when saved without a name", async () => {
    renderNew();
    const field = screen.getByTestId("evaluation-name");
    expect(field).toHaveAttribute("placeholder", "Name this evaluation");
    expect(screen.queryByTestId("edit-evaluation-name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await pickEngine("llm_judge");
    await save();
    expect(screen.getByTestId("evaluation-name")).toHaveAttribute("aria-invalid", "true");
  });

  /** @scenario "A new evaluation with no name opens on the name field" */
  it("keeps the name field while the member types the first name", async () => {
    renderNew();
    await user().type(screen.getByTestId("evaluation-name"), "Tone");
    const field = screen.getByTestId("evaluation-name");
    expect(field).toHaveValue("Tone");
    expect(field).toHaveFocus();
    await user().keyboard("{Enter}");
    expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Tone");
    expect(screen.getByTestId("edit-evaluation-name")).toHaveFocus();
  });

  /** @scenario "A new evaluation is on from its first save" */
  it("turns the evaluation on with its first save", async () => {
    renderNew();
    expect(screen.getByTestId("save-evaluation")).toHaveTextContent("Turn on");
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]?.["enabled"] ?? true).toBe(true);
  });

  /** @scenario "Save while the query is still being checked waits and then saves" */
  it("shows Save as busy while the query is checked, then saves by itself", async () => {
    store.describePendingFor = "";
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();

    expect(store.writes).toEqual([]);
    expect(screen.getByTestId("save-evaluation")).toHaveAttribute("data-loading");
    expect(screen.queryByText("Fix the query in What to evaluate before saving.")).toBeNull();

    store.describePendingFor = undefined;
    await name("Polite answers, checked");
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
  });

  /** @scenario "A save that waits stops when the judge becomes PII detection" */
  it("writes nothing once the judge becomes PII detection, and asks its price on the next Save", async () => {
    store.describePendingFor = "";
    renderNew();
    await name("Personal data");
    await pickEngine("llm_judge");
    await save();
    expect(screen.getByTestId("save-evaluation")).toHaveAttribute("data-loading");

    await pickEngine("pii");
    await waitFor(() =>
      expect(screen.getByTestId("save-evaluation")).not.toHaveAttribute("data-loading"),
    );
    store.describePendingFor = undefined;
    await name("Personal data, checked");
    expect(store.writes).toEqual([]);

    await save();
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
  });

  /** @scenario "Save while the query is still being checked shows the issue if the check refuses it" */
  it("saves nothing and names the issue once the check refuses the query", async () => {
    store.describePendingFor = "";
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();

    store.describePendingFor = undefined;
    store.describeRefusedFor = "";
    await name("Polite answers, checked");
    await waitFor(() =>
      expect(
        screen.getByText("Fix the query in What to evaluate before saving."),
      ).toBeInTheDocument(),
    );
    expect(store.writes).toEqual([]);
    await waitFor(() =>
      expect(screen.getByTestId("save-evaluation")).not.toHaveAttribute("data-loading"),
    );
  });

  /** @scenario "Save while the query is still being checked shows a prompt issue the checked query brings" */
  it("saves nothing once the checked query drops a variable the prompt reads", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await setPrompt("Is {{output}} polite?");
    store.describePendingFor = "AS question";
    await user().click(screen.getByText("Query", { selector: "span" }));
    fireEvent.change(screen.getByTestId("query-statement"), {
      target: { value: "SELECT TraceId, CapturedInput AS question FROM traces" },
    });
    await save();
    expect(screen.getByTestId("save-evaluation")).toHaveAttribute("data-loading");

    store.describePendingFor = undefined;
    await name("Polite answers, checked");
    expect(
      await screen.findByText("The prompt reads {{output}}, which the query does not select."),
    ).toBeInTheDocument();
    expect(store.writes).toEqual([]);
    await waitFor(() =>
      expect(screen.getByTestId("save-evaluation")).not.toHaveAttribute("data-loading"),
    );
  });

  /** @scenario "A daily cap that is not an amount is refused" */
  it("refuses a cap that is not an amount", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    fireEvent.change(screen.getByLabelText("Daily cap"), { target: { value: "abc" } });
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByText("A daily cap is a dollar amount.")).toBeInTheDocument();
  });

  /** @scenario "A daily cap that is not an amount is refused" */
  it("refuses a cap above the monitor contract's limit with its message", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    fireEvent.change(screen.getByLabelText("Daily cap"), { target: { value: "200000" } });
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByText("A daily cap is at most 100,000 USD.")).toBeInTheDocument();
  });

  /** @scenario "A daily cap of zero is refused in words that fit the form and the API" */
  it("refuses a cap of zero with words that name the empty field, not the API's null", async () => {
    renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    fireEvent.change(screen.getByLabelText("Daily cap"), { target: { value: "0" } });
    await save();
    expect(store.writes).toEqual([]);
    expect(
      screen.getByText("A daily cap is more than 0 USD. Clear it, or send null, for no cap."),
    ).toBeInTheDocument();
  });

  /** @scenario "Retrying a save whose online evaluation failed reuses the saved evaluator" */
  it("creates the online evaluation with the evaluator the first save wrote", async () => {
    store.monitorCreateFailures = 1;
    const { host } = renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(host.failures[0]?.fallbackTitle).toBe("Couldn't save the online evaluation");

    await save();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(2));
    expect(wrote("evaluators.create")).toHaveLength(1);
    expect(wrote("monitors.create")[1]).toMatchObject({ evaluatorId: "evaluator_1" });
  });
});

describe("given a new evaluation whose first save half failed", () => {
  /** @scenario "Retrying a save after changing How to judge writes the change into the saved evaluator" */
  it("updates the evaluator the first save wrote before creating the online evaluation", async () => {
    store.monitorCreateFailures = 1;
    const { host } = renderNew();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();
    await waitFor(() => expect(host.failures).toHaveLength(1));

    await setPrompt("Is {{output}} polite and short?");
    await save();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(2));
    expect(wrote("evaluators.create")).toHaveLength(1);
    expect(wrote("evaluators.update")).toHaveLength(1);
    expect(wrote("evaluators.update")[0]).toMatchObject({
      id: "evaluator_1",
      config: { settings: { prompt: "Is {{output}} polite and short?" } },
    });
    expect(wrote("monitors.create")[1]).toMatchObject({ evaluatorId: "evaluator_1" });
  });
});

describe("given a saved online evaluation whose runs read from the prompt cache", () => {
  /** @scenario "Editing an evaluation shows how much of its judge input the prompt cache served" */
  it("shows the share of judge input the cache served in the cost strip", () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    store.promptCacheShares = { monitor_1: 0.624, monitor_other: 0.1 };
    renderEdit();

    const cell = screen.getByTestId("cost-strip-prompt-cache");
    expect(cell).toHaveTextContent("Prompt cache");
    expect(cell).toHaveTextContent("62% cached");
  });

  /** @scenario "The cost strip shows no prompt cache cell when nothing was read from the cache" */
  it("shows no cell for a share of 0, an unknown share, or a new evaluation", () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    const noShares: Record<string, number | null>[] = [{ monitor_1: 0 }, { monitor_1: null }, {}];
    for (const shares of noShares) {
      store.promptCacheShares = shares;
      const view = renderEdit();
      expect(screen.getByTestId("cost-strip")).toBeInTheDocument();
      expect(screen.queryByTestId("cost-strip-prompt-cache")).not.toBeInTheDocument();
      view.unmount();
    }

    store.promptCacheShares = { monitor_1: 0.9 };
    store.summariesAsked = 0;
    renderNew();
    expect(screen.queryByTestId("cost-strip-prompt-cache")).not.toBeInTheDocument();
    expect(store.summariesAsked).toBe(0);
  });
});

describe("given a saved online evaluation", () => {
  /** @scenario "A saved evaluation opens with its query, judge, sample and cap" */
  it("fills in the name, statement, prompt, sample and cap", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Polite answers");
    expect(await screen.findByTestId("judge-prompt")).toHaveValue("Is {{output}} polite?");
    expect(screen.getByTestId("sample-percent")).toHaveValue("25");
    expect(screen.getByLabelText("Daily cap")).toHaveValue("10");
    await user().click(screen.getByText("Query", { selector: "span" }));
    expect((screen.getByTestId("query-statement") as HTMLTextAreaElement).value).toBe(UNFILTERED);
  });

  /** @scenario "An existing evaluation keeps the statement it was saved with" */
  it("shows no live application condition and saves the statement without one", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    const sentence = screen.getByTestId("plain-words-sentence");
    expect(sentence).toHaveTextContent("Every trace, the judge reads the input and the output.");
    expect(sentence).not.toHaveTextContent("live application");

    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({ query: UNFILTERED });
  });

  /** @scenario "A query the words cannot show in full opens in Query with Simple closed" */
  /** @scenario "Saving a query the words cannot show in full keeps all of it" */
  it("opens a query with an ORDER BY in Query, and saves it with the ORDER BY", async () => {
    const query = `${UNFILTERED}
ORDER BY StartTime DESC`;
    store.saved = { kind: "found", monitor: savedMonitor({ query }) };
    renderEdit();
    await waitFor(() => expect(screen.getByTestId("query-statement")).toHaveValue(query));
    expect(screen.queryByTestId("plain-level")).toBeNull();

    await name("Newest polite answers");
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({ query });
  });

  /** @scenario "The name is the page title, with an Edit button" */
  it("shows the name as the title, edits it behind Edit, and has no Cancel", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Polite answers");
    expect(screen.queryByTestId("evaluation-name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByTestId("open-history")).toBeInTheDocument();
    expect(screen.getByTestId("save-evaluation")).toHaveTextContent("Save changes");
    await user().click(screen.getByTestId("edit-evaluation-name"));
    const field = screen.getByTestId("evaluation-name");
    expect(field).toHaveValue("Polite answers");
    fireEvent.change(field, { target: { value: "Kind answers" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByTestId("evaluation-name")).toBeNull();
    expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Kind answers");
  });

  /** @scenario "The daily cap sits right after the estimated cost" */
  it("shows the daily cap on the cost strip after the estimated cost, not in the form", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    const strip = within(screen.getByTestId("cost-strip"));
    const cap = strip.getByLabelText("Daily cap");
    expect(cap).toHaveValue("10");
    const { DOCUMENT_POSITION_FOLLOWING: AFTER } = Node;
    expect(strip.getByText("Estimated cost").compareDocumentPosition(cap) & AFTER).toBeTruthy();
    expect(within(screen.getByTestId("when-it-runs")).queryByLabelText("Daily cap")).toBeNull();
  });

  /** @scenario "Closing the level settings changes nothing behind them" */
  it("lets no click through the open level settings, then closes them", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    const tile = screen.getByTestId("engine-code");
    await user().click(screen.getByTestId("plain-level"));
    await screen.findByTestId("level-settings");
    await waitFor(() => expect(document.body).toHaveStyle({ pointerEvents: "none" }));
    await expect(userEvent.setup().click(tile)).rejects.toThrow(/pointer-events/);

    fireEvent.keyDown(screen.getByTestId("level-settings"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("level-settings")).toBeNull());
    await waitFor(() => expect(document.body).not.toHaveStyle({ pointerEvents: "none" }));
  });

  /** @scenario "The daily cap says what happens when it is reached" */
  it("says the cap stops the day and that running calls still finish", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();

    await user().hover(screen.getByRole("button", { name: "How the daily cap works" }));

    const help = await screen.findByRole("tooltip");
    expect(help).toHaveTextContent(
      "Calls already running when it is reached, and calls that start before the latest spend is read, still finish and are charged",
    );
    expect(help).not.toHaveTextContent("workflow");
  });

  /** @scenario "The daily cap says what it counts when the evaluator is a workflow" */
  it("says only a workflow's LLM nodes count toward the cap", async () => {
    const evaluator = { ...SAVED_JUDGE, type: "workflow", config: {}, workflowId: "wf_1" };
    store.saved = {
      kind: "found",
      monitor: savedMonitor({ checkType: "custom/wf_1", evaluator }),
    };
    renderEdit();

    await user().hover(screen.getByRole("button", { name: "How the daily cap works" }));

    const help = await screen.findByRole("tooltip");
    expect(help).toHaveTextContent("only its LLM nodes count toward the cap");
    expect(help).toHaveTextContent("evaluator nodes and nested workflows count toward budgets");
  });

  /** @scenario "A saved evaluation sampling 0% saves without changing its sample" */
  it("saves a rename of an evaluation that samples 0%", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ sample: 0 }) };
    renderEdit();
    await name("Polite and short answers");
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      name: "Polite and short answers",
      sample: 0,
    });
  });

  /** @scenario "The edit screen says while it loads and when the evaluation cannot be read" */
  it("shows placeholders, a failure with Retry, and a missing evaluation", () => {
    store.saved = { kind: "loading" };
    const loading = renderEdit();
    expect(screen.getByTestId("edit-loading")).toBeInTheDocument();
    loading.unmount();

    store.saved = { kind: "fail" };
    const failed = renderEdit();
    expect(screen.getByTestId("edit-failed")).toHaveTextContent(
      "Couldn't load the online evaluation.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    failed.unmount();

    store.saved = { kind: "fail", code: "NOT_FOUND" };
    renderEdit();
    expect(screen.getByTestId("edit-failed")).toHaveTextContent(
      "This online evaluation does not exist anymore.",
    );
  });

  /** @scenario "Changing How to judge saves a new version with a message" */
  it("asks for a message and saves v3 with it, keeping the conditions and mappings", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    store.versions = {
      versions: [
        {
          id: "v2",
          version: 2,
          config: {},
          engine: null,
          type: "evaluator",
          commitMessage: null,
          author: null,
          authorKind: "user",
          createdAt: new Date(),
          labels: [],
        },
      ],
      labels: [],
      availableLabels: [],
    };
    const { host } = renderEdit();
    await setPrompt("Is {{output}} polite and short?");
    await save();
    const dialog = await screen.findByTestId("save-version-dialog");
    expect(dialog).toHaveTextContent("Save as v3");
    fireEvent.change(screen.getByTestId("version-message"), {
      target: { value: "Fail on partial answers" },
    });
    await user().click(screen.getByTestId("save-version"));

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).toMatchObject({
      id: "evaluator_saved",
      commitMessage: "Fail on partial answers",
      config: { settings: { prompt: "Is {{output}} polite and short?" } },
    });
    expect(wrote("monitors.update")[0]).toMatchObject({
      id: "monitor_1",
      preconditions: [],
      mappings: { mapping: { output: { source: "output" } }, expansions: [] },
      query: UNFILTERED,
    });
    expect(host.successes).toEqual([{ title: "Saved as v3" }]);
  });

  /** @scenario "A changed set of examples saves a new version" */
  it("asks to save a version that says which example was removed", async () => {
    const engine = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    const monitor = savedMonitor({ evaluator: { ...SAVED_JUDGE, engine } });
    store.saved = { kind: "found", monitor };
    renderEdit();
    await user().click(await screen.findByRole("button", { name: /Remove example/ }));
    await save();
    expect(await screen.findByTestId("examples-change")).toHaveTextContent("1 example removed");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).toMatchObject({
      examples: { add: [], remove: ["annotation_1"] },
    });
  });

  /** @scenario "An example added elsewhere stays when the evaluation is saved" */
  it("says nothing of an example a refetch brought", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    await screen.findByTestId("judge-prompt");
    const engine = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    const monitor = savedMonitor({ evaluator: { ...SAVED_JUDGE, engine } });
    store.saved = { kind: "found", monitor };
    reread();
    await setPrompt("Is {{output}} polite and short?");
    await save();
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).not.toHaveProperty("examples");
  });

  /** @scenario "A new evaluator keeps its examples as they were stored" */
  it("shows the stored note after a save stopped half way, and writes it once", async () => {
    const engine = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    const evaluator = { ...SAVED_JUDGE, engine, archivedAt: "2026-12-01T09:00:00.000Z" };
    store.saved = { kind: "found", monitor: savedMonitor({ evaluator }) };
    store.createdEngine = { ...engine, examples: [{ ...CORRECTED, note: "Curt to a customer." }] };
    store.failNext = ["monitors.update"];
    const { host } = renderEdit();
    await screen.findByTestId("review-example");
    await save();
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(wrote("evaluators.create")).toHaveLength(1);
    expect(screen.getByTestId("review-example")).toHaveTextContent("Curt to a customer.");

    await save();
    await waitFor(() => expect(host.successes).toHaveLength(1));
    expect(wrote("evaluators.create")).toHaveLength(1);
    expect(wrote("evaluators.update")).toEqual([]);
  });

  describe("when a label holds the evaluation on an older version", () => {
    const taught = { ...SAVED_JUDGE.engine, examples: [CORRECTED] };
    const bare = SAVED_JUDGE.engine;
    const row = {
      config: SAVED_JUDGE.config,
      type: "evaluator",
      commitMessage: null,
      author: null,
      authorKind: "user",
      createdAt: new Date("2026-12-12T10:00:00Z"),
      labels: [],
    };
    /** Production on version 1, with version 2 the latest. */
    function openOnLabel({
      v1,
      v2,
      grants,
    }: {
      v1: unknown;
      v2: unknown;
      grants?: ReadonlySet<string>;
    }) {
      const evaluator = { ...SAVED_JUDGE, engine: v1, version: 1 };
      store.saved = {
        kind: "found",
        monitor: savedMonitor({ evaluator, evaluatorLabel: "production" }),
      };
      store.versions = {
        versions: [
          { ...row, id: "v2", version: 2, engine: v2 },
          { ...row, id: "v1", version: 1, engine: v1, labels: ["production"] },
        ],
        labels: [{ label: "production", version: 1 }],
        availableLabels: ["production"],
      };
      return renderEdit({ grants });
    }

    /** @scenario "An example taken out after a save stopped half way leaves the new version" */
    it("removes it from the version that save wrote", async () => {
      store.corrections = [CORRECTED];
      const { host } = openOnLabel({ v1: bare, v2: bare, grants: REVIEW_GRANTS });
      await addFromReviews();
      store.failNext = ["monitors.update"];
      await save();
      await user().click(await screen.findByTestId("save-version"));
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(wrote("evaluators.update")[0]).toMatchObject({
        examples: { add: [CORRECTED], remove: [] },
      });

      await closeSaveDialog();
      await removeExample();
      await save();
      expect(await screen.findByTestId("examples-change")).toHaveTextContent("1 example removed");
      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(host.successes).toHaveLength(1));
      expect(wrote("evaluators.update")).toHaveLength(2);
      expect(wrote("evaluators.update")[1]).toMatchObject({
        examples: { add: [], remove: ["annotation_1"] },
      });
    });

    /** @scenario "A save on a label writes the examples the editor shows" */
    it.each([
      {
        has: "an example the latest lacks",
        engines: { v1: taught, v2: bare },
        words: "1 example added, compared with v2",
        examples: { add: [CORRECTED], remove: [] },
      },
      {
        has: "none of the latest one's",
        engines: { v1: bare, v2: taught },
        words: "1 example removed, compared with v2",
        examples: { add: [], remove: ["annotation_1"] },
      },
    ])("says and sends the difference when it has $has", async ({ engines, words, examples }) => {
      openOnLabel(engines);
      await setPrompt("Is {{output}} polite and short?");
      await save();
      expect(await screen.findByTestId("examples-change")).toHaveTextContent(words);
      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
      expect(wrote("evaluators.update")[0]).toMatchObject({ examples });
    });

    /** Picks what the evaluation runs in History, "latest" being no label. */
    async function runVersion(name: RegExp) {
      if (!screen.queryByTestId("pin-version")) {
        await user().click(await screen.findByTestId("pin-version-open"));
      }
      await user().click(within(screen.getByTestId("pin-version")).getByRole("combobox"));
      await user().click(await screen.findByRole("option", { name }));
    }

    /** @scenario "An example taken out stays out after looking at another version" */
    it("leaves it out when the member comes back to the label, and saves without it", async () => {
      openOnLabel({ v1: taught, v2: bare });
      await removeExample();
      await user().click(screen.getByTestId("open-history"));
      await runVersion(/latest/);
      await runVersion(/production/);
      expect(screen.queryByTestId("review-example")).not.toBeInTheDocument();

      await user().click(screen.getByTestId("run-test"));
      await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
      const [sent] = wrote("evaluations.testOnlineEvaluation");
      expect(sent).not.toHaveProperty("draft.engine.examples", [CORRECTED]);
    });

    /** @scenario "The save dialog names an example taught in Review before the editor opened" */
    it("compares with the versions as read again, not the ones kept from before", async () => {
      store.isReadingVersions = true;
      openOnLabel({ v1: bare, v2: bare });
      await screen.findByTestId("judge-prompt");
      store.versions = {
        ...store.versions,
        versions: [{ ...row, id: "v3", version: 3, engine: taught }, ...store.versions.versions],
      };
      store.isReadingVersions = false;
      reread();
      await setPrompt("Is {{output}} polite and short?");
      await save();
      expect(await screen.findByTestId("examples-change")).toHaveTextContent(
        "1 example removed, compared with v3",
      );
      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
      expect(wrote("evaluators.update")[0]).toMatchObject({
        examples: { add: [], remove: ["annotation_1"] },
      });
    });

    /** @scenario "A save on a label compares with the version that is latest by then" */
    it("counts a version another person added since the editor opened", async () => {
      openOnLabel({ v1: taught, v2: taught });
      await setPrompt("Is {{output}} polite and short?");
      await save();
      await screen.findByTestId("save-version-dialog");
      expect(screen.queryByTestId("examples-change")).not.toBeInTheDocument();
      store.versions = {
        ...store.versions,
        versions: [{ ...row, id: "v3", version: 3, engine: bare }, ...store.versions.versions],
      };
      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
      expect(wrote("evaluators.update")[0]).toMatchObject({
        examples: { add: [CORRECTED], remove: [] },
      });
    });

    /** @scenario "An example added while the save dialog is open stays" */
    it("removes the member's own and leaves the one that came since", async () => {
      const theirs = { ...CORRECTED, annotationId: "annotation_theirs" };
      openOnLabel({ v1: taught, v2: taught });
      await removeExample();
      await save();
      await screen.findByTestId("save-version-dialog");
      const engine = { ...bare, examples: [CORRECTED, theirs] };
      store.versions = {
        ...store.versions,
        versions: [{ ...row, id: "v3", version: 3, engine }, ...store.versions.versions],
      };
      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
      expect(wrote("evaluators.update")[0]).toMatchObject({
        examples: { add: [], remove: ["annotation_1"] },
      });
    });

    /** @scenario "The save dialog waits until the examples are compared" */
    it("says it is comparing, and saves once it has", async () => {
      openOnLabel({ v1: taught, v2: bare });
      await setPrompt("Is {{output}} polite and short?");
      store.isReadingVersions = true;
      await save();
      expect(await screen.findByTestId("examples-change")).toHaveTextContent(
        "Comparing with the latest version",
      );
      fireEvent.click(screen.getByTestId("save-version"));
      expect(store.writes).toEqual([]);

      store.isReadingVersions = false;
      fireEvent.change(screen.getByTestId("version-message"), { target: { value: "Shorter" } });
      reread();
      await waitFor(() =>
        expect(screen.getByTestId("examples-change")).toHaveTextContent(
          "1 example added, compared with v2",
        ),
      );
      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    });

    /** @scenario "A save on a label writes nothing while the latest version cannot be read" */
    it("says so and writes nothing", async () => {
      const { host } = openOnLabel({ v1: taught, v2: bare });
      store.failNext = ["evaluators.listVersions"];
      await setPrompt("Is {{output}} polite and short?");
      await save();
      await user().click(await screen.findByTestId("save-version"));
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.fallbackTitle).toBe("Couldn't read the evaluator's latest version");
      expect(store.writes).toEqual([]);

      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    });

    /** @scenario "An example whose correction is gone leaves the draft" */
    it("takes it out when the save is refused, and saves without it", async () => {
      const { host } = openOnLabel({ v1: taught, v2: bare });
      store.failNext = ["evaluators.update"];
      store.failure = new EvaluatorExampleCorrectionGoneError({
        evaluatorId: "evaluator_saved",
        annotationIds: ["annotation_1"],
      });
      await setPrompt("Is {{output}} polite and short?");
      await save();
      await user().click(await screen.findByTestId("save-version"));
      await waitFor(() => expect(host.failures).toHaveLength(1));
      await waitFor(() => expect(screen.queryByTestId("examples-change")).toBeNull());

      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(2));
      expect(wrote("evaluators.update")[1]).not.toHaveProperty("examples");
    });
  });

  /** @scenario "A member who cannot deploy evaluators saves a version without moving the label" */
  it("offers no label move and moves nothing without evaluators:deploy", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
    renderWithMonitorHost(
      <EditOnlineEvaluationScreen />,
      new FakeMonitorHost({
        params: { monitorId: "monitor_1" },
        grants: new Set(["evaluations:view", "evaluations:manage", "cost:view"]),
      }),
    );
    await setPrompt("Is {{output}} polite and short?");
    await save();
    await screen.findByTestId("save-version-dialog");
    expect(screen.queryByTestId("move-label")).not.toBeInTheDocument();
    expect(screen.getByTestId("label-stays")).toHaveTextContent("permission to deploy evaluators");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("evaluators.assignLabel")).toEqual([]);
  });

  /** @scenario "Without analytics:view the decision models are the project's own" */
  it("lists the project's own decision models without asking for the hosted one", async () => {
    store.decision = {
      kind: "ready",
      own: [{ value: "openai/decisions:gpt-6-luna", label: "GPT-6 Luna decisions" }],
      hosted: true,
    };
    renderNew({ grants: new Set(["evaluations:view", "evaluations:manage"]) });
    await pickEngine("decision");
    await user().click(await screen.findByRole("combobox", { name: "Model" }));
    expect(await screen.findByRole("option", { name: /GPT-6 Luna decisions/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /LangWatch Instant/ })).toBeNull();
  });

  /** @scenario "Saving a How to judge change keeps the evaluator's own name" */
  it("leaves the name of a shared evaluator out of the update", async () => {
    store.saved = {
      kind: "found",
      monitor: savedMonitor({
        name: "Checkout politeness",
        evaluator: { ...SAVED_JUDGE, name: "Politeness" },
      }),
    };
    renderEdit();
    await setPrompt("Is {{output}} polite and short?");
    await save();
    await screen.findByTestId("save-version-dialog");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).not.toHaveProperty("name");
    expect(wrote("monitors.update")[0]).toMatchObject({ name: "Checkout politeness" });
  });

  /** @scenario "A version saved from a judge without extra questions clears the ones the latest version has" */
  it("writes null decision asks so the new version does not inherit the latest ones", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
    renderEdit();
    await setPrompt("Is {{output}} polite and short?");
    await save();
    await screen.findByTestId("save-version-dialog");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).toMatchObject({
      id: "evaluator_saved",
      failOn: ["false"],
      decisionAsks: null,
    });
  });

  /** @scenario "Saving a version can move the label the evaluation uses" */
  it("assigns production to the new version", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
    store.versions = {
      versions: [],
      labels: [{ label: "production", version: 2 }],
      availableLabels: ["production"],
    };
    renderEdit();
    await setPrompt("Is {{output}} polite and short?");
    await save();
    await screen.findByTestId("save-version-dialog");
    expect(screen.getByTestId("move-label")).toHaveTextContent("Move production to");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.assignLabel")).toHaveLength(1));
    expect(wrote("evaluators.assignLabel")[0]).toEqual({
      projectId: "proj-1",
      evaluatorId: "evaluator_saved",
      label: "production",
      version: 3,
    });
  });

  /** @scenario "A label move that fails keeps the save open and retries only the move" */
  /** @scenario "Leaving the editor with unsaved changes asks first" */
  it("reports the failed move, then moves the label without a second version", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
    store.versions = {
      versions: [],
      labels: [{ label: "production", version: 2 }],
      availableLabels: ["production"],
    };
    store.assignLabelFailures = 1;
    const { host } = renderEdit();
    await setPrompt("Is {{output}} polite and short?");
    await save();
    await screen.findByTestId("save-version-dialog");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(host.failures[0]?.title).toBe(
      "Couldn't move production to v3, so the new judge is not in use. Save again to finish.",
    );
    expect(host.successes).toEqual([]);
    expect(store.hasUnsavedChanges()).toBe(true);

    // The dialog stays open on a failed move, so the retry is made in it. A click on the page's
    // own Save lands outside the dialog and starts closing it.
    await waitFor(() => expect(screen.getByTestId("save-version")).toBeEnabled());
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(host.successes).toEqual([{ title: "Saved as v3" }]));
    expect(wrote("evaluators.update")).toHaveLength(1);
    expect(wrote("evaluators.assignLabel").map((input) => input.version)).toEqual([3, 3]);
    expect(store.hasUnsavedChanges()).toBe(false);
  });

  describe("when a save changes the query's judge", () => {
    /** What was written, in order; checkUpdate only asks. */
    const written = () =>
      store.writes
        .map((write) => write.procedure)
        .filter((procedure) => procedure !== "evaluators.checkUpdate");
    const PRODUCTION = {
      versions: [],
      labels: [{ label: "production", version: 2 }],
      availableLabels: ["production"],
    };

    async function saveNewJudge() {
      const { host } = renderEdit();
      await setPrompt("Is {{output}} polite and short?");
      await save();
      await screen.findByTestId("save-version-dialog");
      await user().click(screen.getByTestId("save-version"));
      return host;
    }

    async function saveAgain() {
      await waitFor(() => expect(screen.getByTestId("save-version")).toBeEnabled());
      await user().click(screen.getByTestId("save-version"));
    }

    /** @scenario "An evaluation on the latest version is saved before its new judge" */
    it("updates the evaluation, then writes the version", async () => {
      store.saved = { kind: "found", monitor: savedMonitor() };
      const host = await saveNewJudge();
      await waitFor(() => expect(host.successes).toHaveLength(1));
      expect(written()).toEqual(["monitors.update", "evaluators.update"]);
    });

    /** @scenario "An evaluation on the latest version is saved before its new judge" */
    it("does the same for a label that points at no version, then moves the label", async () => {
      store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
      store.versions = { ...PRODUCTION, labels: [] };
      const host = await saveNewJudge();
      await waitFor(() => expect(host.successes).toHaveLength(1));
      expect(written()).toEqual(["monitors.update", "evaluators.update", "evaluators.assignLabel"]);
    });

    /** @scenario "A label move that fails on a judge already running says only that" */
    it("does not say the judge is unused, and Save again still moves the label", async () => {
      store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
      store.versions = { ...PRODUCTION, labels: [] };
      store.assignLabelFailures = 1;
      const host = await saveNewJudge();
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.title).toBe("Couldn't move production to v3. Save again to finish.");

      // The evaluator refetches with the version just written, so its judge is the saved one now.
      const settings = {
        ...SAVED_JUDGE.config.settings,
        prompt: "Is {{output}} polite and short?",
      };
      store.saved = {
        kind: "found",
        monitor: savedMonitor({
          evaluatorLabel: "production",
          evaluator: { ...SAVED_JUDGE, config: { ...SAVED_JUDGE.config, settings } },
        }),
      };
      await saveAgain();
      await waitFor(() => expect(host.successes).toEqual([{ title: "Saved as v3" }]));
      expect(wrote("evaluators.update")).toHaveLength(1);
      expect(wrote("evaluators.assignLabel").map((input) => input.version)).toEqual([3, 3]);
    });

    /** @scenario "A failed move of a label picked in the same save says which judge runs" */
    it("says the new judge is not in use when latest was swapped for an assigned label", async () => {
      store.saved = { kind: "found", monitor: savedMonitor() };
      store.versions = PRODUCTION;
      store.assignLabelFailures = 1;
      const { host } = renderEdit();
      await user().click(screen.getByTestId("open-history"));
      await user().click(await screen.findByTestId("pin-version-open"));
      await user().click(within(screen.getByTestId("pin-version")).getByRole("combobox"));
      await user().click(await screen.findByRole("option", { name: /production/ }));
      const history = screen.getByTestId("version-history");
      await user().click(within(history).getAllByRole("button", { name: "Close" })[0]!);
      await waitFor(() => expect(screen.queryByTestId("version-history")).toBeNull());
      await setPrompt("Is {{output}} polite and short?");
      await save();
      await screen.findByTestId("save-version-dialog");
      await user().click(screen.getByTestId("save-version"));
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.title).toBe(
        "Couldn't move production to v3, so the new judge is not in use. Save again to finish.",
      );
    });

    /** @scenario "An evaluation on a label moves the label last" */
    it("writes the version, updates the evaluation, then moves the label", async () => {
      store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
      store.versions = PRODUCTION;
      const host = await saveNewJudge();
      await waitFor(() => expect(host.successes).toHaveLength(1));
      expect(written()).toEqual(["evaluators.update", "monitors.update", "evaluators.assignLabel"]);
    });

    /** @scenario "A judge that could not be saved says so, and Save again writes it" */
    it("says the judge was not saved, stays open and writes one version on the retry", async () => {
      store.saved = { kind: "found", monitor: savedMonitor() };
      store.failNext = ["evaluators.update"];
      const host = await saveNewJudge();
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.title).toBe(
        "The evaluation was saved, but the judge was not saved. Save again to finish.",
      );
      expect(host.successes).toEqual([]);

      await saveAgain();
      await waitFor(() => expect(host.successes).toEqual([{ title: "Saved as v3" }]));
      expect(written()).toEqual([
        "monitors.update",
        "evaluators.update",
        "monitors.update",
        "evaluators.update",
      ]);
    });

    /** @scenario "A save that stopped half way counts from what it stored" */
    it("counts putting the old name back as a change once the new one is stored", async () => {
      store.saved = { kind: "found", monitor: savedMonitor() };
      store.failNext = ["evaluators.update"];
      const { host } = renderEdit();
      await screen.findByTestId("save-evaluation");
      await name("Kind answers");
      await setPrompt("Is {{output}} polite and short?");
      await save();
      await user().click(await screen.findByTestId("save-version"));
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(store.hasUnsavedChanges()).toBe(true);
      await user().keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("save-version-dialog")).toBeNull());

      await setPrompt("Is {{output}} polite?");
      expect(store.hasUnsavedChanges()).toBe(false);
      await name("Polite answers");
      expect(store.hasUnsavedChanges()).toBe(true);
    });

    /** @scenario "An evaluation that could not be saved leaves its judge alone" */
    it("writes no version when the evaluation on the latest version fails to save", async () => {
      store.saved = { kind: "found", monitor: savedMonitor() };
      store.failNext = ["monitors.update"];
      const host = await saveNewJudge();
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.fallbackTitle).toBe("Couldn't save the online evaluation");
      expect(written()).toEqual(["monitors.update"]);
    });

    /** @scenario "An evaluation on a label that fails to save keeps the version it wrote" */
    it("leaves the label where it is and reuses the version on the retry", async () => {
      store.saved = { kind: "found", monitor: savedMonitor({ evaluatorLabel: "production" }) };
      store.versions = PRODUCTION;
      store.failNext = ["monitors.update"];
      const host = await saveNewJudge();
      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(written()).toEqual(["evaluators.update", "monitors.update"]);

      await saveAgain();
      await waitFor(() => expect(host.successes).toEqual([{ title: "Saved as v3" }]));
      expect(wrote("evaluators.update")).toHaveLength(1);
      expect(wrote("evaluators.assignLabel")).toMatchObject([{ version: 3 }]);
    });
  });

  /** @scenario "An edit that leaves How to judge alone keeps the evaluation's stored settings" */
  it("writes the stored settings back with a renamed evaluation", async () => {
    store.saved = {
      kind: "found",
      monitor: savedMonitor({ parameters: { prompt: "Is {{output}} polite?" } }),
    };
    renderEdit();
    await waitFor(() =>
      expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Polite answers"),
    );
    await name("Polite replies");
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      name: "Polite replies",
      settings: { prompt: "Is {{output}} polite?" },
    });
  });

  /** @scenario "Changing only the query writes no evaluator version" */
  it("updates the query and leaves the evaluator alone", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    await user().click(screen.getByText("Query", { selector: "span" }));
    fireEvent.change(screen.getByTestId("query-statement"), { target: { value: FILTERED } });
    await waitFor(() => expect(screen.getByTestId("save-evaluation")).toBeEnabled());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(screen.queryByTestId("save-version-dialog")).not.toBeInTheDocument();
    expect(wrote("evaluators.update")).toEqual([]);
    expect(wrote("monitors.update")[0]).toMatchObject({ query: FILTERED });
  });

  /** @scenario "Follow-up actions say they cannot be set up yet" */
  it("shows the follow-up actions disabled, with a line saying why", () => {
    renderNew();
    const row = screen.getByTestId("follow-up-actions");
    for (const box of within(row).getAllByRole("checkbox")) expect(box).toBeDisabled();
    expect(row).toHaveTextContent("These cannot be set up here yet.");
    expect(row).toHaveTextContent(/^Follow-up/);
    expect(row).not.toHaveTextContent("Follow-up actions");
  });

  /** @scenario "Uses version picks the label the evaluation follows" */
  it("saves the label pinned from History", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    store.versions = {
      versions: [],
      labels: [
        { label: "production", version: 2 },
        { label: "staging", version: 3 },
      ],
      availableLabels: ["production", "staging"],
    };
    renderEdit();
    expect(screen.queryByTestId("uses-version")).toBeNull();
    await user().click(screen.getByTestId("open-history"));
    await user().click(await screen.findByTestId("pin-version-open"));
    await user().click(within(screen.getByTestId("pin-version")).getByRole("combobox"));
    await user().click(await screen.findByRole("option", { name: /staging/ }));
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({ evaluatorLabel: "staging" });
  });

  /** @scenario "History lists the versions and compares one with the version before" */
  it("compares v2 with v1 word by word", async () => {
    store.saved = { kind: "found", monitor: savedMonitor() };
    const version = (number: number, prompt: string) => ({
      id: `v${number}`,
      version: number,
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5", prompt },
      },
      engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] },
      commitMessage: number === 2 ? "Ask for short answers" : null,
      author: { name: "Ada", email: null },
      authorKind: "user",
      createdAt: new Date("2026-12-12T10:00:00Z"),
      labels: [],
    });
    store.versions = {
      versions: [
        version(2, "Is {{output}} polite and short?"),
        version(1, "Is {{output}} polite?"),
      ],
      labels: [],
      availableLabels: [],
    };
    renderEdit();
    await user().click(screen.getByTestId("open-history"));
    const history = await screen.findByTestId("evaluation-versions");
    expect(within(history).getByText("Ask for short answers")).toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Compare v2 with the version before" }));
    expect(screen.getByText("What v2 changed")).toBeInTheDocument();
    expect(screen.getByText("Against v1: Ask for short answers")).toBeInTheDocument();
    expect(screen.getByText(/and short/)).toBeInTheDocument();
  });
});

describe("given the micro-batch is on for the project", () => {
  const MATCHED = "SELECT TraceId, TotalPromptTokenCount > 50000 AS matched FROM traces";

  function renderWithMicrobatch(host?: { params: Record<string, string> }) {
    const screenElement = host ? <EditOnlineEvaluationScreen /> : <NewOnlineEvaluationScreen />;
    return renderWithMonitorHost(
      screenElement,
      new FakeMonitorHost({ ...host, grants: EDITOR_GRANTS, editorEnabled: true }),
    );
  }

  async function writeStatement(statement: string) {
    await user().click(screen.getByText("Query", { selector: "span" }));
    fireEvent.change(screen.getByTestId("query-statement"), { target: { value: statement } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
  }

  /** @scenario "The editor offers Query result" */
  it("offers Query result beside Exact match and Text rules", async () => {
    renderWithMicrobatch();
    await pickEngine("exact_checks");
    const picker = screen.getByTestId("exact-check-picker");
    for (const name of ["Exact match", "Text rules", "Query result"]) {
      expect(within(picker).getByRole("radio", { name })).toBeEnabled();
    }
  });

  /** @scenario "Query result over the default query asks for a true or false column" */
  it("asks for a true or false column instead of matching on the input", async () => {
    renderWithMicrobatch();
    await name("Token spike");
    await pickEngine("query");
    await user().click(screen.getByText("Simple", { selector: "span" }));
    const sentence = screen.getByTestId("plain-words-sentence");
    expect(sentence).toHaveTextContent(
      "Every trace from your live application, not tests or simulations, needs a true or false column to be matched, such as a condition AS matched.",
    );
    expect(sentence).not.toHaveTextContent("CapturedInput");

    await save();
    expect(store.writes).toEqual([]);
    expect(
      screen.getByText("input is text, not true or false. Pick a column that is true or false."),
    ).toBeInTheDocument();

    await user().click(screen.getByText("Score", { selector: "span" }));
    await user().click(screen.getByText("Simple", { selector: "span" }));
    expect(screen.getByTestId("plain-words-sentence")).toHaveTextContent(
      "Every trace from your live application, not tests or simulations, needs a number column to be scored, such as a count AS score.",
    );
  });

  /** @scenario "The plain-words sentence fits the engine picked" */
  it("says the judge or the code reads the variables, or when the query matches", async () => {
    renderWithMicrobatch();
    await writeStatement(MATCHED);
    const sentence = async () => {
      await user().click(screen.getByText("Simple", { selector: "span" }));
      return screen.getByTestId("plain-words-sentence");
    };

    await pickEngine("llm_judge");
    expect(await sentence()).toHaveTextContent("the judge reads");
    await pickEngine("code");
    expect(await sentence()).toHaveTextContent("the code reads");
    await pickEngine("query");
    expect(await sentence()).toHaveTextContent(
      "Every trace is matched when TotalPromptTokenCount > 50000.",
    );
    expect(await sentence()).not.toHaveTextContent("judge");
    expect(await sentence()).not.toHaveTextContent("as matched");

    await user().click(screen.getByText("Score", { selector: "span" }));
    expect(await sentence()).toHaveTextContent(
      "Every trace is scored by TotalPromptTokenCount > 50000.",
    );
  });

  /** @scenario "Query result reads Matched or No match from a column the query selects" */
  it("reads matched as Matched or No match, a match failing, with no model and no cap", async () => {
    renderWithMicrobatch();
    await writeStatement(MATCHED);
    await pickEngine("query");

    const body = screen.getByTestId("query-judge-body");
    expect(body).toHaveTextContent("No model is called");
    expect(screen.getByTestId("query-column")).toHaveValue("matched");
    expect(within(body).getByText("Matched or No match", { selector: "span" })).toBeVisible();
    const failOnMatch = screen.getByTestId("query-fail-on-match");
    expect(within(failOnMatch).getByRole("checkbox")).toBeChecked();
    expect(failOnMatch).toHaveTextContent("Matched counts as a fail");
    expect(screen.getByTestId("query-result-matched")).toHaveAttribute("data-fail", "true");
    expect(screen.getByTestId("query-result-no-match")).toHaveAttribute("data-fail", "false");

    await user().click(within(failOnMatch).getByRole("checkbox"));
    expect(screen.getByTestId("query-result-matched")).toHaveAttribute("data-fail", "false");
    expect(screen.getByTestId("query-result-no-match")).toHaveAttribute("data-fail", "true");
    await waitFor(() =>
      expect(store.estimated.at(-1)).toMatchObject({ engine: { kind: "query" } }),
    );
    expect(screen.queryByTestId("daily-cap")).not.toBeInTheDocument();
  });

  /** @scenario "Query result reads Matched or No match from a column the query selects" */
  it("saves past a daily cap typed before Query result hid it", async () => {
    renderWithMicrobatch();
    await name("Token spike");
    await writeStatement(MATCHED);
    await pickEngine("llm_judge");
    fireEvent.change(screen.getByTestId("daily-cap"), { target: { value: "abc" } });
    await pickEngine("query");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({ dailyCapUsd: null });
  });

  /** @scenario "A deterministic score reads a numeric column" */
  it("saves a langwatch/query evaluator reading tokens as a score", async () => {
    renderWithMicrobatch();
    await name("Token spike");
    await writeStatement("SELECT TraceId, TotalPromptTokenCount AS tokens FROM traces");
    await pickEngine("query");
    await user().click(
      within(screen.getByTestId("query-judge-body")).getByText("Score", { selector: "span" }),
    );
    expect(screen.getByTestId("query-column")).toHaveValue("tokens");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      type: "evaluator",
      config: {
        evaluatorType: "langwatch/query",
        settings: { resultType: "score", column: "tokens", failOnMatch: true },
      },
    });
    expect(wrote("monitors.create")[0]).toMatchObject({ checkType: "langwatch/query" });
  });

  /** @scenario "A deterministic column follows the query when the query stops selecting it" */
  it("moves the result column to one the edited query selects", async () => {
    renderWithMicrobatch();
    await name("Token spike");
    await writeStatement("SELECT TraceId, TotalPromptTokenCount AS tokens FROM traces");
    await pickEngine("query");
    expect(screen.getByTestId("query-column")).toHaveValue("tokens");
    await writeStatement("SELECT TraceId, TotalPromptTokenCount > 50000 AS matched FROM traces");
    expect(screen.getByTestId("query-column")).toHaveValue("matched");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: { evaluatorType: "langwatch/query", settings: { column: "matched" } },
    });
  });

  /** @scenario "A deterministic column the form moved to stays when the old column comes back" */
  it("keeps the column it moved to when the query selects the old one again", async () => {
    renderWithMicrobatch();
    await name("Token spike");
    await writeStatement("SELECT TraceId, TotalPromptTokenCount AS tokens FROM traces");
    await pickEngine("query");
    await writeStatement("SELECT TraceId, TotalPromptTokenCount > 50000 AS matched FROM traces");
    expect(screen.getByTestId("query-column")).toHaveValue("matched");
    await writeStatement(
      "SELECT TraceId, TotalPromptTokenCount AS tokens, TotalPromptTokenCount > 50000 AS matched FROM traces",
    );
    expect(screen.getByTestId("query-column")).toHaveValue("matched");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: { evaluatorType: "langwatch/query", settings: { column: "matched" } },
    });
  });

  /** @scenario "A deterministic column the query does not select is refused" */
  it("refuses a query that selects only TraceId", async () => {
    renderWithMicrobatch();
    await name("Token spike");
    await writeStatement("SELECT TraceId FROM traces");
    await pickEngine("query");
    await save();
    expect(store.writes).toEqual([]);
    expect(
      screen.getByText(
        "Select a column for the result in the query, such as a condition AS matched.",
      ),
    ).toBeInTheDocument();
  });

  /** @scenario "A deterministic query without TraceId is refused" */
  it("refuses a query that does not select TraceId", async () => {
    renderWithMicrobatch();
    await name("Token spike");
    await writeStatement("SELECT TotalPromptTokenCount > 50000 AS matched FROM traces");
    await pickEngine("query");
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByText(TRACE_ID_MISSING.message)).toBeInTheDocument();
  });

  /** @scenario "A saved deterministic evaluation opens with its column and result type" */
  /** @scenario "A saved query result evaluation opens on Query result" */
  it("opens a saved deterministic evaluation on its column, where a match passes", () => {
    store.saved = {
      kind: "found",
      monitor: savedMonitor({
        query: MATCHED,
        checkType: "langwatch/query",
        evaluator: {
          ...SAVED_JUDGE,
          config: {
            evaluatorType: "langwatch/query",
            settings: { resultType: "matched", column: "matched", failOnMatch: false },
          },
          engine: { kind: "query", resultType: "matched", column: "matched", failOnMatch: false },
        },
      }),
    };
    renderWithMicrobatch({ params: { monitorId: "monitor_1" } });
    expect(screen.getByTestId("engine-exact_checks")).toHaveAttribute("aria-pressed", "true");
    const picker = screen.getByTestId("exact-check-picker");
    expect(within(picker).getByRole("radio", { name: "Query result" })).toBeChecked();
    expect(screen.getByTestId("query-column")).toHaveValue("matched");
    expect(
      within(screen.getByTestId("query-fail-on-match")).getByRole("checkbox"),
    ).not.toBeChecked();
  });

  /** @scenario "Test it shows Matched and No match without a model call" */
  it("shows Matched and No match for each trace at no cost", async () => {
    store.test = {
      kind: "answer",
      result: {
        ...TEST_RESULT,
        traces: [
          {
            ...TEST_RESULT.traces[0],
            variables: { matched: 1 },
            passed: false,
            label: "Matched",
            costUsd: 0,
          },
          {
            ...TEST_RESULT.traces[1],
            variables: { matched: 0 },
            passed: true,
            label: "No match",
            costUsd: 0,
          },
        ],
        totalCostUsd: 0,
        hasMore: false,
      },
    };
    renderWithMicrobatch();
    await writeStatement(MATCHED);
    await pickEngine("query");
    await user().click(screen.getByTestId("run-test"));

    const rows = await screen.findByTestId("test-rows");
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      draft: {
        query: MATCHED,
        evaluatorType: "langwatch/query",
        engine: { kind: "query", column: "matched" },
      },
    });
    expect(
      within(rows)
        .getAllByTestId("test-verdict")
        .map((chip) => chip.textContent),
    ).toEqual(["Matched", "No match"]);
    expect(screen.getByTestId("test-summary")).toHaveTextContent("$0.00");
  });

  describe("and an evaluation that runs after another one", () => {
    /** @scenario "The editor greys out an evaluation that would loop" */
    it("greys out an evaluation that already runs after this one", async () => {
      store.saved = { kind: "found", monitor: savedMonitor({ name: "Task resolved" }) };
      store.projectMonitors = [
        { id: "monitor_1", name: "Task resolved", matchPlan: null },
        { id: "monitor_why", name: "Why not resolved", matchPlan: { runsAfter: ["monitor_1"] } },
        { id: "monitor_tone", name: "Tone", matchPlan: null },
      ];
      renderWithMicrobatch({ params: { monitorId: "monitor_1" } });

      await user().click(await screen.findByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user().selectOptions(within(form).getByLabelText("Field"), "evaluation");

      const picker = within(form).getByLabelText("Evaluation");
      const why = within(picker).getByRole("option", { name: /Why not resolved/ });
      expect(why).toBeDisabled();
      expect(why).toHaveTextContent("(would loop)");
      expect(why).toHaveAttribute("title", "Would loop: it already runs after this one");
      expect(within(picker).getByRole("option", { name: "Tone" })).toBeEnabled();
      expect(within(picker).queryByRole("option", { name: "Task resolved" })).toBeNull();
    });

    /** @scenario "The editor says when it could not load the other evaluations and retries" */
    it("shows an inline error with Retry when the evaluations could not be read", async () => {
      store.isProjectMonitorsFailed = true;
      renderWithMicrobatch();

      await user().click(await screen.findByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user().selectOptions(within(form).getByLabelText("Field"), "evaluation");

      const failed = within(form).getByTestId("upstream-load-failed");
      expect(failed).toHaveTextContent("Couldn't load the other evaluations.");
      await user().click(within(failed).getByRole("button", { name: "Retry" }));
      expect(store.refetched).toContain("monitors.getAllForProject");
    });

    /** @scenario "A save the server refuses for a loop names the evaluation in the editor" */
    it("shows the loop the server refused instead of a generic failure", async () => {
      const message =
        "This would loop: Task resolved already runs after this evaluation. Remove the condition on its result.";
      store.projectMonitors = [{ id: "monitor_task", name: "Task resolved", matchPlan: null }];
      store.monitorCreateRefusal = {
        data: {
          error: {
            code: "validation_error",
            httpStatus: 422,
            meta: { issues: [{ field: "query", code: "query_dependency_cycle", message }] },
          },
        },
      };
      const host = new FakeMonitorHost({ grants: EDITOR_GRANTS, editorEnabled: true });
      renderWithMonitorHost(<NewOnlineEvaluationScreen />, host);
      await name("Why not resolved");
      await writeStatement(
        `SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE ${AFTER_TASK_RESOLVED}`,
      );
      await pickEngine("llm_judge");
      await save();

      expect(await screen.findByTestId("save-issues")).toHaveTextContent(message);
      expect(host.failures).toEqual([]);
    });

    /** @scenario "A refused loop can be saved again once the other evaluation changed" */
    it("lets Save try again, and an edit forgets the refusal", async () => {
      const message =
        "This would loop: Task resolved already runs after this evaluation. Remove the condition on its result.";
      const statement = `SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE ${AFTER_TASK_RESOLVED}`;
      store.projectMonitors = [{ id: "monitor_task", name: "Task resolved", matchPlan: null }];
      store.monitorCreateRefusal = {
        data: {
          error: {
            code: "validation_error",
            httpStatus: 422,
            meta: { issues: [{ field: "query", code: "query_dependency_cycle", message }] },
          },
        },
      };
      const host = new FakeMonitorHost({ grants: EDITOR_GRANTS, editorEnabled: true });
      renderWithMonitorHost(<NewOnlineEvaluationScreen />, host);
      await name("Why not resolved");
      await writeStatement(statement);
      await pickEngine("llm_judge");
      await save();
      expect(await screen.findByTestId("save-issues")).toHaveTextContent(message);

      await writeStatement(`${statement} AND SpanCount > 0`);
      await writeStatement(statement);
      expect(screen.queryByText(message)).toBeNull();

      store.monitorCreateRefusal = undefined;
      await save();
      await waitFor(() => expect(wrote("monitors.create").length).toBeGreaterThan(0));
    });

    /** @scenario "A refused loop on a changed judge still asks for a version message" */
    it("opens the version dialog when Save is pressed again after a refusal", async () => {
      const message =
        "This would loop: Task resolved already runs after this evaluation. Remove the condition on its result.";
      store.saved = { kind: "found", monitor: savedMonitor() };
      store.monitorUpdateRefusal = {
        data: {
          error: {
            code: "validation_error",
            httpStatus: 422,
            meta: { issues: [{ field: "query", code: "query_dependency_cycle", message }] },
          },
        },
      };
      renderEdit();
      await setPrompt("Is {{output}} polite and short?");
      await save();
      await screen.findByTestId("save-version-dialog");
      await user().click(screen.getByTestId("save-version"));
      expect(await screen.findByTestId("save-issues")).toHaveTextContent(message);
      await user().keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("save-version-dialog")).toBeNull());

      await setPrompt("Is {{output}} polite, short and kind?");
      await save();
      expect(await screen.findByTestId("save-version-dialog")).toBeInTheDocument();
    });

    /** @scenario "The editor reads what a query runs after from the server's parse" */
    it("runs a score condition after Task resolved, and a NOT IN after nothing", async () => {
      store.projectMonitors = [{ id: "monitor_task", name: "Task resolved", matchPlan: null }];
      renderWithMicrobatch();
      await name("Why it scored low");
      await writeStatement(
        `SELECT TraceId, CapturedOutput AS output FROM traces WHERE ${TASK_SCORED_LOW}`,
      );
      await user().click(screen.getByText("Variables", { selector: "span" }));
      expect(await screen.findByTestId("variables-upstream")).toHaveTextContent(
        "From Task resolved",
      );
      expect(screen.getByTestId("variable-name-upstream_result")).toBeInTheDocument();
      await pickEngine("llm_judge");
      await setPrompt("Task resolved said {{upstream_result}}. Why, given {{output}}?");

      await writeStatement(
        `SELECT TraceId, CapturedOutput AS output FROM traces WHERE ${TASK_NEVER_JUDGED}`,
      );
      await user().click(screen.getByText("Variables", { selector: "span" }));
      await waitFor(() => expect(screen.queryByTestId("variables-upstream")).toBeNull());
      await save();
      expect(await screen.findByText(/which the query does not select/)).toHaveTextContent(
        "upstream_result",
      );
      expect(wrote("monitors.create")).toEqual([]);

      await writeStatement(
        `SELECT TraceId, CapturedOutput AS output FROM traces WHERE ${TASK_SCORED_LOW}`,
      );
      await save();
      await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    });

    /** @scenario "A query that runs after another evaluation says when it runs and what the judge can read" */
    it("lets the prompt read {{upstream_result}} and saves", async () => {
      store.projectMonitors = [{ id: "monitor_task", name: "Task resolved", matchPlan: null }];
      renderWithMicrobatch();
      await name("Why not resolved");
      await writeStatement(
        `SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE ${AFTER_TASK_RESOLVED}`,
      );
      await pickEngine("llm_judge");
      await setPrompt("Task resolved said {{upstream_result}}. Why, given {{output}}?");
      await save();

      await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
      expect(screen.queryByText(/which the query does not select/)).toBeNull();
    });
  });
});

/** A follow-up actions row as a peer lends it: it registers a save that resolves or refuses. */
function lendFollowUps({
  refuses,
  blocked = false,
  editorEnabled = false,
  until,
}: {
  refuses: boolean;
  blocked?: boolean;
  editorEnabled?: boolean;
  until?: Promise<void>;
}) {
  const saves: { monitorId: string; name: string }[] = [];
  const shown: {
    showIssues: boolean;
    answers?: OnlineEvaluationFollowUpActionsProps["answers"];
    setChanged?: OnlineEvaluationFollowUpActionsProps["onChangedChange"];
  } = { showIssues: false };
  function LentRow({
    registerSave,
    onBlockedChange,
    onChangedChange,
    showIssues,
    answers,
  }: OnlineEvaluationFollowUpActionsProps) {
    registerSave(async (saved) => {
      saves.push(saved);
      await until;
      if (refuses) throw new Error("refused");
    });
    shown.showIssues = showIssues;
    shown.answers = answers;
    shown.setChanged = onChangedChange;
    useEffect(() => onBlockedChange(blocked), [onBlockedChange]);
    return <span>the lent follow-up actions</span>;
  }
  const services: UiHostServices = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: () => void 0,
    }),
    declarations: uiDeclarations([
      ...MONITOR_TEST_LENDERS,
      {
        name: "automation",
        installation: {
          capabilities: {},
          lends: [
            {
              token: OnlineEvaluationFollowUpActionsToken,
              load: async () => ({ default: LentRow }),
            },
          ],
        },
      },
    ]),
  };
  const rendered = renderWithMonitorHost(
    <UiHostServicesContextProvider value={services}>
      <NewOnlineEvaluationScreen />
    </UiHostServicesContextProvider>,
    new FakeMonitorHost({ grants: EDITOR_GRANTS, editorEnabled }),
  );
  return { ...rendered, saves, shown };
}

describe("given a peer lends the follow-up actions row", () => {
  /** @scenario "The evaluation does not save while a follow-up action is blocked" */
  it("saves nothing and asks to fix the marked fields while the row is blocked", async () => {
    const { host, saves, shown } = lendFollowUps({ refuses: false, blocked: true });
    await screen.findByText("the lent follow-up actions");
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();

    expect(await screen.findByTestId("save-issues")).toHaveTextContent(
      "Fix the marked fields to save.",
    );
    expect(shown.showIssues).toBe(true);
    expect(saves).toEqual([]);
    expect(host.successes).toEqual([]);
    expect(host.navigations).toEqual([]);
  });

  /** @scenario "A ticked follow-up action that is not saved counts as an unsaved change" */
  it("asks before leaving while the lent row holds a change, and not once it is gone", async () => {
    const { shown } = lendFollowUps({ refuses: false });
    await screen.findByText("the lent follow-up actions");
    expect(store.hasUnsavedChanges()).toBe(false);

    act(() => shown.setChanged?.(true));
    expect(store.hasUnsavedChanges()).toBe(true);
    act(() => shown.setChanged?.(false));
    expect(store.hasUnsavedChanges()).toBe(false);
  });

  /** @scenario "The follow-up actions follow what the judge answers with" */
  it("tells the lent row whether results carry a score or a pass or fail", async () => {
    const { shown } = lendFollowUps({ refuses: false, editorEnabled: true });
    await screen.findByText("the lent follow-up actions");
    await pickEngine("llm_judge");
    expect(shown.answers).toBe("verdict");
    await pickResultType("Score");
    expect(shown.answers).toBe("score");
    await pickEngine("query");
    expect(shown.answers).toBe("verdict");
    await user().click(screen.getByText("Score", { selector: "span" }));
    expect(shown.answers).toBe("score");
    for (const engine of ["pii", "code"]) {
      await pickEngine(engine);
      expect(shown.answers).toBeUndefined();
    }
  });

  /** @scenario "A lent row replaces the disabled follow-up actions" */
  it("draws the lent row in place of the disabled actions", async () => {
    lendFollowUps({ refuses: false });
    const row = screen.getByTestId("follow-up-actions");
    expect(await within(row).findByText("the lent follow-up actions")).toBeInTheDocument();
    expect(row).not.toHaveTextContent("These cannot be set up here yet.");
  });

  it("runs the lent save with the new evaluation's id and name, then returns to the list", async () => {
    const { host, saves } = lendFollowUps({ refuses: false });
    await screen.findByText("the lent follow-up actions");
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();

    await waitFor(() => expect(host.navigations).toEqual(["/web-app/online-evaluations"]));
    expect(saves).toEqual([{ monitorId: expect.any(String), name: "Polite answers" }]);
  });

  /** @scenario "Save stays busy while the follow-up actions save" */
  it("creates one evaluation when Save is pressed again before the follow-up save settles", async () => {
    let settle: () => void = () => undefined;
    const until = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const { host, saves } = lendFollowUps({ refuses: false, until });
    await screen.findByText("the lent follow-up actions");
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();
    await waitFor(() => expect(saves).toHaveLength(1));
    await save();

    expect(wrote("monitors.create")).toHaveLength(1);
    expect(host.navigations).toEqual([]);
    settle();
    await waitFor(() => expect(host.navigations).toEqual(["/web-app/online-evaluations"]));
    expect(wrote("monitors.create")).toHaveLength(1);
  });

  /** @scenario "A failed follow-up save keeps the evaluation saved and says so" */
  it("says the follow-up actions were not saved and opens the saved evaluation", async () => {
    const { host } = lendFollowUps({ refuses: true });
    await screen.findByText("the lent follow-up actions");
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();

    await waitFor(() =>
      expect(host.failures).toEqual([
        {
          error: expect.any(Error),
          fallbackTitle: "Couldn't save the follow-up actions",
          title: "Couldn't save the follow-up actions",
        },
      ]),
    );
    expect(host.successes).toEqual([{ title: "Online evaluation saved" }]);
    expect(host.navigations.at(-1)).toMatch(/^\/web-app\/online-evaluations\/.+\/edit$/);
  });
});

describe("given PII detection", () => {
  const MANAGER_GRANTS = new Set([...EDITOR_GRANTS, "project:manage"]);

  /** @scenario "Picking PII detection shows what it looks for" */
  it("ticks names, locations, emails and phone numbers at 0.5", async () => {
    renderNew();
    await pickEngine("pii");

    for (const kind of ["person", "location", "email_address", "phone_number"]) {
      expect(within(screen.getByTestId(`pii-kind-${kind}`)).getByRole("checkbox")).toBeChecked();
    }
    expect(screen.getByTestId("pii-threshold")).toHaveValue(0.5);
  });

  /** @scenario "The cost of PII detection never reads as a floor" */
  it("shows the cost without at least when the calls are a floor", async () => {
    store.estimate = {
      valid: true,
      window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
      traces: { perDay: 200, isAtLeast: true },
      matched: { perDay: 180, isAtLeast: true },
      calls: { perDay: 180, isAtLeast: true },
      costPerCallUsd: 0.01,
      costPerDayUsd: 1.8,
      pricing: { basis: "model_rate", tokensPerCall: 900, sizedFrom: "sample" },
      countedAt: "2026-12-13T00:00:00Z",
      isCached: false,
    };
    renderNew();
    await pickEngine("pii");

    const strip = screen.getByTestId("cost-strip");
    await waitFor(() => expect(strip).toHaveTextContent("$1.80 a day"), { timeout: 3_000 });
    expect(strip).toHaveTextContent("at least 180 a day");
    expect(strip).not.toHaveTextContent("at least $1.80");
  });

  /** @scenario "With redaction off the note offers to turn it on" */
  it("says redaction is off and offers Turn on redaction", async () => {
    renderNew({ grants: MANAGER_GRANTS });
    await pickEngine("pii");

    const note = screen.getByTestId("pii-redaction-note");
    expect(note).toHaveTextContent("PII redaction is off for this project.");
    expect(note).toHaveTextContent("replaces personal data as traces arrive, before it is stored");
    expect(note).toHaveTextContent("Strict also covers names and addresses");
    expect(within(note).getByTestId("pii-turn-on-redaction")).toHaveTextContent(
      "Turn on redaction",
    );
  });

  /** @scenario "Turn on redaction switches the project to Essential and lands in Data privacy" */
  it("confirms, turns redaction on and lands in Data privacy", async () => {
    const { host } = renderNew({ grants: MANAGER_GRANTS });
    await pickEngine("pii");
    await user().click(screen.getByTestId("pii-turn-on-redaction"));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "replaces emails, phone numbers, card numbers, IP addresses and national IDs",
    );
    expect(dialog).toHaveTextContent("at no cost");
    await user().click(within(dialog).getByRole("button", { name: "Turn on redaction" }));

    expect(wrote("dataPrivacy.turnOnPiiRedaction")).toEqual([{ projectId: "proj-1" }]);
    expect(store.invalidated).toEqual([
      "dataPrivacy.getPiiRedactionLevel",
      "dataPrivacy.getSnapshot",
      "dataPrivacy.getOrganizationSnapshot",
    ]);
    expect(host.navigations).toEqual(["/settings/data-privacy"]);
  });

  /** @scenario "Turn on redaction that fails says so and stays in the editor" */
  it("shows a failure notice and stays with the draft", async () => {
    store.turnOnRefusal = new Error("forbidden");
    const { host } = renderNew({ grants: MANAGER_GRANTS });
    await name("Personal data");
    await pickEngine("pii");
    await user().click(screen.getByTestId("pii-turn-on-redaction"));
    const dialog = await screen.findByRole("dialog");
    await user().click(within(dialog).getByRole("button", { name: "Turn on redaction" }));

    expect(host.failures).toEqual([
      { error: store.turnOnRefusal, fallbackTitle: "Couldn't turn on PII redaction" },
    ]);
    expect(host.navigations).toEqual([]);
    expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Personal data");
    expect(screen.getByTestId("pii-body")).toBeInTheDocument();
  });

  /** @scenario "A member who cannot manage the project is sent to Data privacy instead" */
  it("asks a project admin and links to Data privacy, with no button", async () => {
    renderNew();
    await pickEngine("pii");

    const note = screen.getByTestId("pii-redaction-note");
    expect(note).toHaveTextContent("Ask a project admin to turn it on in Data privacy.");
    expect(within(note).getByTestId("pii-data-privacy-link")).toHaveAttribute(
      "href",
      "/settings/data-privacy",
    );
    expect(screen.queryByTestId("pii-turn-on-redaction")).toBeNull();
  });

  /** @scenario "With Essential on the note says names are kept as sent" */
  it("says emails and IDs are replaced and names are kept as sent", async () => {
    store.piiLevel = "ESSENTIAL";
    renderNew({ grants: MANAGER_GRANTS });
    await pickEngine("pii");

    const note = screen.getByTestId("pii-redaction-note");
    expect(note).toHaveTextContent("Emails, phone numbers, card numbers and IDs are replaced");
    expect(note).toHaveTextContent("Person names and addresses are kept as sent");
    expect(within(note).getByTestId("pii-data-privacy-link")).toHaveTextContent(
      "Change it in Data privacy",
    );
    expect(screen.queryByTestId("pii-turn-on-redaction")).toBeNull();
  });

  /** @scenario "With Strict on the note says stored traces hold markers, not values" */
  it("says stored traces hold markers, each still found, and Save stays available", async () => {
    store.piiLevel = "STRICT";
    renderNew({ grants: MANAGER_GRANTS });
    await name("Personal data");
    await pickEngine("pii");

    const note = screen.getByTestId("pii-redaction-note");
    expect(note).toHaveTextContent("markers such as [PERSON]");
    expect(note).toHaveTextContent("Each marker still counts as found.");
    await save();
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: { evaluatorType: "presidio/pii_detection" },
    });
  });

  /** @scenario "A redaction level that cannot be read shows no note" */
  it("shows no note and keeps the body", async () => {
    store.piiLevel = "fail";
    renderNew({ grants: MANAGER_GRANTS });
    await pickEngine("pii");

    expect(screen.queryByTestId("pii-redaction-note")).toBeNull();
    expect(screen.getByTestId("pii-body")).toBeInTheDocument();
  });

  /** @scenario "Saving a new PII evaluation shows its price first" */
  it("shows the price on Save, and writes only once confirmed", async () => {
    renderNew();
    await name("Personal data");
    await pickEngine("pii");
    await save();

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent("$0.50 per 1M characters");
    expect(store.writes).toEqual([]);
    await user().click(within(dialog).getByRole("button", { name: "Switch on" }));
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
  });

  /** @scenario "Where PII detection has no price it is switched on without a question" */
  it("saves no yes when Save was pressed before the server said there is no price", async () => {
    renderNew();
    await name("Personal data");
    await pickEngine("pii");
    store.piiTerms = { kind: "kept_free", pausedUntil: null };
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });

  /** @scenario "Turning an evaluation into PII detection asks for the price, then for the version" */
  it("asks the price of an edit before its version, and saves with the yes", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ enabled: true }) };
    renderEdit();
    await pickEngine("pii");
    await save();

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent("Switch on PII detection?");
    expect(screen.queryByTestId("save-version-dialog")).toBeNull();
    await user().click(screen.getByTestId("pii-switch-on"));
    await screen.findByTestId("save-version-dialog");
    expect(store.writes).toEqual([]);
    await user().click(screen.getByTestId("save-version"));

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
  });

  const savePausedAsPii = async ({ guardrailEvaluatorId }: { guardrailEvaluatorId: string }) => {
    store.saved = { kind: "found", monitor: savedMonitor({ enabled: false }) };
    store.guardrails = [
      { id: "gr_1", evaluatorId: guardrailEvaluatorId, evaluatorLabel: null, usesMonitor: false },
    ];
    renderEdit();
    await pickEngine("pii");
    await save();
    await user().click(await screen.findByTestId("save-version"));
  };

  /** @scenario "The editor counts the gateway guardrails that name the evaluator" */
  it("asks the price of a paused evaluation when a guardrail names its evaluator", async () => {
    await savePausedAsPii({ guardrailEvaluatorId: "evaluator_saved" });
    await screen.findByTestId("pii-price-dialog");
    expect(store.writes).toEqual([]);
    await user().click(screen.getByTestId("pii-switch-on"));

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
  });

  /** @scenario "The editor counts the gateway guardrails that name the evaluator" */
  it("asks no price of a paused evaluation when the guardrail names another", async () => {
    await savePausedAsPii({ guardrailEvaluatorId: "evaluator_other" });

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });

  /** @scenario "A deployment with no PII model says so and Save is refused" */
  it("says the model is not set up, how to set it up, and Save writes nothing", async () => {
    store.piiUnavailable = {
      reason: "PII detection runs on the LangWatch PII model, which is not set up on this server.",
      howToEnable: "Set PII_REDACTION_MODEL_ENDPOINT to the model's address and restart LangWatch.",
    };
    renderNew();
    await name("Personal data");
    await pickEngine("pii");

    const unavailable = screen.getByTestId("pii-unavailable");
    expect(unavailable).toHaveTextContent("which is not set up on this server.");
    expect(unavailable).toHaveTextContent("Set PII_REDACTION_MODEL_ENDPOINT");
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByTestId("pii-body")).toHaveTextContent("PII detection cannot run here.");
  });

  describe("when no admin has accepted the price of PII checks", () => {
    beforeEach(() => {
      store.piiTerms = {
        kind: "not_accepted",
        monthlyMaximumNanoUsd: 100_000_000_000,
        pausedUntil: null,
      };
      store.piiUnavailable = {
        reason: "PII checks are a paid feature on this plan.",
        howToEnable: "An organization admin can accept the price in Settings, Data privacy.",
        link: { label: "Open Data privacy", href: "/settings/data-privacy" },
      };
    });
    const saveNew = async (grants: ReadonlySet<string>) => {
      renderNew({ grants });
      await name("Personal data");
      await pickEngine("pii");
      expect(screen.queryByTestId("pii-unavailable")).toBeNull();
      await save();
      return screen.findByTestId("pii-price-dialog");
    };

    /** @scenario "An admin accepts the price for the organization where a check is switched on" */
    it("accepts the price on an admin's click, then writes the evaluation", async () => {
      const dialog = await saveNew(new Set([...EDITOR_GRANTS, "organization:manage"]));
      expect(dialog).toHaveTextContent("PII detection costs $0.50 per 1M characters it reads.");
      expect(store.writes).toEqual([]);
      await user().click(within(dialog).getByRole("button", { name: "Switch on" }));

      await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
      expect(store.writes[0]).toEqual({
        procedure: "monitors.acceptPiiChecksPrice",
        input: { projectId: "proj-1" },
      });
      expect(store.invalidated).toContain("evaluations.availableEvaluators");
    });

    /** @scenario "A member who may not accept the price is told to ask an admin" */
    it("saves the evaluation switched off for anyone else, accepting nothing", async () => {
      const dialog = await saveNew(EDITOR_GRANTS);
      expect(dialog).toHaveTextContent("Ask an organization admin to accept the price.");
      expect(within(dialog).queryByRole("button", { name: "Switch on" })).toBeNull();
      await user().click(within(dialog).getByRole("button", { name: "Save switched off" }));

      await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
      expect(wrote("monitors.create")[0]).toMatchObject({ enabled: false });
      expect(wrote("monitors.acceptPiiChecksPrice")).toEqual([]);
    });

    const OTHER = { id: "monitor_other", name: "Other", evaluatorId: "evaluator_saved" };
    const GUARDRAIL = { id: "gr_1", evaluatorId: "evaluator_saved", evaluatorLabel: null };

    /** @scenario "A member who may not accept the price is told to ask an admin" */
    it.each([
      { by: "nothing", monitors: [], guardrails: [], isOffered: true },
      {
        by: "an evaluation that is off",
        monitors: [{ ...OTHER, enabled: false }],
        guardrails: [],
        isOffered: true,
      },
      {
        by: "an evaluation that is on",
        monitors: [{ ...OTHER, enabled: true }],
        guardrails: [],
        isOffered: false,
      },
      {
        by: "an evaluation at a label that points to a version",
        monitors: [{ ...OTHER, enabled: true, evaluatorLabel: "production" }],
        guardrails: [],
        isOffered: true,
      },
      {
        by: "an evaluation at a label that points nowhere",
        monitors: [{ ...OTHER, enabled: true, evaluatorLabel: "staging" }],
        guardrails: [],
        isOffered: false,
      },
      {
        by: "a guardrail",
        monitors: [],
        guardrails: [{ ...GUARDRAIL, usesMonitor: false }],
        isOffered: false,
      },
    ])(
      "offers to save an edit switched off: $isOffered, with its evaluator also run by $by",
      async ({ monitors, guardrails, isOffered }) => {
        store.saved = { kind: "found", monitor: savedMonitor({ enabled: true }) };
        store.projectMonitors = monitors;
        store.guardrails = guardrails;
        store.versions = {
          versions: [],
          labels: [{ label: "production", version: 1 }],
          availableLabels: ["production", "staging"],
        } as never;
        renderEdit();
        await pickEngine("pii");
        await save();

        const dialog = await screen.findByTestId("pii-price-dialog");
        expect(within(dialog).queryByTestId("pii-save-off") !== null).toBe(isOffered);
      },
    );
  });

  /** @scenario "PII checks paused at the monthly maximum can be edited and switched on" */
  it("lets PII detection be saved while its checks are paused", async () => {
    store.piiTerms = { kind: "charged", pausedUntil: Date.UTC(2027, 0, 1) };
    store.piiUnavailable = {
      reason: "This month's maximum for PII checks is reached.",
      howToEnable: "Checks run again next month (UTC). Contact us to raise the maximum.",
      link: { label: "Contact us", href: PII_CHECKS_MAXIMUM_MAIL },
    };
    renderNew();
    await name("Personal data");
    await pickEngine("pii");
    expect(screen.queryByTestId("pii-unavailable")).toBeNull();
    await save();

    const dialog = await screen.findByTestId("pii-price-dialog");
    await user().click(within(dialog).getByRole("button", { name: "Switch on" }));
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
  });

  /** @scenario "A missing PII model is said also at the monthly maximum" */
  it("says the server has no PII model while its checks are paused", async () => {
    store.piiTerms = { kind: "charged", pausedUntil: Date.UTC(2027, 0, 1) };
    store.piiUnavailable = {
      reason: "This server has no PII model.",
      howToEnable: "Set one up to use it.",
    };
    renderNew();
    await name("Personal data");
    await pickEngine("pii");

    expect(screen.getByTestId("pii-unavailable")).toHaveTextContent(
      "This server has no PII model.",
    );
  });

  /** @scenario "An organization without a plan for the PII model is told to upgrade" */
  it("says a paid plan is needed and Save writes nothing", async () => {
    store.piiUnavailable = {
      reason: "PII detection needs a paid plan.",
      howToEnable: "Upgrade your plan to use it.",
      upgrade: true,
    };
    renderNew();
    await name("Personal data");
    await pickEngine("pii");

    expect(screen.getByTestId("pii-unavailable")).toHaveTextContent(
      "PII detection needs a paid plan.",
    );
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByTestId("pii-body")).toHaveTextContent("PII detection cannot run here.");
  });
});

describe("given a saved LLM judge written as messages", () => {
  /** @scenario "An LLM judge written as messages saves them and opens with them" */
  it("opens How to judge on its messages", async () => {
    const messages = [
      { role: "system", content: "You check politeness." },
      { role: "user", content: "Is {{output}} polite?" },
    ];
    const evaluator = {
      ...SAVED_JUDGE,
      config: {
        ...SAVED_JUDGE.config,
        settings: { model: "openai/gpt-5", prompt: "joined", messages },
      },
    };
    store.saved = { kind: "found", monitor: savedMonitor({ evaluator }) };
    renderEdit();

    expect(await screen.findByTestId("judge-messages")).toBeInTheDocument();
    expect(screen.getByTestId("editing-mode-switch")).toHaveTextContent("Use one prompt");
    expect(screen.getByLabelText("user message")).toHaveValue("Is {{output}} polite?");
  });
});

/** Analytics' LangWatchQL editor as it lends it: a field that keeps the props it was drawn with. */
function renderWithLentQueryEditor() {
  const drawn: { props: LwqlQueryEditorProps | undefined } = { props: undefined };
  function LentEditor(props: LwqlQueryEditorProps) {
    drawn.props = props;
    return (
      <textarea
        data-testid="lent-query-editor"
        aria-invalid={props.invalid}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
    );
  }
  const services: UiHostServices = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: () => void 0,
    }),
    declarations: uiDeclarations([
      {
        name: "analytics",
        installation: {
          capabilities: {},
          lends: [{ token: LwqlQueryEditorToken, load: async () => ({ default: LentEditor }) }],
        },
      },
    ]),
  };
  renderWithMonitorHost(
    <UiHostServicesContextProvider value={services}>
      <NewOnlineEvaluationScreen />
    </UiHostServicesContextProvider>,
    new FakeMonitorHost({ grants: EDITOR_GRANTS }),
  );
  return drawn;
}

const openQueryTab = () => user().click(screen.getByText("Query", { selector: "span" }));

/** A pick lands before the next click, however slow the machine is. */
const isPicked = (name: string) =>
  waitFor(() => expect(screen.getByRole("radio", { name })).toBeChecked(), { timeout: 5000 });

describe("given analytics lends its LangWatchQL editor", () => {
  /** @scenario "The Query editor completes from the project schema" */
  it("edits the statement in the lent editor for this project", async () => {
    const drawn = renderWithLentQueryEditor();
    await openQueryTab();
    const editor = await screen.findByTestId("lent-query-editor");

    expect(screen.queryByTestId("query-statement")).toBeNull();
    expect(drawn.props?.projectId).toBe("proj-1");
    expect(editor).toHaveValue(START);
    fireEvent.change(editor, { target: { value: FILTERED } });
    expect(await screen.findByTestId("lent-query-editor")).toHaveValue(FILTERED);
  });

  /** @scenario "At batch level the Query editor offers the window bounds" */
  it("offers the period parameters only at batch level", async () => {
    const drawn = renderWithLentQueryEditor();
    await openQueryTab();
    await screen.findByTestId("lent-query-editor");
    expect(drawn.props?.parameters).toEqual([]);

    await user().click(screen.getByText("Variables", { selector: "span" }));
    await isPicked("Variables");
    await user().click(within(screen.getByTestId("level-picker")).getByText("Batch"));
    await isPicked("Batch");
    await openQueryTab();
    await isPicked("Query");
    await screen.findByTestId("lent-query-editor", undefined, { timeout: 5000 });

    expect(drawn.props?.parameters?.map((parameter) => parameter.name)).toEqual([
      "dashboard_context_period_start",
      "dashboard_context_period_end",
    ]);
    expect(drawn.props?.parameters?.every((parameter) => parameter.reserved)).toBe(true);
  });

  /** @scenario "A refused query marks its place in the Query editor" */
  it("marks the editor invalid and draws the refusal at its line and column", async () => {
    const drawn = renderWithLentQueryEditor();
    store.describeRefusedFor = "Foo";
    store.describeRefusedAt = { line: 1, column: 8 };
    await openQueryTab();
    fireEvent.change(await screen.findByTestId("lent-query-editor"), {
      target: { value: "SELECT Foo FROM traces" },
    });

    await waitFor(() =>
      expect(screen.getByTestId("lent-query-editor")).toHaveAttribute("aria-invalid", "true"),
    );
    expect(drawn.props?.markers).toEqual([{ message: "Unknown column.", line: 1, column: 8 }]);
    expect(drawn.props?.ariaDescribedBy).toBeTruthy();
  });
});

describe("given no module lends the LangWatchQL editor", () => {
  /** @scenario "Without the lent editor the Query tab keeps the code box" */
  it("edits the statement in the code box", async () => {
    renderNew();
    await openQueryTab();

    expect(screen.getByTestId("query-statement")).toHaveValue(START);
    expect(screen.queryByTestId("lent-query-editor")).toBeNull();
  });
});

describe("given a saved evaluation whose query is still being read", () => {
  /** @scenario "A saved question is not called incomplete while its query is read" */
  it("counts the variables its question reads as known", async () => {
    store.describePendingFor = UNFILTERED;
    store.saved = { kind: "found", monitor: savedMonitor() };
    renderEdit();
    expect(await screen.findByTestId("judge-prompt")).toHaveAttribute("data-variables", "output");
    expect(screen.queryByTestId("fix-missing-variables")).toBeNull();
  });
});

describe("given conditions kept from an earlier setup", () => {
  const REFUND = { field: "input", rule: "contains", value: "refund" };
  const CHANNEL = { field: "metadata.value", rule: "is", value: "web", key: "channel" };

  function onlyWhen() {
    return within(screen.getByTestId("only-when"));
  }

  /** @scenario "A moved evaluation shows its kept conditions under What to evaluate" */
  it("shows each condition's field, rule and value", () => {
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [REFUND] }) };
    renderEdit();
    const block = onlyWhen();
    expect(block.getByLabelText("Condition 1 field")).toHaveDisplayValue("Input");
    expect(block.getByLabelText("Condition 1 rule")).toHaveDisplayValue("contains");
    expect(block.getByLabelText("Condition 1 value")).toHaveValue("refund");
  });

  /** @scenario "Picked traces are judged though they do not match the evaluation" */
  it("judges the traces picked by hand without the kept conditions", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [REFUND] }) };
    renderEdit();
    await waitFor(() => expect(store.previewed.at(-1)).toMatchObject({ preconditions: [REFUND] }));
    await user().click(await screen.findByTestId("pick-traces"));
    const picker = await screen.findByRole("dialog", { name: "Trace Explorer" });
    await user().click(within(picker).getByText("Use to test the evaluator"));
    await waitFor(() =>
      expect(store.previewed.at(-1)).toMatchObject({
        query: expect.stringContaining("TraceId IN ('picked_1'"),
      }),
    );
    expect(store.previewed.at(-1)).not.toHaveProperty("preconditions");
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).not.toHaveLength(0));
    expect(JSON.stringify(wrote("evaluations.testOnlineEvaluation")[0])).not.toContain("refund");
  });

  /** @scenario "Kept conditions the query does not answer to yet say so" */
  it("says the conditions are not applied yet, and nothing once they are", () => {
    const monitor = savedMonitor({ preconditions: [REFUND] });
    store.saved = { kind: "found", monitor };
    const before = renderEdit();
    expect(screen.getByTestId("only-when-note")).toHaveTextContent(
      "They are not applied yet: everything the query matches is judged. Saving this evaluation applies them.",
    );
    before.unmount();

    store.saved = { kind: "found", monitor: { ...monitor, preconditionsAfterQuery: true } };
    renderEdit();
    expect(onlyWhen().getByLabelText("Condition 1 value")).toHaveValue("refund");
    expect(screen.queryByTestId("only-when-note")).toBeNull();
  });

  /** @scenario "A new evaluation has no Only when block and saves no conditions" */
  it("shows no block on a new evaluation and creates it with empty preconditions", async () => {
    renderNew();
    expect(screen.queryByTestId("only-when")).not.toBeInTheDocument();
    await name("Polite answers");
    await pickEngine("llm_judge");
    await save();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({ preconditions: [] });
  });

  /** @scenario "Editing a kept condition saves the edited condition" */
  it("writes the edited rule and value back", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [REFUND] }) };
    renderEdit();
    fireEvent.change(onlyWhen().getByLabelText("Condition 1 rule"), {
      target: { value: "not_contains" },
    });
    fireEvent.change(onlyWhen().getByLabelText("Condition 1 value"), {
      target: { value: "chargeback" },
    });
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      preconditions: [{ field: "input", rule: "not_contains", value: "chargeback" }],
    });
  });

  /** @scenario "Removing kept conditions saves without them" */
  it("writes the other condition after one is removed, and none after Remove all", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [REFUND, CHANNEL] }) };
    const first = renderEdit();
    await user().click(onlyWhen().getByRole("button", { name: "Remove condition 1" }));
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]?.preconditions).toEqual([CHANNEL]);
    first.unmount();

    store.writes = [];
    renderEdit();
    await user().click(onlyWhen().getByRole("button", { name: "Remove all" }));
    expect(screen.queryByTestId("only-when")).not.toBeInTheDocument();
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]?.preconditions).toEqual([]);
  });

  /** @scenario "A kept condition left without a value stops the save" */
  it("writes nothing and names the issue in the block", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [REFUND] }) };
    renderEdit();
    fireEvent.change(onlyWhen().getByLabelText("Condition 1 value"), { target: { value: "" } });
    await save();
    expect(
      await onlyWhen().findByText("Fill in every condition under Only when, or remove it."),
    ).toBeInTheDocument();
    expect(onlyWhen().getByLabelText("Condition 1 value")).toHaveAttribute("aria-invalid", "true");
    expect(onlyWhen().getByLabelText("Condition 1 value")).toHaveAccessibleDescription(
      "Fill in every condition under Only when, or remove it.",
    );
    expect(wrote("monitors.update")).toHaveLength(0);
  });

  /** @scenario "A kept condition on a field no longer offered stops the save until it is removed" */
  it("shows the condition, names it when the save is refused, and saves once it is removed", async () => {
    const TRACE_NAME = { field: "traces.name", rule: "not_contains", value: "health" };
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [TRACE_NAME, REFUND] }) };
    renderEdit();
    expect(onlyWhen().getByLabelText("Condition 1 field")).toHaveDisplayValue("Trace Name");
    expect(onlyWhen().getByLabelText("Condition 1 value")).toHaveValue("health");
    await save();
    const refusal =
      "Trace Name can no longer be used under Only when. Remove that condition to save.";
    expect(await onlyWhen().findByText(refusal)).toBeInTheDocument();
    expect(onlyWhen().getByLabelText("Condition 1 field")).toHaveAttribute("aria-invalid", "true");
    expect(onlyWhen().getByLabelText("Condition 1 field")).toHaveAccessibleDescription(refusal);
    expect(wrote("monitors.update")).toHaveLength(0);

    await user().click(onlyWhen().getByRole("button", { name: "Remove condition 1" }));
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]?.preconditions).toEqual([REFUND]);
  });

  /** @scenario "A kept condition may match a single space" */
  it("saves a condition whose value is one space", async () => {
    const SPACE = { ...REFUND, value: " " };
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [SPACE] }) };
    renderEdit();
    await name("Polite spaced answers");
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]?.preconditions).toEqual([SPACE]);
  });

  /** @scenario "A kept condition may match a single space" */
  it("saves a metadata condition whose key is one space, and refuses an empty key", async () => {
    const SPACE_KEY = { ...CHANNEL, key: " " };
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [SPACE_KEY] }) };
    renderEdit();
    await name("Polite spaced keys");
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]?.preconditions).toEqual([SPACE_KEY]);

    const key = onlyWhen().getByLabelText("Condition 1 metadata key");
    fireEvent.change(key, { target: { value: "" } });
    await save();
    await waitFor(() => expect(key).toHaveAttribute("aria-invalid", "true"));
    expect(wrote("monitors.update")).toHaveLength(1);
  });

  /** @scenario "A metadata condition keeps its key" */
  it("shows the metadata key beside the field and writes it back", async () => {
    store.saved = { kind: "found", monitor: savedMonitor({ preconditions: [CHANNEL] }) };
    renderEdit();
    expect(onlyWhen().getByLabelText("Condition 1 field")).toHaveDisplayValue("Metadata");
    expect(onlyWhen().getByLabelText("Condition 1 metadata key")).toHaveValue("channel");
    await name("Polite web answers");
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]?.preconditions).toEqual([CHANNEL]);
  });
});
