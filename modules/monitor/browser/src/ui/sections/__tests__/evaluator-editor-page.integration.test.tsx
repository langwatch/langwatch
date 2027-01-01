/**
 * @vitest-environment jsdom
 *
 * The evaluator page over an API fixture that keeps what was written, answers each tested row and
 * parses the statements these tests use with the real match plan.
 * @see modules/monitor/specs/evaluator-editor.feature
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import {
  EvaluatorExampleCorrectionGoneError,
  type EvaluatorTemplate,
} from "@langwatch/evaluator-contract";
import { deriveMonitorMatchPlan, MonitorChangedError } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { useOpenDrafts } from "../../../behavior/open-drafts.store.ts";
import { MonitorHostProvider } from "../../../model/monitor-host.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { EvaluatorEditorPage } from "../evaluator-editor-page.tsx";
import { reread, useReread } from "./reread.fixture.ts";
import { releaseAnswers, useRewriteDouble } from "./rewrite-query.fixture.ts";

type Input = Record<string, unknown>;
type SentRow = {
  id: string;
  variables: Record<string, unknown>;
  expected: string | null;
  traceId?: string;
};
type TestInput = {
  draft: {
    evaluatorType: string;
    settings: { prompt?: string };
    engine?: unknown;
    code?: { code: string };
  };
  rows: SentRow[];
};

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  /** Procedures whose next call fails, once each. */
  failNext: [] as string[],
  tested: [] as unknown[],
  testFails: false,
  /** A row whose test answers only once `until` does. */
  held: undefined as { rowId: string; until: Promise<void> } | undefined,
  /** A write that answers only once this does. */
  writesUntil: undefined as Promise<void> | undefined,
  /** Whether leaving the page would ask first. */
  asksToLeave: (): boolean => false,
  previewed: [] as { query: string; preconditions?: unknown }[],
  /** The level of each query asked about. */
  levels: [] as string[],
  /** How many matches were checked when none met the conditions: the first few, or all. */
  refusedMatches: undefined as number | "all" | undefined,
  previewFails: false,
  datasetFails: false,
  datasetCount: 2,
  retried: [] as string[],
  evaluator: undefined as unknown,
  evaluatorFails: false,
  monitors: [] as unknown[],
  /** The project's gateway guardrails, or why they could not be read. */
  guardrails: [] as unknown[],
  guardrailsError: null as unknown,
  piiTerms: "charged",
  /** Why the PII model cannot run here; undefined where it can. */
  piiUnavailable: undefined as Record<string, unknown> | undefined,
  /** Whether the saved evaluator detected PII before its price, or that it cannot be read. */
  piiBeforePrice: false as boolean | "unread",
  versionsRead: "ready" as "ready" | "loading" | "failed",
  versions: { versions: [] as unknown[], labels: [] as unknown[], availableLabels: [] as string[] },
  templates: [] as unknown[],
  corrections: [] as unknown[],
  correctionsFail: false,
  hasMoreCorrections: false,
  /** What the next write of the evaluator is refused with. */
  updateRefusal: undefined as Error | undefined,
  /** The engine a save answers with, in place of none. */
  storedEngine: undefined as unknown,
  correctionsReread: 0,
  correctionsAsked: [] as unknown[],
  /** What the price read answers; none while undefined. */
  estimate: undefined as unknown,
  priced: [] as Record<string, unknown>[],
  /** When the stored online evaluation was last changed, which a patch must name. */
  revision: "",
  rewrite: {
    writes: [] as { procedure: string; input: Record<string, unknown> }[],
    answer: undefined as unknown,
    held: undefined as (() => void)[] | undefined,
  },
}));

vi.mock("@langwatch/browser-host/unsaved-changes-guard", () => ({
  UnsavedChangesGuard: ({ hasUnsavedChanges }: { hasUnsavedChanges: () => boolean }) => {
    store.asksToLeave = hasUnsavedChanges;
    return null;
  },
}));

const DATASET = {
  id: "dataset_1",
  name: "Support QA",
  columnTypes: ["question", "input", "output", "expected_output"].map((name) => ({ name })),
};
const RECORDS = [
  {
    id: "record_1",
    entry: {
      question: "Order?",
      input: "Where is it?",
      output: "It ships.",
      expected_output: "pass",
    },
  },
  {
    id: "record_2",
    entry: { question: "Refund?", input: "Refund me", output: "No.", expected_output: "pass" },
  },
];

const read = (data: unknown) => ({
  data,
  isLoading: false,
  isFetching: false,
  isError: false,
  error: null,
  refetch: () => Promise.resolve(),
});
const failedRead = (name: string) => ({
  ...read(undefined),
  isError: true,
  error: new Error("offline"),
  refetch: () => {
    store.retried.push(name);
    return Promise.resolve();
  },
});

vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: {
    dataset: { getAll: { useQuery: () => read([DATASET]) } },
    datasetRecord: {
      listPaginated: {
        useQuery: () =>
          store.datasetFails
            ? failedRead("dataset")
            : read({ datasetRecords: RECORDS, count: store.datasetCount }),
      },
    },
  },
}));

/** When an online evaluation was last changed: later with each write. */
const savedAt = (writes: number) => `2026-12-20T10:${String(writes).padStart(2, "0")}:00.000Z`;

/** Describe as the server answers the statements these tests write. */
function describeStatement(query: string) {
  const [select = "", rest = ""] = query.split(/\sFROM\s+traces\b/i);
  const where = /^\s*WHERE\s+([\s\S]*)$/i.exec(rest)?.[1]?.trim();
  return deriveMonitorMatchPlan({
    level: "trace",
    conditions:
      where === undefined ? [] : [{ text: where, expression: { kind: "column", name: where } }],
    selections: select
      .replace(/^\s*SELECT\s+/i, "")
      .split(",")
      .map((part) => part.trim())
      .map((text) => ({
        text,
        alias: /\s+AS\s+(\w+)$/i.exec(text)?.[1] ?? null,
        appFunction: null,
      })),
    endRule: null,
    endConditions: [],
  });
}

/** Passes an output that ships, unless the prompt was changed to a strict one. */
function answerRow({ id, variables, expected }: SentRow, prompt: string) {
  const passed = !prompt.includes("strict") && String(variables.output).includes("ships");
  return {
    rowId: id,
    variables,
    status: "processed",
    passed,
    score: null,
    label: null,
    details: passed ? "It says when it ships." : "It does not say when.",
    costUsd: 0.0004,
    expected,
    agrees: expected === null ? null : expected === (passed ? "pass" : "fail"),
  };
}

async function answerTest(input: TestInput) {
  if (input.rows.some(({ id }) => id === store.held?.rowId)) await store.held?.until;
  store.tested.push(input);
  if (store.testFails) throw new Error("refused");
  return {
    rows: input.rows.map((row) => answerRow(row, input.draft.settings.prompt ?? "")),
    agreement: { matched: 0, compared: 0 },
    totalCostUsd: 0.0004 * input.rows.length,
    hasLateCosts: false,
  };
}

const PREVIEWED = [
  { traceId: "trace_1", variables: { input: "Where is my order?", output: "It ships tomorrow." } },
  { traceId: "trace_2", variables: { input: "Cancel my plan", output: "I help with orders." } },
];

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: {
    gatewayGuardrails: {
      list: {
        useQuery: () =>
          store.guardrailsError
            ? { ...failedRead("guardrails"), error: store.guardrailsError }
            : read(store.guardrails),
      },
    },
  },
}));

vi.mock("../../../behavior/monitor-api.ts", () => {
  const invalidate = { invalidate: () => Promise.resolve() };
  const mutation = (procedure: string, answer: (input: Input) => unknown) => ({
    useMutation: () => ({
      mutateAsync: async (input: Input) => {
        store.writes.push({ procedure, input });
        await store.writesUntil;
        if (store.failNext.includes(procedure)) {
          store.failNext = store.failNext.filter((failing) => failing !== procedure);
          throw new Error("write_failed");
        }
        return answer(input);
      },
    }),
  });
  return {
    monitorApi: createApiFixture<MonitorApiMap & { useUtils: unknown }>(
      {
        useUtils: (() => ({
          monitors: {
            getAllForProject: invalidate,
            getById: invalidate,
            getPiiCheckTerms: { ...invalidate, setData: () => {} },
          },
          evaluations: { availableEvaluators: invalidate },
          evaluators: { ...invalidate, getAll: invalidate, getCreationAllowance: invalidate },
          evaluationReviews: {
            getCorrections: { invalidate: () => void (store.correctionsReread += 1) },
          },
          dataPrivacy: {},
        })) as never,
        monitors: createApiFixture(
          {
            getAllForProject: { useQuery: () => read(store.monitors) },
            describeQuery: {
              useQuery: (
                input: { query: string; level: string },
                options: { enabled: boolean },
              ) => {
                if (!options.enabled) return read(undefined);
                store.levels.push(input.level);
                return read({
                  valid: true,
                  matchPlan: describeStatement(input.query),
                  deterministicIssues: [],
                });
              },
            },
            templateSpanNames: { useQuery: () => read({ names: [] }) },
            getPiiCheckTerms: {
              useQuery: () => read({ kind: store.piiTerms, pausedUntil: null }),
            },
            acceptPiiChecksPrice: mutation("monitors.acceptPiiChecksPrice", () => {
              store.piiTerms = "charged";
              return {};
            }),
            rewriteQuery: { useMutation: () => useRewriteDouble(store.rewrite) },
            patch: mutation("monitors.patch", (input) => {
              if (input.revision !== store.revision)
                throw new MonitorChangedError(String(input.id));
              store.revision = savedAt(store.writes.length);
              return { id: input.id, updatedAt: store.revision };
            }),
            toggle: {
              useMutation: () => ({
                mutate: (input: Input) =>
                  store.writes.push({ procedure: "monitors.toggle", input }),
              }),
            },
          } as never,
          "monitorApi.monitors",
        ),
        evaluators: createApiFixture(
          {
            getById: {
              useQuery: () =>
                store.evaluatorFails ? failedRead("evaluator") : read(store.evaluator),
            },
            detectedPiiBeforePrice: {
              useQuery: (_input: unknown, options: { enabled: boolean }) => {
                if (!options.enabled) return read(undefined);
                return store.piiBeforePrice === "unread"
                  ? failedRead("age")
                  : read(store.piiBeforePrice);
              },
            },
            listVersions: {
              useQuery: () =>
                store.versionsRead === "failed"
                  ? failedRead("versions")
                  : read(store.versionsRead === "ready" ? store.versions : undefined),
            },
            listTemplates: { useQuery: () => read(store.templates) },
            create: mutation("evaluators.create", () => ({ id: "evaluator_new" })),
            checkUpdate: mutation("evaluators.checkUpdate", () => undefined),
            update: mutation("evaluators.update", () => {
              const { updateRefusal } = store;
              store.updateRefusal = undefined;
              if (updateRefusal) throw updateRefusal;
              const wrote = store.writes.filter((one) => one.procedure === "evaluators.update");
              const engine = store.storedEngine;
              return {
                id: "evaluator_1",
                version: 3 + wrote.length,
                ...(engine ? { engine } : {}),
              };
            }),
            assignLabel: mutation("evaluators.assignLabel", () => ({})),
          } as never,
          "monitorApi.evaluators",
        ),
        evaluationReviews: createApiFixture(
          {
            getCorrections: {
              useQuery: (input: unknown, options: { enabled: boolean }) => {
                useReread();
                const cached = { examples: store.corrections, hasMore: store.hasMoreCorrections };
                // A read switched off still answers what it cached.
                if (!options.enabled) {
                  return read(store.correctionsAsked.length > 0 ? cached : undefined);
                }
                store.correctionsAsked.push(input);
                return store.correctionsFail ? failedRead("corrections") : read(cached);
              },
            },
          } as never,
          "monitorApi.evaluationReviews",
        ),
        evaluations: createApiFixture(
          {
            availableEvaluators: {
              useQuery: () =>
                read({ "presidio/pii_detection": { unavailable: store.piiUnavailable } }),
            },
            estimateOnlineEvaluationCost: {
              useQuery: (input: Input, options: { enabled: boolean }) => {
                if (options.enabled) store.priced.push(input);
                return read(store.estimate);
              },
            },
            testEvaluator: {
              useMutation: () => ({
                mutateAsync: async (input: unknown) => answerTest(input as TestInput),
              }),
            },
            previewOnlineEvaluationTest: {
              useQuery: (input: { query: string }, options: { enabled: boolean }) => {
                if (!options.enabled) return read(undefined);
                store.previewed.push(input);
                if (store.previewFails) return failedRead("traces");
                return read({
                  traces: store.refusedMatches === undefined ? PREVIEWED : [],
                  hasMore: false,
                  window: null,
                  cutToDays: null,
                  checkedMatches: store.refusedMatches === "all" ? undefined : store.refusedMatches,
                });
              },
            },
          } as never,
          "monitorApi.evaluations",
        ),
        modelProvider: {
          listDecisionModelsForProject: { useQuery: () => read([]) },
          getResolvedDefault: { useQuery: () => read(null) },
          listAllForProjectForFrontend: {
            useQuery: () => read([{ provider: "openai", enabled: true }]),
          },
        } as never,
        instantEval: { access: { useQuery: () => read({ hostedReleased: true }) } } as never,
        traces: { getFieldNames: { useQuery: () => read(undefined) } } as never,
        dataPrivacy: {
          getPiiRedactionLevel: { useQuery: () => read(undefined) },
          turnOnPiiRedaction: { useMutation: () => ({ isPending: false }) },
        } as never,
        plan: { getActivePlan: { useQuery: () => read({ type: "FREE" }) } } as never,
        currency: {
          billedCurrency: { useQuery: () => read(undefined) },
          detectCurrency: { useQuery: () => read({ currency: "USD" }) },
        } as never,
      },
      "monitorApi",
    ),
  };
});

const STATEMENT =
  "SELECT TraceId,\n  CapturedInput AS input,\n  CapturedOutput AS output\nFROM traces";
const FILTERED = `${STATEMENT}\nWHERE TraceName = 'support'`;

const PROMPT = "Is {{output}} an answer to {{input}}?";
const SAVED = {
  id: "evaluator_1",
  projectId: "proj-1",
  name: "Answers the question",
  type: "evaluator",
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "openai/gpt-5", prompt: PROMPT },
  },
  engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] },
  workflowId: null,
};

const EXAMPLE = {
  annotationId: "annotation_1",
  variables: { input: "Where is my order?", output: "Orders ship." },
  expected: { passed: false },
  note: "It does not say when.",
};

const correctionOf = (name: string) => ({
  annotationId: `annotation_${name}`,
  variables: { input: "Refund?", output: `Reply ${name}` },
  expected: { passed: false },
  note: `Why ${name}`,
});

/** Opens a saved judge that holds these examples. */
function renderHolding(examples: readonly unknown[]) {
  store.evaluator = { ...SAVED, engine: { ...SAVED.engine, examples } };
  return renderSaved();
}

async function addCorrection(name: string) {
  await user().click(await screen.findByTestId("add-from-reviews"));
  await user().click(await screen.findByRole("checkbox", { name: new RegExp(`Reply ${name}`) }));
  await user().click(screen.getByTestId("add-corrections"));
}

function monitorOf(overrides: Input = {}) {
  return {
    id: "monitor_1",
    name: "Support answers",
    checkType: "langevals/llm_boolean",
    query: STATEMENT,
    matchPlan: describeStatement(STATEMENT),
    level: "trace",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_1",
    evaluator: SAVED,
    preconditions: [],
    mappings: null,
    sample: 0.25,
    dailyCapUsd: 10,
    evaluatorLabel: null,
    updatedAt: savedAt(0),
    ...overrides,
  };
}

const GUARDRAIL = monitorOf({
  id: "guardrail_1",
  name: "Checkout guardrail",
  executionMode: "AS_GUARDRAIL",
  query: null,
  matchPlan: null,
  evaluatorLabel: "production",
});

const AT_V3 = {
  versions: [
    {
      ...SAVED,
      id: "version_3",
      version: 3,
      labels: ["production"],
      createdAt: "2026-12-20T10:00:00.000Z",
    },
  ],
  labels: [{ label: "production", version: 3 }],
  availableLabels: ["production"],
};

beforeEach(() => {
  store.writes = [];
  store.failNext = [];
  store.tested = [];
  store.testFails = false;
  store.held = undefined;
  store.writesUntil = undefined;
  store.previewed = [];
  store.levels = [];
  store.refusedMatches = undefined;
  store.previewFails = false;
  store.datasetFails = false;
  store.datasetCount = RECORDS.length;
  store.retried = [];
  store.evaluator = SAVED;
  store.evaluatorFails = false;
  store.monitors = [];
  store.guardrails = [];
  store.guardrailsError = null;
  store.piiTerms = "charged";
  store.piiUnavailable = undefined;
  store.piiBeforePrice = false;
  store.versionsRead = "ready";
  store.versions = AT_V3;
  store.templates = [];
  store.corrections = [];
  store.correctionsFail = false;
  store.hasMoreCorrections = false;
  store.updateRefusal = undefined;
  store.storedEngine = undefined;
  store.correctionsReread = 0;
  store.correctionsAsked = [];
  store.estimate = undefined;
  store.priced = [];
  store.revision = savedAt(0);
  store.rewrite.writes = [];
  store.rewrite.answer = { outcome: "rewritten", query: FILTERED };
  store.rewrite.held = undefined;
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

const GRANTS = [
  "evaluations:view",
  "evaluations:manage",
  "evaluations:update",
  "traces:view",
  "annotations:view",
  "cost:view",
  "evaluators:deploy",
  "datasets:create",
];

function renderPage(
  target: { evaluatorId?: string; templateId?: string } = {},
  grants: readonly string[] = GRANTS,
) {
  return renderWithMonitorHost(
    <EvaluatorEditorPage projectId="proj-1" projectSlug="web-app" {...target} />,
    new FakeMonitorHost({
      editorEnabled: true,
      grants: new Set(grants),
    }),
  );
}
const renderNew = () => renderPage();
const renderSaved = () => renderPage({ evaluatorId: "evaluator_1" });

const written = (procedure: string) =>
  store.writes.filter((write) => write.procedure === procedure).map(({ input }) => input);
const lastTest = () => store.tested.at(-1) as TestInput;
const row = (id: string) => screen.findByTestId(`judge-test-row-${id}`);
const answerIn = async (id: string) => within(await row(id)).findByTestId("judge-test-answer");

async function setPrompt(text: string) {
  fireEvent.change(await screen.findByTestId("judge-prompt"), { target: { value: text } });
}

async function setName(text: string) {
  const edit = screen.queryByTestId("edit-evaluation-name");
  if (edit) await user().click(edit);
  fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: text } });
}

async function setCell(testId: string, text: string) {
  await user().click(await screen.findByTestId(testId));
  fireEvent.change(screen.getByTestId(testId), { target: { value: text } });
}

async function run() {
  await waitFor(() => expect(screen.getByTestId("judge-test-run")).toBeEnabled());
  await user().click(screen.getByTestId("judge-test-run"));
}

async function pickSource(name: string) {
  await user().click(screen.getByTestId("judge-test-source"));
  await user().click(await screen.findByRole("menuitemradio", { name }));
}

/** Types a row that passes and one the judge fails, and runs them. */
async function judgeTypedRows() {
  await pickSource("Typed rows");
  await setCell("judge-test-cell-typed-0-output", "It ships today.");
  await setCell("judge-test-expected-typed-0", "pass");
  await run();
  await answerIn("typed-0");
}

async function openRow(id: string) {
  await user().click(await screen.findByTestId(`judge-test-open-${id}`));
  return within(await screen.findByTestId("judge-test-row-details"));
}

async function writeStatement(statement: string) {
  await user().click(await screen.findByText("Query", { selector: "span" }));
  fireEvent.change(screen.getByTestId("query-statement"), { target: { value: statement } });
}

async function askLangy() {
  await user().click(await screen.findByTestId("edit-with-langy"));
  await user().type(screen.getByTestId("langy-request"), "only support");
  await user().click(screen.getByTestId("langy-ask"));
}

async function save() {
  await waitFor(() => expect(screen.getByTestId("save-evaluator")).toBeEnabled());
  await user().click(screen.getByTestId("save-evaluator"));
}

describe("given a new evaluator", () => {
  /** @scenario "A new evaluator starts as an LLM judge" */
  it("starts as an LLM judge and offers the engines that judge one row by itself", async () => {
    renderNew();
    expect(await screen.findByTestId("judge-prompt")).toHaveDisplayValue(/\{\{input\}\}/);
    expect(screen.getByTestId("judge-prompt")).toHaveDisplayValue(/\{\{output\}\}/);
    for (const kind of ["llm_judge", "decision", "code", "exact_checks", "pii", "specialised"]) {
      expect(screen.getByTestId(`engine-${kind}`)).toBeEnabled();
    }
    expect(screen.queryByTestId("engine-topics")).not.toBeInTheDocument();
    await user().click(screen.getByTestId("engine-exact_checks"));
    const checks = within(screen.getByTestId("exact-check-picker")).getAllByRole("radio");
    expect(checks.map((one) => one.getAttribute("value"))).toEqual(["exact_match", "text_rules"]);
  });

  /** @scenario "A price shows once a decision model is picked" */
  it("shows no price for a decision model nobody picked, and one once it is picked", async () => {
    store.estimate = {
      valid: true,
      window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
      traces: { perDay: 200, isAtLeast: false },
      matched: { perDay: 200, isAtLeast: false },
      calls: { perDay: 200, isAtLeast: false },
      costPerCallUsd: 0.0004,
      costPerDayUsd: 0.08,
      pricing: {
        basis: "decision_rate",
        detail: "routed_judge_price",
        tokensPerCall: 300,
        sizedFrom: "sample",
      },
      countedAt: "2026-12-13T00:00:00Z",
      isCached: false,
    };
    renderPage({}, [...GRANTS, "analytics:view"]);
    await user().click(await screen.findByTestId("engine-decision"));
    const model = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(
      () => expect(store.priced.at(-1)).toMatchObject({ engine: { kind: "decision" } }),
      { timeout: 3_000 },
    );
    expect(screen.queryByText(/per 1,000/)).not.toBeInTheDocument();
    await row("trace_1");
    expect(screen.getByTestId("judge-test-summary")).not.toHaveTextContent("to run");
    await user().click(model);
    await user().click(await screen.findByRole("option", { name: /LangWatch Instant/ }));
    expect(
      await screen.findByText("$0.40 per 1,000 decisions", {}, { timeout: 3_000 }),
    ).toBeVisible();
    expect(screen.getByTestId("judge-test-summary")).toHaveTextContent("to run");
  });

  /** @scenario "Specialised model opens the ready-made evaluators" */
  it("opens the ready-made evaluators and keeps the engine", async () => {
    const { host } = renderNew();
    await user().click(await screen.findByTestId("engine-specialised"));
    expect(host.overlays).toEqual([{ drawer: "evaluatorCategorySelector" }]);
    expect(screen.getByTestId("judge-prompt")).toBeInTheDocument();
  });

  /** @scenario "Typing a variable in the prompt adds its column" */
  it("adds a column with an empty cell for a variable typed in the prompt", async () => {
    renderNew();
    await row("trace_1");
    await setPrompt(`${PROMPT} Follow {{policy}}.`);
    expect(await screen.findByTestId("judge-test-cell-trace_1-policy")).toHaveTextContent(/^$/);
    expect(screen.getByTestId("judge-test-cell-trace_2-policy")).toHaveTextContent(/^$/);
  });

  /** @scenario "Rows come from recent traces" */
  it("lists recent traces with their input and output, over a query that can be edited", async () => {
    renderNew();
    expect(await row("trace_1")).toHaveTextContent("Where is my order?");
    expect(await row("trace_2")).toHaveTextContent("I help with orders.");
    expect(screen.getByTestId("plain-words-sentence")).toBeInTheDocument();
    await writeStatement(FILTERED);
    await waitFor(() => expect(store.previewed.at(-1)?.query).toBe(FILTERED));
  });

  /** @scenario "A field the judge reads joins the query and is no change of the member's" */
  it("selects the field the prompt names and marks no change of the query", async () => {
    renderNew();
    await row("trace_1");
    await setPrompt("Is {{output}} right for {{trace_name}}?");
    await waitFor(() => expect(store.previewed.at(-1)?.query).toContain("AS trace_name"));
    const [held] = Object.values(useOpenDrafts.getState().queries);
    expect(held?.draft.changedAt).toEqual({});
  });

  /** @scenario "A field is picked for a variable the query does not select" */
  it("adds the picked field to the query under the variable's name", async () => {
    renderNew();
    await row("trace_1");
    await setPrompt("Is {{output}} allowed by {{policy}}?");
    const field = await screen.findByTestId("judge-test-field-policy");
    expect(field).toHaveTextContent("Pick a field");
    await user().click(field);
    await user().click(await screen.findByTestId("variable-field-search"));
    await user().click(await screen.findByTestId("field-option-trace_name"));
    await waitFor(() => expect(store.previewed.at(-1)?.query).toContain("TraceName AS policy"));
    expect(screen.getByTestId("judge-test-field-policy")).toHaveTextContent("from Trace name");
  });

  /** @scenario "A field is named by the view the query reads" */
  it("names a field by the query's own FROM once another item is picked", async () => {
    store.monitors = [monitorOf({ query: `${STATEMENT} -- all traffic` })];
    renderSaved();
    const panel = within(await screen.findByTestId("judge-test"));
    expect(await panel.findByText("from Input")).toBeInTheDocument();

    await user().click(screen.getByText("Variables", { selector: "span" }));
    await user().click(within(screen.getByTestId("level-picker")).getByText("Conversation"));

    await waitFor(() => expect(store.levels.at(-1)).toBe("conversation"));
    expect(await panel.findByText("from Input")).toBeInTheDocument();
    expect(screen.getByTestId("judge-prompt")).toHaveValue(PROMPT);
  });

  /** @scenario "Rows come from a dataset" */
  it("reads a dataset's rows, its columns matched by name and changed by hand", async () => {
    renderNew();
    await pickSource("Support QA");
    expect(await screen.findByTestId("judge-test-cell-record_1-input")).toHaveTextContent(
      "Where is it?",
    );
    expect(screen.getByTestId("judge-test-expected-record_1")).toHaveTextContent("pass");
    await user().click(screen.getByTestId("judge-test-field-input"));
    await user().click(await screen.findByRole("menuitemradio", { name: "question" }));
    await waitFor(() =>
      expect(screen.getByTestId("judge-test-cell-record_1-input")).toHaveTextContent("Order?"),
    );
  });

  /** @scenario "A dataset with more rows than are shown says how many it has" */
  it("says how many of the dataset's rows are shown, when it has more", async () => {
    store.datasetCount = 5000;
    const first = renderNew();
    await pickSource("Support QA");
    expect(await screen.findByTestId("judge-test-row-total")).toHaveTextContent("2 of 5,000 rows");
    first.unmount();
    store.datasetCount = 2;
    renderNew();
    await pickSource("Support QA");
    await screen.findByTestId("judge-test-cell-record_1-input");
    expect(screen.queryByTestId("judge-test-row-total")).not.toBeInTheDocument();
  });

  /** @scenario "A cell is edited and the row judged as edited" */
  it("judges a row on the text its cell was changed to", async () => {
    renderNew();
    await setCell("judge-test-cell-trace_2-output", "It ships on Monday.");
    await run();
    expect(await answerIn("trace_2")).toHaveTextContent("pass");
    const sent = store.tested.flatMap((input) => (input as TestInput).rows);
    expect(sent.find(({ id }) => id === "trace_2")?.variables).toEqual({
      input: "Cancel my plan",
      output: "It ships on Monday.",
    });
  });

  /** @scenario "Every run of a saved moved check keeps its required fields" */
  it("names the saved judge to the test, and none for a new one", async () => {
    const saved = renderSaved();
    await run();
    await waitFor(() => expect(store.tested).not.toHaveLength(0));
    expect(lastTest()).toMatchObject({ draft: { evaluatorId: "evaluator_1" } });
    saved.unmount();
    store.tested = [];
    renderNew();
    await run();
    await waitFor(() => expect(store.tested).not.toHaveLength(0));
    expect(lastTest()).not.toHaveProperty("draft.evaluatorId");
  });

  /** @scenario "A cell closed with Escape keeps the focus" */
  it("gives the focus back to the cell on Escape, and leaves it alone on Tab", async () => {
    renderNew();
    const testId = "judge-test-cell-trace_2-output";
    await user().click(await screen.findByTestId(testId));
    await user().keyboard("{Escape}");
    expect(screen.getByTestId(testId)).toHaveFocus();
    expect(screen.getByTestId(testId)).toHaveTextContent("I help with orders.");
    await user().click(screen.getByTestId(testId));
    await user().tab();
    expect(screen.getByTestId(testId)).not.toHaveFocus();
  });

  /** @scenario "Rows are typed by hand" */
  it("judges a typed row and compares it with the expected answer", async () => {
    renderNew();
    await pickSource("Typed rows");
    await setCell("judge-test-cell-typed-0-output", "It ships today.");
    await setCell("judge-test-expected-typed-0", "fail");
    await run();
    expect(await answerIn("typed-0")).toHaveTextContent("pass");
    expect(store.tested.flatMap((input) => (input as TestInput).rows)).toEqual([
      { id: "typed-0", variables: { output: "It ships today." }, expected: "fail" },
    ]);
    expect(screen.getByTestId("judge-test-summary")).toHaveTextContent("Matches expected: 0 of 1");
    expect(screen.getByTestId("judge-test-summary")).toHaveTextContent("Differs 1");
  });

  /** @scenario "Code runs before it is saved" */
  it("runs the code as written, before any save", async () => {
    renderNew();
    await user().click(await screen.findByTestId("engine-code"));
    const code =
      'class Code:\n    def __call__(self, output: str = None):\n        return {"passed": True}\n';
    fireEvent.change(await screen.findByTestId("judge-code"), { target: { value: code } });
    await run();
    await waitFor(() => expect(store.tested.length).toBeGreaterThan(0));
    expect(lastTest().draft.code?.code).toBe(code);
    expect(store.writes).toEqual([]);
  });

  /** @scenario "Run waits for a judge that can run" */
  it("keeps Run off while the prompt is empty and says so", async () => {
    renderNew();
    await row("trace_1");
    await setPrompt("");
    expect(screen.getByTestId("judge-test-run")).toBeDisabled();
    expect(screen.getByTestId("judge-test-blocked")).toHaveTextContent(/prompt/i);
  });

  /** @scenario "A row that could not be judged says so" */
  it("says the test could not run and runs it again when asked", async () => {
    store.testFails = true;
    renderNew();
    await row("trace_1");
    await run();
    expect(await screen.findByText("Couldn't run the test.")).toBeInTheDocument();
    store.testFails = false;
    await user().click(screen.getByRole("button", { name: "Try again" }));
    expect(await answerIn("trace_1")).toHaveTextContent("pass");
    expect(screen.queryByText("Couldn't run the test.")).not.toBeInTheDocument();
  });

  /** @scenario "Rows that cannot be read offer a retry" */
  it("offers Retry when the traces or the dataset cannot be read, and runs typed rows", async () => {
    store.previewFails = true;
    store.datasetFails = true;
    renderNew();
    const retry = async () =>
      user().click(
        within(await screen.findByTestId("judge-test-rows-failed")).getByRole("button", {
          name: "Retry",
        }),
      );
    await retry();
    await pickSource("Support QA");
    await retry();
    expect(store.retried).toEqual(["traces", "dataset"]);
    await pickSource("Typed rows");
    await setCell("judge-test-cell-typed-0-output", "It ships today.");
    await run();
    expect(await answerIn("typed-0")).toHaveTextContent("pass");
  });

  /** @scenario "A query of the member's own is never saved" */
  it("writes no online evaluation when the query over Traces changed", async () => {
    renderNew();
    await row("trace_1");
    await writeStatement(FILTERED);
    await setName("Polite answers");
    await save();
    await waitFor(() => expect(written("evaluators.create")).toHaveLength(1));
    expect(written("monitors.patch")).toEqual([]);
  });

  /** @scenario "A new evaluator is saved" */
  it("writes the evaluator and opens its page", async () => {
    const { host } = renderNew();
    await setPrompt(PROMPT);
    await setName("Answers the question");
    await save();
    await waitFor(() => expect(host.navigations).toEqual(["/web-app/evaluators/evaluator_new"]));
    expect(written("evaluators.create")[0]).toMatchObject({
      projectId: "proj-1",
      name: "Answers the question",
      type: "evaluator",
      config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: PROMPT } },
    });
  });

  /** @scenario "A name is typed with an input method" */
  it("keeps the name field open while a character is being composed", async () => {
    renderNew();
    const field = await screen.findByTestId("evaluation-name");
    await user().click(field);
    fireEvent.change(field, { target: { value: "回答" } });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(screen.getByTestId("evaluation-name")).toHaveValue("回答");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByTestId("evaluation-title")).toHaveTextContent("回答");
    expect(screen.getByTestId("edit-evaluation-name")).toHaveFocus();
  });

  /** @scenario "A new evaluator is not edited while it is written" */
  it("closes the name and the judge until the evaluator is written or refused", async () => {
    let answer = () => {};
    store.writesUntil = new Promise((resolve) => {
      answer = resolve;
    });
    store.failNext = ["evaluators.create"];
    const { host } = renderNew();
    await setPrompt(PROMPT);
    await setName("Answers the question");
    const isClosed = (testId: string) => screen.getByTestId(testId).closest("[inert]") !== null;
    expect(isClosed("judge-prompt")).toBe(false);
    await save();
    await waitFor(() => expect(isClosed("judge-prompt")).toBe(true));
    expect(isClosed("evaluation-title")).toBe(true);
    answer();
    await waitFor(() => expect(host.failures).toHaveLength(1));
    await waitFor(() => expect(isClosed("judge-prompt")).toBe(false));
    expect(screen.getByTestId("judge-prompt")).toHaveDisplayValue(PROMPT);
  });

  /** @scenario "What was tested stays after the first save" */
  it("opens the saved evaluator on the typed rows with their answers and the query", async () => {
    const { unmount, host } = renderNew();
    await row("trace_1");
    await writeStatement(FILTERED);
    await setPrompt(PROMPT);
    await judgeTypedRows();
    await setName("Answers the question");
    await save();
    await waitFor(() => expect(host.navigations).toEqual(["/web-app/evaluators/evaluator_new"]));
    unmount();
    store.evaluator = { ...SAVED, id: "evaluator_new" };
    renderPage({ evaluatorId: "evaluator_new" });
    expect(await screen.findByTestId("judge-test-cell-typed-0-output")).toHaveTextContent(
      "It ships today.",
    );
    expect(screen.getByTestId("judge-test-expected-typed-0")).toHaveTextContent("pass");
    expect(await answerIn("typed-0")).toHaveTextContent("pass");
    store.previewed = [];
    store.levels = [];
    await pickSource("Traces");
    await waitFor(() => expect(store.previewed.at(-1)?.query).toBe(FILTERED));
  });

  /** @scenario "What was tested stays after the first save" */
  it("keeps the answers of code as current once it is saved", async () => {
    const { unmount, host } = renderNew();
    await user().click(await screen.findByTestId("engine-code"));
    const code =
      'class Code:\n    def __call__(self, output: str = None):\n        return {"passed": True}\n';
    fireEvent.change(await screen.findByTestId("judge-code"), { target: { value: code } });
    await judgeTypedRows();
    await setName("Ships today");
    await save();
    await waitFor(() => expect(host.navigations).toHaveLength(1));
    unmount();
    store.evaluator = {
      ...SAVED,
      id: "evaluator_new",
      type: "code",
      config: written("evaluators.create")[0]?.config,
      engine: { kind: "code", source: "inline" },
    };
    renderPage({ evaluatorId: "evaluator_new" });
    const answer = await answerIn("typed-0");
    expect(answer).toHaveTextContent("pass");
    expect(answer).not.toHaveAttribute("data-stale");
  });

  /** @scenario "An evaluator opened later starts with a clean test" */
  it("starts clean when the saved evaluator is opened again", async () => {
    const created = renderNew();
    await setPrompt(PROMPT);
    await judgeTypedRows();
    await setName("Answers the question");
    await save();
    await waitFor(() => expect(created.host.navigations).toHaveLength(1));
    created.unmount();
    store.evaluator = { ...SAVED, id: "evaluator_new" };
    const first = renderPage({ evaluatorId: "evaluator_new" });
    await screen.findByTestId("judge-test-cell-typed-0-output");
    first.unmount();
    renderPage({ evaluatorId: "evaluator_new" });
    expect(await row("trace_1")).toBeInTheDocument();
    expect(screen.queryByTestId("judge-test-row-typed-0")).not.toBeInTheDocument();
  });

  /** @scenario "A row is added to a dataset" */
  it("hands a typed row and a trace's row to the drawer that adds to a dataset", async () => {
    const { host } = renderNew();
    const trace = await openRow("trace_1");
    await user().click(trace.getByRole("button", { name: "Add to dataset" }));
    expect(host.datasetRows).toEqual([
      { trace_id: "trace_1", input: "Where is my order?", output: "It ships tomorrow." },
    ]);
    await user().click(trace.getByRole("button", { name: "Back to the rows" }));
    await judgeTypedRows();
    const typed = await openRow("typed-0");
    await user().click(typed.getByRole("button", { name: "Add to dataset" }));
    expect(host.datasetRows).toEqual([
      { input: "", output: "It ships today.", expected_output: "pass" },
    ]);
  });

  /** @scenario "A row that cannot be added to a dataset" */
  it("turns it off on an empty row and hides it from who may not add", async () => {
    const first = renderNew();
    await pickSource("Typed rows");
    const empty = await openRow("typed-0");
    expect(empty.getByRole("button", { name: "Add to dataset" })).toBeDisabled();
    first.unmount();
    renderPage(
      {},
      GRANTS.filter((grant) => grant !== "datasets:create"),
    );
    const trace = await openRow("trace_1");
    expect(trace.queryByRole("button", { name: "Add to dataset" })).not.toBeInTheDocument();
  });

  /** @scenario "Save says what is missing" */
  it("writes nothing and marks a missing name and prompt", async () => {
    renderNew();
    await setPrompt("");
    await save();
    expect(store.writes).toEqual([]);
    expect(screen.getByTestId("save-issues")).toBeInTheDocument();
    expect(screen.getByText("Name this evaluator.")).toBeInTheDocument();
    expect(screen.getByTestId("judge-prompt")).toHaveAttribute("aria-invalid", "true");
  });

  /** @scenario "A new evaluator from a template" */
  it("opens with the template's name, judge and query, and records it on save", async () => {
    const template: EvaluatorTemplate = {
      id: "polite",
      version: 2,
      name: "Polite answers",
      question: "Is the answer polite?",
      level: "trace",
      useCases: ["support"],
      security: false,
      searchWords: [],
      query: "SELECT TraceId, CapturedOutput AS output FROM traces",
      span: null,
      judge: { engine: "llm_judge", resultType: "pass_fail", prompt: "Is {{output}} polite?" },
    };
    store.templates = [template];
    renderPage({ templateId: "polite" });
    expect(await screen.findByTestId("judge-prompt")).toHaveDisplayValue("Is {{output}} polite?");
    expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Polite answers");
    await waitFor(() => expect(store.previewed.at(-1)?.query).toBe(template.query));
    await save();
    await waitFor(() =>
      expect(written("evaluators.create")[0]).toMatchObject({
        name: "Polite answers",
        template: { id: "polite", version: 2 },
      }),
    );
  });
});

describe("given a saved evaluator no online evaluation uses", () => {
  /** @scenario "Run judges the rows with the unsaved evaluator" */
  it("judges every row with the changed prompt and counts the answers", async () => {
    renderSaved();
    await row("trace_1");
    await setPrompt(`${PROMPT} Say why.`);
    await run();
    expect(await answerIn("trace_1")).toHaveTextContent("pass");
    expect(await answerIn("trace_2")).toHaveTextContent("fail");
    for (const input of store.tested as TestInput[]) {
      expect(input.draft.settings.prompt).toBe(`${PROMPT} Say why.`);
      expect(input.rows.map(({ traceId }) => traceId)).toEqual(input.rows.map(({ id }) => id));
    }
    const summary = screen.getByTestId("judge-test-summary");
    expect(summary).toHaveTextContent("Pass 1");
    expect(summary).toHaveTextContent("Fail 1");
    await waitFor(() => expect(summary).toHaveTextContent(/\$0\.0008 · \d+\.\d s/));
    expect(store.writes).toEqual([]);
  });

  /** @scenario "Run judges the rows with the examples the evaluator learns from" */
  it("judges every row with the examples the evaluator holds", async () => {
    store.evaluator = { ...SAVED, engine: { ...SAVED.engine, examples: [EXAMPLE] } };
    renderSaved();
    await row("trace_1");
    await setPrompt(`${PROMPT} Say why.`);
    await run();
    await answerIn("trace_1");
    expect(lastTest().draft.settings.prompt).toBe(`${PROMPT} Say why.`);
    expect(lastTest().draft.engine).toMatchObject({ examples: [EXAMPLE] });
  });

  /** @scenario "An answer shows what it was before the change" */
  it("says what a row answered before the prompt changed", async () => {
    renderSaved();
    await row("trace_1");
    await run();
    expect(await answerIn("trace_1")).toHaveTextContent("pass");
    await setPrompt(`Be strict. ${PROMPT}`);
    expect(await answerIn("trace_1")).toHaveAttribute("data-stale");
    await run();
    await waitFor(async () => expect(await answerIn("trace_1")).toHaveTextContent("fail"));
    expect(await row("trace_1")).toHaveTextContent("was pass");
    expect(await row("trace_2")).not.toHaveTextContent("was");
  });

  /** @scenario "A row opens with what the judge read and why it answered" */
  it("opens a row with its answer, the reason and each variable, and steps to the next", async () => {
    renderSaved();
    await row("trace_1");
    await run();
    await answerIn("trace_1");
    await user().click(screen.getByTestId("judge-test-open-trace_1"));
    const details = await screen.findByTestId("judge-test-row-details");
    expect(details).toHaveTextContent("It says when it ships.");
    expect(details).toHaveTextContent("{{input}}");
    expect(details).toHaveTextContent("Where is my order?");
    const runs = store.tested.length;
    await user().click(within(details).getByRole("button", { name: "Run this row" }));
    await waitFor(() => expect(store.tested).toHaveLength(runs + 1));
    expect(lastTest().rows.map(({ id }) => id)).toEqual(["trace_1"]);
    await user().click(within(details).getByRole("button", { name: "Next row" }));
    expect(screen.getByTestId("judge-test-row-details")).toHaveTextContent("Cancel my plan");
    await user().click(screen.getByRole("button", { name: "Previous row" }));
    expect(screen.getByTestId("judge-test-row-details")).toHaveTextContent("Where is my order?");
  });

  /** @scenario "A row is not run alone while the others run" */
  it("keeps Run this row off until the whole run ends", async () => {
    let finish: () => void = () => undefined;
    const until = new Promise<void>((resolve) => {
      finish = () => resolve();
    });
    store.held = { rowId: "trace_2", until };
    renderSaved();
    await row("trace_1");
    await run();
    await answerIn("trace_1");
    const details = await openRow("trace_1");
    expect(details.getByRole("button", { name: "Run this row" })).toBeDisabled();
    finish();
    await waitFor(() =>
      expect(details.getByRole("button", { name: "Run this row" })).toBeEnabled(),
    );
  });
});

describe("given an online evaluation and a guardrail that use the evaluator", () => {
  beforeEach(() => {
    store.monitors = [monitorOf(), GUARDRAIL];
  });

  /** @scenario "An evaluator an online evaluation uses opens on that evaluation's query" */
  it("reads the rows with the online evaluation's own query", async () => {
    renderSaved();
    await row("trace_1");
    expect(screen.getByTestId("judge-test-source")).toHaveTextContent("Support answers");
    expect(store.previewed.at(-1)?.query).toBe(STATEMENT);
  });

  describe("given an online evaluation with conditions under Only when", () => {
    const CONDITIONS = [{ field: "input", rule: "contains", value: "order" }];
    const open = async (overrides: Input) => {
      store.monitors = [monitorOf({ preconditions: CONDITIONS, ...overrides })];
      renderSaved();
      await waitFor(() => expect(store.previewed).not.toEqual([]));
    };

    /** @scenario "An online evaluation's conditions decide its rows too" */
    it("lists the matches that meet them, and says how many it checked when none do", async () => {
      store.refusedMatches = 200;
      await open({ preconditionsAfterQuery: true });
      expect(store.previewed.at(-1)?.preconditions).toEqual(CONDITIONS);
      expect(await screen.findByTestId("judge-test-empty")).toHaveTextContent(
        "0 of the first 200 match.",
      );
    });

    /** @scenario "An online evaluation's conditions decide its rows too" */
    it("names the conditions when every match was checked and none meets them", async () => {
      store.refusedMatches = "all";
      await open({ preconditionsAfterQuery: true });
      expect(await screen.findByTestId("judge-test-empty")).toHaveTextContent(
        "No trace in this range matches the query and the online evaluation's conditions.",
      );
    });

    /** @scenario "An online evaluation's conditions decide its rows too" */
    it("leaves no row out for conditions that do not apply yet", async () => {
      await open({ preconditionsAfterQuery: false });
      expect(store.previewed.at(-1)).not.toHaveProperty("preconditions");
      expect(await row("trace_1")).toBeInTheDocument();
    });

    /** @scenario "An online evaluation's conditions show under its query" */
    it("reads them in words, with the way to the editor that changes them", async () => {
      const channel = { field: "metadata.value", key: "channel", rule: "is", value: "web" };
      await open({ preconditionsAfterQuery: true, preconditions: [...CONDITIONS, channel] });
      const shown = within(await screen.findByTestId("only-when-summary"));
      expect(shown.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
        'Input contains "order"',
        'Metadata channel is "web"',
      ]);
      expect(shown.queryByRole("textbox")).not.toBeInTheDocument();
      expect(shown.queryByTestId("only-when-note")).not.toBeInTheDocument();
      expect(
        shown.getByRole("link", { name: "Edit the conditions of Support answers" }),
      ).toHaveAttribute("href", expect.stringMatching(/\/online-evaluations\/monitor_1\/edit$/));
    });

    /** @scenario "An online evaluation's conditions show under its query" */
    it("says when they do not apply yet", async () => {
      await open({ preconditionsAfterQuery: false });
      expect(await screen.findByTestId("only-when-note")).toHaveTextContent("Not active yet");
    });

    /** @scenario "An online evaluation's conditions show under its query" */
    it("says that nothing is judged when what is stored cannot be read", async () => {
      await open({ preconditions: {}, preconditionsAfterQuery: true });
      expect(await screen.findByTestId("only-when-note")).toHaveTextContent(
        "Cannot be read, so nothing is judged",
      );
    });

    /** @scenario "A list no run can read says that nothing is judged" */
    it.each([
      ["an unknown rule", { field: "input", rule: "sounds_like", value: "order" }],
      ["an empty value", { field: "input", rule: "contains", value: "" }],
    ])("says that nothing is judged for a list with %s", async (_case, unread) => {
      await open({ preconditions: [...CONDITIONS, unread], preconditionsAfterQuery: true });
      expect(await screen.findByTestId("only-when-note")).toHaveTextContent(
        "Cannot be read, so nothing is judged",
      );
      expect(store.previewed.at(-1)?.preconditions).toEqual([
        { field: "traces.error", rule: "is", value: "query_only" },
      ]);
    });

    /** @scenario "An online evaluation's conditions show under its query" */
    it("shows none for an online evaluation without any", async () => {
      await open({ preconditions: [] });
      await row("trace_1");
      expect(screen.queryByTestId("only-when-summary")).not.toBeInTheDocument();
    });

    /** @scenario "An online evaluation's conditions show under its query" */
    it("takes them away with the online evaluation once Traces is picked", async () => {
      await open({ preconditionsAfterQuery: true });
      await screen.findByTestId("only-when-summary");
      await pickSource("Traces");
      await waitFor(() =>
        expect(screen.queryByTestId("only-when-summary")).not.toBeInTheDocument(),
      );
    });
  });

  /** @scenario "Saving a changed query changes the online evaluation" */
  it("says so, and writes the query alone and no version", async () => {
    renderSaved();
    await row("trace_1");
    expect(screen.queryByTestId("shared-query-changed")).not.toBeInTheDocument();
    await writeStatement(FILTERED);
    expect(await screen.findByTestId("shared-query-changed")).toHaveTextContent(
      "Saving also changes the online evaluation.",
    );
    await save();
    await waitFor(() => expect(written("monitors.patch")).toHaveLength(1));
    expect(written("monitors.patch")[0]).toEqual({
      projectId: "proj-1",
      id: "monitor_1",
      revision: savedAt(0),
      changes: { query: FILTERED, level: "trace", sample: 0.25, schedule: null, endRule: null },
    });
    expect(written("evaluators.update")).toEqual([]);
    await waitFor(() =>
      expect(screen.queryByTestId("shared-query-changed")).not.toBeInTheDocument(),
    );
  });

  /** @scenario "Edit with Langy changes the query an online evaluation shares" */
  it("applies Langy's query to what Save writes, and Undo takes it out again", async () => {
    renderSaved();
    await row("trace_1");
    await askLangy();
    expect(store.rewrite.writes.map(({ input }) => input)).toEqual([
      expect.objectContaining({ query: STATEMENT, level: "trace", request: "only support" }),
    ]);
    expect(await screen.findByTestId("shared-query-changed")).toBeInTheDocument();
    expect(screen.getByTestId("langy-changed")).toHaveTextContent("Langy changed the query");

    await user().click(screen.getByTestId("langy-undo"));
    await waitFor(() =>
      expect(screen.queryByTestId("shared-query-changed")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("edit-with-langy")).toBeInTheDocument();
    expect(written("monitors.patch")).toEqual([]);
  });

  /** @scenario "Saving keeps the query Langy changed" */
  it("ends Keep and Undo once the query is saved", async () => {
    renderSaved();
    await row("trace_1");
    await askLangy();
    await screen.findByTestId("shared-query-changed");
    await save();
    await waitFor(() => expect(written("monitors.patch")).toHaveLength(1));

    expect(await screen.findByTestId("edit-with-langy")).toBeInTheDocument();
    expect(screen.queryByTestId("langy-changed")).not.toBeInTheDocument();
    expect(screen.queryByTestId("shared-query-changed")).not.toBeInTheDocument();
  });

  /** @scenario "A save under way does not end a change Langy makes after it" */
  it("keeps Keep and Undo when an earlier query finishes saving", async () => {
    let finish: () => void = () => undefined;
    renderSaved();
    await row("trace_1");
    await writeStatement(`${STATEMENT}\nWHERE TraceName = 'sales'`);
    store.writesUntil = new Promise<void>((resolve) => {
      finish = () => resolve();
    });
    await save();
    await askLangy();
    await screen.findByTestId("langy-changed");

    await act(async () => finish());

    await waitFor(() => expect(store.revision).not.toBe(savedAt(0)));
    await waitFor(() => expect(screen.getByTestId("save-evaluator")).toBeEnabled());
    expect(screen.getByTestId("langy-changed")).toBeInTheDocument();
    expect(screen.getByTestId("query-statement")).toHaveValue(FILTERED);
  });

  describe("when the query is hidden after Langy was asked", () => {
    const hideAndShow = [
      [
        "a row opens and closes",
        async () => {
          const details = await openRow("trace_1");
          return async () => {
            await user().click(details.getByRole("button", { name: "Back to the rows" }));
          };
        },
      ],
      [
        "another source is picked and left",
        async () => {
          await pickSource("Traces");
          return () => pickSource("Support answers");
        },
      ],
    ] as const;

    /** @scenario "Langy's change outlives an open row and another source" */
    it.each(hideAndShow)("still undoes Langy's change after %s", async (_case, hide) => {
      renderSaved();
      await row("trace_1");
      await askLangy();
      await screen.findByTestId("langy-changed");

      const show = await hide();
      await show();

      await user().click(await screen.findByTestId("langy-undo"));
      await waitFor(() =>
        expect(screen.queryByTestId("shared-query-changed")).not.toBeInTheDocument(),
      );
      expect(screen.getByTestId("edit-with-langy")).toBeInTheDocument();
    });

    /** @scenario "Langy's change outlives an open row and another source" */
    it.each(hideAndShow)("applies an answer that came after %s", async (_case, hide) => {
      store.rewrite.held = [];
      renderSaved();
      await row("trace_1");
      await askLangy();

      const show = await hide();
      await releaseAnswers(store.rewrite);
      await show();

      expect(await screen.findByTestId("langy-changed")).toBeInTheDocument();
      expect(await screen.findByTestId("shared-query-changed")).toBeInTheDocument();
    });
  });

  /** @scenario "A changed query is saved on the online evaluation as it was opened" */
  it("saves on what it opened, then on its own last save", async () => {
    renderSaved();
    await row("trace_1");
    await writeStatement(FILTERED);
    await save();
    await waitFor(() => expect(written("monitors.patch")).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByTestId("shared-query-changed")).not.toBeInTheDocument(),
    );
    fireEvent.change(screen.getByTestId("query-statement"), { target: { value: STATEMENT } });
    await save();
    await waitFor(() => expect(written("monitors.patch")).toHaveLength(2));
    expect(written("monitors.patch").map(({ revision }) => revision)).toEqual([
      savedAt(0),
      savedAt(1),
    ]);
  });

  /** @scenario "A query changed elsewhere since it was opened is not saved over" */
  it("says the save failed, writes no evaluator and keeps the change on the page", async () => {
    const { host } = renderSaved();
    await row("trace_1");
    store.revision = savedAt(30);
    await setPrompt(`${PROMPT} Say why.`);
    await writeStatement(FILTERED);
    await save();
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(host.failures[0]?.error).toMatchObject({ code: "monitor_changed" });
    expect(written("evaluators.update")).toEqual([]);
    expect(screen.getByTestId("shared-query-changed")).toBeInTheDocument();
  });

  /** @scenario "A query saved before the evaluator failed is not written again" */
  it("writes only the version on the next Save", async () => {
    store.failNext = ["evaluators.update"];
    const { host } = renderSaved();
    await row("trace_1");
    await setPrompt(`${PROMPT} Say why.`);
    await writeStatement(FILTERED);
    await save();
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(screen.queryByTestId("shared-query-changed")).not.toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId("save-version")).toBeEnabled());
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(written("evaluators.update")).toHaveLength(2));
    expect(written("monitors.patch")).toHaveLength(1);
  });

  /** @scenario "A judge the server would refuse leaves the query as it was" */
  it("asks about the judge before the query is saved", async () => {
    store.failNext = ["evaluators.checkUpdate"];
    const { host } = renderSaved();
    await row("trace_1");
    await setPrompt(`${PROMPT} Say why.`);
    await writeStatement(FILTERED);
    await save();
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(written("monitors.patch")).toEqual([]);
    expect(written("evaluators.update")).toEqual([]);
    expect(screen.getByTestId("shared-query-changed")).toBeInTheDocument();
  });

  /** @scenario "Saving a changed judge writes a version" */
  it("asks what changed, says who gets the version and writes it once", async () => {
    const { host } = renderSaved();
    await setPrompt(`${PROMPT} Say why.`);
    await save();
    const dialog = await screen.findByTestId("save-evaluator-dialog");
    expect(dialog).toHaveTextContent("Save as v4");
    expect(within(dialog).getByTestId("save-use-monitor_1")).toHaveTextContent("gets v4");
    expect(within(dialog).getByTestId("save-use-guardrail_1")).toHaveTextContent("stays on v3");
    fireEvent.change(within(dialog).getByTestId("version-message"), {
      target: { value: "Ask for a reason" },
    });
    await user().click(within(dialog).getByTestId("save-version"));
    await waitFor(() => expect(host.successes).toEqual([{ title: "Saved as v4" }]));
    expect(written("evaluators.update")).toHaveLength(1);
    expect(written("evaluators.update")[0]).toMatchObject({
      id: "evaluator_1",
      commitMessage: "Ask for a reason",
      config: { settings: { prompt: `${PROMPT} Say why.` } },
    });
    expect(written("evaluators.assignLabel")).toEqual([]);
  });

  /** @scenario "The evaluator page saves PII detection older than its price without the plan" */
  it.each([
    { one: "one from before the price", before: true, saves: 1 },
    { one: "one whose age cannot be read", before: "unread" as const, saves: 1 },
    { one: "one made since", before: false, saves: 0 },
  ])("saves a new threshold of $one $saves times", async ({ before, saves }) => {
    store.piiUnavailable = {
      reason: "PII detection needs a paid plan.",
      howToEnable: "Upgrade your plan to use it.",
      upgrade: true,
    };
    store.piiBeforePrice = before;
    store.evaluator = {
      ...SAVED,
      config: { evaluatorType: "presidio/pii_detection", settings: {} },
      engine: null,
    } as never;
    renderSaved();

    expect(await screen.findByTestId("pii-unavailable")).toHaveTextContent(
      saves ? "This runs the free simple check." : "PII detection needs a paid plan.",
    );
    fireEvent.change(screen.getByTestId("pii-threshold"), { target: { value: "0.7" } });
    await save();
    if (saves) await user().click(await screen.findByTestId("save-version"));

    await waitFor(() => expect(written("evaluators.update")).toHaveLength(saves));
    const refusals = screen.queryAllByText(/PII detection cannot run here/);
    expect(refusals.length > 0).toBe(saves === 0);
  });

  /** @scenario "The evaluator page asks the price before a version starts PII detection" */
  it("asks the price of PII detection before the version", async () => {
    store.monitors = [monitorOf({ enabled: true }), GUARDRAIL];
    renderSaved();
    await user().click(await screen.findByTestId("engine-pii"));
    await save();
    await user().click(await screen.findByTestId("save-version"));

    await screen.findByTestId("pii-price-dialog");
    expect(store.writes).toEqual([]);
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(store.writes).toHaveLength(1));
    expect(written("evaluators.update")[0]).toMatchObject({
      config: { evaluatorType: "presidio/pii_detection" },
    });
  });

  /** @scenario "An accepted price holds when a label could not be moved" */
  it("accepts the price once when the label is moved by a later Save", async () => {
    store.monitors = [monitorOf({ enabled: true, evaluatorLabel: "production" })];
    store.piiTerms = "not_accepted";
    store.failNext = ["evaluators.assignLabel"];
    const { host } = renderPage({ evaluatorId: "evaluator_1" }, [...GRANTS, "organization:manage"]);
    await user().click(await screen.findByTestId("engine-pii"));
    await save();
    await user().click(await screen.findByTestId("move-label-production"));
    await user().click(screen.getByTestId("save-version"));
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByTestId("save-evaluator-dialog")).not.toBeInTheDocument(),
    );

    await save();
    await waitFor(() => expect(written("evaluators.assignLabel")).toHaveLength(2));
    expect(store.writes.map(({ procedure }) => procedure)).toEqual([
      "monitors.acceptPiiChecksPrice",
      "evaluators.update",
      "evaluators.assignLabel",
      "evaluators.assignLabel",
    ]);
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });

  /** @scenario "The evaluator page writes nothing when the price is declined" */
  it("writes nothing when the price is declined", async () => {
    store.monitors = [monitorOf({ enabled: true })];
    renderSaved();
    await user().click(await screen.findByTestId("engine-pii"));
    await save();
    const saveVersion = await screen.findByTestId("save-version");
    // The save dialog hides all that is outside it a frame after it opens: the price dialog too,
    // were it open by then.
    const behind = screen.getByTestId("save-evaluator");
    await waitFor(() => expect(behind.closest("[aria-hidden=true]")).not.toBeNull());
    await user().click(saveVersion);

    const price = await screen.findByTestId("pii-price-dialog");
    await user().click(within(price).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("pii-price-dialog")).toBeNull());
    expect(screen.getByTestId("save-evaluator-dialog")).toBeInTheDocument();
    expect(store.writes).toEqual([]);
  });

  /** A gateway guardrail that names the evaluator itself, at its latest version. */
  const NAMING = { evaluatorId: "evaluator_1", evaluatorLabel: null, usesMonitor: false };
  const savePii = async () => {
    renderSaved();
    await user().click(await screen.findByTestId("engine-pii"));
    await save();
    await user().click(await screen.findByTestId("save-version"));
  };

  /** @scenario "The evaluator page counts the gateway guardrails that name the evaluator" */
  it("asks the price for a gateway guardrail that gets the version", async () => {
    store.guardrails = [{ ...NAMING, id: "gr_latest" }];
    await savePii();

    await screen.findByTestId("pii-price-dialog");
    expect(store.writes).toEqual([]);
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(written("evaluators.update")).toHaveLength(1));
    expect(store.writes).toHaveLength(1);
  });

  /** @scenario "The evaluator page counts the gateway guardrails that name the evaluator" */
  it("asks no price for a gateway guardrail that does not get the version", async () => {
    store.guardrails = [
      { ...NAMING, id: "gr_production", evaluatorLabel: "production" },
      { ...NAMING, id: "gr_monitor", usesMonitor: true },
      { ...NAMING, id: "gr_other", evaluatorId: "evaluator_2" },
    ];
    await savePii();

    await waitFor(() => expect(written("evaluators.update")).toHaveLength(1));
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });

  /** @scenario "The evaluator page asks the price when it cannot read the gateway guardrails" */
  it.each([
    { why: "could not be read", error: new Error("offline") },
    {
      why: "may not be seen",
      error: Object.assign(new Error("no"), { data: { httpStatus: 403 } }),
    },
  ])("asks the price when the gateway guardrails $why", async ({ error }) => {
    store.guardrailsError = error;
    await savePii();

    await screen.findByTestId("pii-price-dialog");
    expect(store.writes).toEqual([]);
  });

  /** @scenario "The evaluator page asks no price where no evaluation starts PII detection" */
  it("asks no price when the evaluations that would run it are off", async () => {
    store.monitors = [monitorOf({ enabled: false })];
    renderSaved();
    await user().click(await screen.findByTestId("engine-pii"));
    await save();
    await user().click(await screen.findByTestId("save-version"));

    await waitFor(() => expect(written("evaluators.update")).toHaveLength(1));
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
    expect(written("monitors.toggle")).toEqual([]);
  });

  /** @scenario "A label is moved to the new version" */
  it("moves a ticked label to the new version", async () => {
    renderSaved();
    await setPrompt(`${PROMPT} Say why.`);
    await save();
    await user().click(await screen.findByTestId("move-label-production"));
    expect(screen.getByTestId("save-use-guardrail_1")).toHaveTextContent("gets v4");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() =>
      expect(written("evaluators.assignLabel")).toEqual([
        { projectId: "proj-1", evaluatorId: "evaluator_1", label: "production", version: 4 },
      ]),
    );
  });

  /** @scenario "The save dialog names a variable a query does not select" */
  it("names the variable an online evaluation's query does not select", async () => {
    renderSaved();
    await setPrompt(`${PROMPT} Follow {{policy}}.`);
    await save();
    expect(await screen.findByTestId("save-use-monitor_1")).toHaveTextContent(
      "Its query does not select {{policy}}",
    );
  });

  /** @scenario "A save that stops half way finishes on the next press" */
  it("moves the label on the next Save, with no second version", async () => {
    store.failNext = ["evaluators.assignLabel"];
    const { host } = renderSaved();
    await setPrompt(`${PROMPT} Say why.`);
    await save();
    await user().click(await screen.findByTestId("move-label-production"));
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByTestId("save-evaluator-dialog")).not.toBeInTheDocument(),
    );
    await save();
    await waitFor(() => expect(written("evaluators.assignLabel")).toHaveLength(2));
    expect(written("evaluators.update")).toHaveLength(1);
  });

  /** @scenario "Leaving with a label left to move asks first" */
  it("asks before leaving until the label is moved", async () => {
    store.failNext = ["evaluators.assignLabel"];
    const { host } = renderSaved();
    await setPrompt(PROMPT + " Say why.");
    await save();
    await user().click(await screen.findByTestId("move-label-production"));
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    await waitFor(() => expect(store.asksToLeave()).toBe(true));
    await waitFor(() =>
      expect(screen.queryByTestId("save-evaluator-dialog")).not.toBeInTheDocument(),
    );
    await save();
    await waitFor(() => expect(written("evaluators.assignLabel")).toHaveLength(2));
    await waitFor(() => expect(store.asksToLeave()).toBe(false));
  });

  /** @scenario "A label left to move follows a save that only renames" */
  it("moves the label to the version the rename writes", async () => {
    store.failNext = ["evaluators.assignLabel"];
    const { host } = renderSaved();
    await setPrompt(`${PROMPT} Say why.`);
    await save();
    await user().click(await screen.findByTestId("move-label-production"));
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByTestId("save-evaluator-dialog")).not.toBeInTheDocument(),
    );
    await setName("Answers the customer");
    await save();
    await waitFor(() => expect(written("evaluators.assignLabel")).toHaveLength(2));
    expect(written("evaluators.assignLabel")[1]).toMatchObject({ label: "production", version: 5 });
    expect(written("evaluators.update")[1]).toMatchObject({ name: "Answers the customer" });
  });

  /** @scenario "The save dialog waits for the versions" */
  it("opens the dialog once the versions are read", async () => {
    store.versionsRead = "loading";
    renderSaved();
    await setPrompt(`${PROMPT} Say why.`);
    await save();
    expect(screen.getByTestId("save-evaluator")).toBeDisabled();
    expect(screen.queryByTestId("save-evaluator-dialog")).not.toBeInTheDocument();
    store.versionsRead = "ready";
    await setPrompt(`${PROMPT} Say why, briefly.`);
    expect(await screen.findByTestId("save-evaluator-dialog")).toHaveTextContent("Save as v4");
  });

  /** @scenario "The save dialog says when the versions cannot be read" */
  it("claims nothing about who gets the version, and still saves", async () => {
    store.versionsRead = "failed";
    renderSaved();
    await setPrompt(`${PROMPT} Say why.`);
    await save();
    const dialog = await screen.findByTestId("save-evaluator-dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Couldn't read the evaluator's versions.",
    );
    expect(within(dialog).queryByTestId("save-use-guardrail_1")).not.toBeInTheDocument();
    await user().click(within(dialog).getByTestId("save-version"));
    await waitFor(() => expect(written("evaluators.update")).toHaveLength(1));
  });

  /** @scenario "The evaluator's uses are listed" */
  it("lists the online evaluations and guardrails with the version each runs", async () => {
    store.monitors = [
      monitorOf(),
      monitorOf({ id: "monitor_2", name: "Sales answers" }),
      GUARDRAIL,
      monitorOf({ id: "monitor_3", name: "Another", evaluatorId: "evaluator_2" }),
    ];
    renderSaved();
    const uses = await screen.findByRole("region", { name: "Online evaluations and guardrails" });
    expect(within(uses).getByTestId("evaluator-use-monitor_1")).toHaveTextContent("latest · v3");
    expect(within(uses).getByTestId("evaluator-use-monitor_2")).toHaveTextContent("Sales answers");
    expect(within(uses).getByTestId("evaluator-use-guardrail_1")).toHaveTextContent(
      "production · v3",
    );
    expect(within(uses).queryByText("Another")).not.toBeInTheDocument();
  });
});

describe("given an evaluator the page cannot edit", () => {
  /** @scenario "An evaluator that is gone says so" */
  it("says the evaluator does not exist anymore", async () => {
    store.evaluator = null;
    renderSaved();
    expect(await screen.findByTestId("evaluator-failed")).toHaveTextContent(
      "This evaluator does not exist anymore.",
    );
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  /** @scenario "A failed read offers a retry" */
  it("offers Retry when it cannot be read", async () => {
    store.evaluatorFails = true;
    renderSaved();
    expect(await screen.findByTestId("evaluator-failed")).toHaveTextContent(
      "Couldn't load the evaluator.",
    );
    await user().click(screen.getByRole("button", { name: "Retry" }));
    expect(store.retried).toEqual(["evaluator"]);
  });

  /** @scenario "An evaluator the page cannot write opens in the drawer" */
  it("offers the drawer for a ready-made evaluator", async () => {
    store.evaluator = { ...SAVED, engine: null, config: { evaluatorType: "ragas/faithfulness" } };
    const { host } = renderSaved();
    await user().click(await screen.findByRole("button", { name: "Open the drawer" }));
    expect(host.overlays).toEqual([
      {
        drawer: "evaluatorEditor",
        params: { evaluatorId: "evaluator_1", evaluatorType: "ragas/faithfulness" },
      },
    ]);
    expect(screen.queryByTestId("judge-prompt")).not.toBeInTheDocument();
  });
});

describe("given the examples a judge learns from", () => {
  const examples = () => screen.findByTestId("judge-examples");

  /** @scenario "A correction is added to the judge's examples" */
  it("adds a ticked correction to the draft and tests with it", async () => {
    store.corrections = [correctionOf("b"), correctionOf("a")];
    renderSaved();
    await row("trace_1");
    expect(await examples()).toHaveTextContent("0 of 8");
    await addCorrection("a");

    expect(await examples()).toHaveTextContent("1 of 8");
    expect(within(await examples()).getByTestId("review-example")).toHaveTextContent(
      "Refund? Reply aShould be Fail. Why a",
    );
    await run();
    await answerIn("trace_1");
    expect(lastTest().draft.engine).toMatchObject({ examples: [correctionOf("a")] });
    expect(store.writes).toEqual([]);

    await user().click(screen.getByTestId("add-from-reviews"));
    await screen.findByRole("checkbox", { name: /Reply b/ });
    expect(screen.queryByRole("checkbox", { name: /Reply a/ })).not.toBeInTheDocument();
  });

  /** @scenario "Added and removed examples are saved as one version" */
  it("sends what was added and removed in the version it writes", async () => {
    store.corrections = [correctionOf("a")];
    const { host } = renderHolding([EXAMPLE]);
    await user().click(await screen.findByRole("button", { name: /Remove example/ }));
    await addCorrection("a");
    await setPrompt(`${PROMPT} Say why.`);
    expect(store.asksToLeave()).toBe(true);
    await save();
    expect(await screen.findByTestId("examples-change")).toHaveTextContent(
      "1 example added, 1 removed",
    );
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(host.successes).toEqual([{ title: "Saved as v4" }]));
    expect(written("evaluators.update")).toHaveLength(1);
    expect(written("evaluators.update")[0]).toMatchObject({
      config: { settings: { prompt: `${PROMPT} Say why.` } },
      examples: { add: [correctionOf("a")], remove: ["annotation_1"] },
    });
  });

  /** @scenario "The page shows the answer a save stored" */
  it("shows the note the saved evaluator holds, and nothing left to save", async () => {
    store.corrections = [correctionOf("a")];
    const { host } = renderHolding([]);
    await addCorrection("a");
    const stored = { ...correctionOf("a"), note: "Name the date." };
    store.storedEngine = { ...SAVED.engine, examples: [stored] };
    await save();
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(host.successes).toEqual([{ title: "Saved as v4" }]));
    await waitFor(async () => expect(await examples()).toHaveTextContent("Name the date."));
    expect(store.asksToLeave()).toBe(false);
  });

  /** @scenario "An example the result type cannot answer leaves with the save" */
  it("marks it, says the save removes it and drops it once saved", async () => {
    renderHolding([EXAMPLE]);
    expect(await examples()).not.toHaveTextContent("Not used");
    await user().click(
      within(screen.getByTestId("judge-body")).getByText("Score", { selector: "span" }),
    );
    expect(within(await examples()).getByTestId("review-example")).toHaveTextContent(
      "Not used with this result type",
    );
    await save();
    expect(await screen.findByTestId("examples-change")).toHaveTextContent("1 example removed");
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(screen.queryByTestId("judge-examples")).not.toBeInTheDocument());
    expect(written("evaluators.update")[0]).toMatchObject({
      examples: { add: [], remove: ["annotation_1"] },
    });
  });

  /** @scenario "A judge takes no more examples than it can hold" */
  it("stops at 8 until one is removed", async () => {
    store.corrections = [correctionOf("a"), correctionOf("b")];
    renderHolding(Array.from({ length: 7 }, (_, index) => correctionOf(`held${index}`)));
    await user().click(await screen.findByTestId("add-from-reviews"));
    await user().click(await screen.findByRole("checkbox", { name: /Reply a/ }));
    expect(screen.getByRole("checkbox", { name: /Reply b/ })).toBeDisabled();
    await user().click(screen.getByTestId("add-corrections"));
    expect(await examples()).toHaveTextContent("8 of 8");
    await waitFor(() => expect(screen.getByTestId("add-from-reviews")).toBeDisabled());
    await user().click(screen.getByRole("button", { name: /Remove example.*held0/ }));
    expect(screen.getByTestId("add-from-reviews")).toBeEnabled();
  });

  /** @scenario "A ticked correction that is gone no longer counts" */
  it("frees its place and adds only what is still listed", async () => {
    store.corrections = [correctionOf("a"), correctionOf("b")];
    const held = Array.from({ length: 7 }, (_, index) => correctionOf(`held${index}`));
    store.evaluator = { ...SAVED, engine: { ...SAVED.engine, examples: held } };
    renderSaved();
    await user().click(await screen.findByTestId("add-from-reviews"));
    await user().click(await screen.findByRole("checkbox", { name: /Reply a/ }));
    expect(screen.getByTestId("add-corrections")).toHaveTextContent("Add 1");

    store.corrections = [correctionOf("b")];
    reread();
    expect(screen.getByTestId("add-corrections")).toBeDisabled();
    await user().click(screen.getByRole("checkbox", { name: /Reply b/ }));
    await user().click(screen.getByTestId("add-corrections"));
    expect(await examples()).toHaveTextContent("Reply b");
    expect(await examples()).toHaveTextContent("8 of 8");
  });

  /** @scenario "Corrections leave the page with the permission to read them" */
  it("lists none once the member may no longer read traces", async () => {
    store.corrections = [correctionOf("a")];
    store.evaluator = { ...SAVED, engine: { ...SAVED.engine, examples: [EXAMPLE] } };
    let lose: ((grant: string) => void) | undefined;
    function Page() {
      const [grants, setGrants] = useState<readonly string[]>(GRANTS);
      lose = (lost) => setGrants((held) => held.filter((grant) => grant !== lost));
      const host = new FakeMonitorHost({ editorEnabled: true, grants: new Set(grants) });
      return (
        <MonitorHostProvider value={host}>
          <EvaluatorEditorPage projectId="proj-1" projectSlug="web-app" evaluatorId="evaluator_1" />
        </MonitorHostProvider>
      );
    }
    renderWithMonitorHost(<Page />);
    expect(await screen.findByTestId("add-from-reviews")).toBeEnabled();

    act(() => lose?.("traces:view"));
    expect(screen.queryByTestId("add-from-reviews")).not.toBeInTheDocument();
    expect(await examples()).toHaveTextContent("Orders ship.");
  });

  /** @scenario "Examples are not shown where there are none to use" */
  it("shows no Examples on a new evaluator, or on a saved one with nothing to add", async () => {
    store.corrections = [correctionOf("a")];
    const page = renderNew();
    await screen.findByTestId("judge-body");
    expect(screen.queryByTestId("judge-examples")).not.toBeInTheDocument();
    page.unmount();

    store.corrections = [];
    renderSaved();
    await screen.findByTestId("judge-body");
    expect(screen.queryByTestId("judge-examples")).not.toBeInTheDocument();
  });

  /** @scenario "Corrections are read only for a member who can add them" */
  it.each(["evaluations:update", "traces:view", "annotations:view"])(
    "asks for none without %s",
    async (missing) => {
      store.corrections = [correctionOf("a")];
      store.evaluator = { ...SAVED, engine: { ...SAVED.engine, examples: [EXAMPLE] } };
      renderPage(
        { evaluatorId: "evaluator_1" },
        GRANTS.filter((grant) => grant !== missing),
      );
      expect(await examples()).toHaveTextContent("Orders ship.");
      expect(screen.queryByTestId("add-from-reviews")).not.toBeInTheDocument();
      expect(store.correctionsAsked).toEqual([]);
    },
  );

  /** @scenario "Adding a correction says who can read its text" */
  it("says the judged text is copied, above the corrections", async () => {
    store.corrections = [correctionOf("a")];
    renderSaved();
    await user().click(await screen.findByTestId("add-from-reviews"));
    const note = await screen.findByText(
      "Copies the judged text into the evaluator, where everyone who can open it can read it.",
    );
    const listed = screen.getByRole("checkbox", { name: /Reply a/ });
    expect(note.compareDocumentPosition(listed)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByTestId("corrections-cut")).not.toBeInTheDocument();
  });

  /** @scenario "Older corrections left out of the list are said to be" */
  it("says only recent corrections are listed, also when none is", async () => {
    store.hasMoreCorrections = true;
    store.corrections = [correctionOf("a")];
    const page = renderSaved();
    await user().click(await screen.findByTestId("add-from-reviews"));
    expect(await screen.findByTestId("corrections-cut")).toHaveTextContent(
      "Only recent corrections are listed.",
    );
    page.unmount();

    store.corrections = [];
    renderSaved();
    expect(await examples()).toHaveTextContent(
      "No recent corrections to add. Older ones are not listed.",
    );
  });

  /** @scenario "An example whose correction was deleted leaves the page" */
  it("takes it out when the save is refused, and saves without it", async () => {
    store.corrections = [correctionOf("a"), correctionOf("b")];
    const { host } = renderSaved();
    await addCorrection("a");
    await addCorrection("b");
    await save();
    store.corrections = [correctionOf("b")];
    store.updateRefusal = new EvaluatorExampleCorrectionGoneError({
      evaluatorId: "evaluator_1",
      annotationIds: ["annotation_a"],
    });
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(store.correctionsReread).toBe(1);
    await waitFor(() =>
      expect(screen.getByTestId("examples-change")).toHaveTextContent("1 example added"),
    );

    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(host.successes).toHaveLength(1));
    expect(written("evaluators.update")[1]).toMatchObject({
      examples: { add: [correctionOf("b")], remove: [] },
    });
  });

  /** @scenario "Corrections that cannot be read offer a retry" */
  it("says they could not be read and reads them again", async () => {
    store.correctionsFail = true;
    renderSaved();
    await user().click(
      within(await examples()).getByRole("button", { name: "Couldn't read the reviews. Retry" }),
    );
    expect(store.retried).toEqual(["corrections"]);
  });
});
