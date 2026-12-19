/**
 * The trace's kept Instant Evals results in the summary: their own section after Evals, and a
 * result read from a span naming that span.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { InstantEvalTraceResultWire } from "@langwatch/instant-eval-contract";
import type { SpanTreeNode, TraceHeader } from "@langwatch/trace-contract";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("../../../../../../__tests__/window-location-router.ts")).windowLocationRouter,
}));

import {
  FixtureTraceHost,
  traceTestProviders,
  type TrpcAnswers,
} from "../../../../../../__tests__/trace-test-providers.tsx";
import {
  openTraceDrawerAt,
  setWindowAddress,
} from "../../../../../../__tests__/window-location-router.ts";
import { TraceSummaryAccordions } from "../trace-summary-accordions.tsx";

const TRACE_ID = "trace-1";
const SPAN_ID = "span-1";
const SPAN_NAME = "call-openai";

const header = (): TraceHeader => ({
  traceId: TRACE_ID,
  timestamp: 1_000,
  name: "trace",
  serviceName: "svc",
  origin: "application",
  conversationId: null,
  userId: null,
  durationMs: 1,
  models: [],
  totalCost: null,
  nonBilledCost: 0,
  totalTokens: 0,
  inputTokens: null,
  outputTokens: null,
  tokensEstimated: false,
  traceName: "trace",
  rootSpanType: null,
  scenarioRunId: null,
  containsPrompt: false,
  selectedPromptId: null,
  selectedPromptSpanId: null,
  lastUsedPromptId: null,
  lastUsedPromptVersionNumber: null,
  lastUsedPromptVersionId: null,
  lastUsedPromptSpanId: null,
  status: "ok",
  spanCount: 1,
  input: "what is the weather in Berlin?",
  output: "mild",
  attributes: {},
});

const SPANS: SpanTreeNode[] = [
  {
    spanId: SPAN_ID,
    parentSpanId: null,
    name: SPAN_NAME,
    type: "llm",
    startTimeMs: 1_000,
    endTimeMs: 1_001,
    durationMs: 1,
    status: "ok",
    model: null,
  },
];

function result(overrides: Partial<InstantEvalTraceResultWire>): InstantEvalTraceResultWire {
  return {
    spanId: "",
    judgedColumn: "llm_readable_trace",
    question: "Is the customer annoyed?",
    kind: "boolean",
    status: "judged",
    probability: 0.87,
    score: null,
    label: null,
    judgeModel: "langwatch/instant-evals",
    judgedAt: 1_762_000_000_000,
    source: "ask",
    sourceId: "query-1",
    ...overrides,
  };
}

const HOST = new FixtureTraceHost({
  project: { id: "proj-1", slug: "acme", name: "Acme" },
  organization: { id: "org-1" },
});

// One pending evaluation gives the Evals section content, so it renders as its own section.
const PENDING_EVALUATION = {
  evaluation_id: "evaluation-1",
  evaluator_id: "evaluator-1",
  name: "Toxicity",
  status: "scheduled",
  attempts: 0,
  timestamps: {},
};

// The drawer's own reads, answered. The canonical header and the input and output panels'
// annotation reads stay pending: this suite is about the Instant Evals section.
const ANSWERS: TrpcAnswers = {
  "featureFlag.isEnabled": { enabled: true },
  "traces.instantEvalResults": [
    result({}),
    result({
      spanId: SPAN_ID,
      judgedColumn: "llm_messages_span",
      question: "Did the model answer the question?",
      source: "run",
    }),
  ],
  "traces.getEvaluations": [PENDING_EVALUATION],
  "traces.traceEvents": [],
  "traces.resourceInfo": { rootSpanId: null, resourceAttributes: {}, scope: null, spans: [] },
  "traceEditOverlay.getByTraceId": null,
  "annotation.getByTraceIds": [],
};

function renderSummary({ onSelectSpan }: { onSelectSpan?: (spanId: string) => void } = {}) {
  const Providers = traceTestProviders({ host: HOST, answers: ANSWERS });
  return renderWithDesignSystem(
    <Providers>
      <TraceSummaryAccordions trace={header()} spans={SPANS} onSelectSpan={onSelectSpan} />
    </Providers>,
  );
}

function sectionOrder(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll("[data-section]"), (element) =>
    element.getAttribute("data-section"),
  );
}

/** The section, once the flag and the results read have both answered. */
function instantEvalsSection(container: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const section = container.querySelector<HTMLElement>('[data-section="instantEvals"]');
    if (!section) throw new Error("The summary rendered no Instant Evals section.");
    return section;
  });
}

describe("the Instant Evals section of the trace summary", () => {
  beforeEach(() => {
    openTraceDrawerAt({ traceId: TRACE_ID });
  });

  afterEach(() => {
    cleanup();
    setWindowAddress({ url: "/my-project/traces" });
  });

  describe("given release_instant_eval_results is on and the trace holds kept results", () => {
    describe("when the summary renders", () => {
      it("shows the Instant Evals section with each result", async () => {
        const { container } = renderSummary();

        const section = await instantEvalsSection(container);
        expect(within(section).getByText("Instant Evals")).toBeInTheDocument();
        expect(within(section).getByText("Is the customer annoyed?")).toBeInTheDocument();
        expect(within(section).getByText("Did the model answer the question?")).toBeInTheDocument();
      });

      /** @scenario "The Instant Evals section comes straight after Evals" */
      it("orders the section straight after Evals", async () => {
        const { container } = renderSummary();

        await instantEvalsSection(container);
        await waitFor(() => expect(sectionOrder(container)).toContain("evals"));
        const order = sectionOrder(container);
        expect(order).toContain("evals");
        expect(order.indexOf("instantEvals")).toBe(order.indexOf("evals") + 1);
      });

      /** @scenario "A result read from a span opens that span" */
      it("names the span a result was read from, and opens it when clicked", async () => {
        const onSelectSpan = vi.fn();
        const { container } = renderSummary({ onSelectSpan });
        const section = await instantEvalsSection(container);

        const spanLink = within(section).getByRole("button", { name: SPAN_NAME });
        expect(
          within(section).getByText("Run · span messages · langwatch/instant-evals"),
        ).toBeInTheDocument();

        fireEvent.click(spanLink);
        expect(onSelectSpan).toHaveBeenCalledWith(SPAN_ID);
      });
    });
  });
});
