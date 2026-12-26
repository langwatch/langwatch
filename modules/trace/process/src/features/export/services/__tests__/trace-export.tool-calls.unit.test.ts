/**
 * An export goes through the same protections as the trace read behind it, in every format.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type {
  CategoryVisibility,
  ExportRequest,
  NormalizedSpan,
  Protections,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import {
  createInitState,
  createTestSpan,
} from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { MemoryTraceEditOverlayRepository } from "../../../../repositories/memory/memory.trace-edit-overlay.repository.ts";
import { MemoryTraceEvaluationRunsRepository } from "../../../../repositories/memory/memory.trace-evaluation-runs.repository.ts";
import {
  MARKED_SETTINGS,
  ORDINARY_SETTINGS,
} from "../../../../rules/__tests__/trace-tool-step.fixtures.ts";
import { TraceEditOverlayService } from "../../../edit-overlay/services/trace-edit-overlay.service.ts";
import type { TraceLegacyReadRepository } from "../../../legacy/repositories/trace-legacy-read.repository.ts";
import { LegacyTraceMappingService } from "../../../legacy/services/legacy-trace-mapping.service.ts";
import { TraceLegacyReadService } from "../../../legacy/services/trace-legacy-read.service.ts";
import { TraceExportService } from "../trace-export.service.ts";

const PROJECT_ID = "project-1";
const TRACE_ID = "trace-1";
const QUESTION = "What is my balance?";
const SECRET = "912.40 on account 4471";
const STEP_QUESTION = "How long do refunds take?";
const STEP_ANSWER = "Refunds take five days.";
const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const authorization = ownProof({ projectId: PROJECT_ID });
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };

const viewerWith = (canSee: boolean): Protections => ({
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: {
    input: visible,
    output: visible,
    system: visible,
    tools: { canSee, restrictVisibleTo: "Admins" },
  },
});

/** A model call, the tool it ran, and steps not typed as a tool that repeat the result. */
const spans: NormalizedSpan[] = [
  createTestSpan({
    spanId: "llm-span",
    spanAttributes: {
      "langwatch.span.type": "llm",
      "langwatch.input": [
        { role: "user", content: QUESTION },
        { role: "tool", tool_call_id: "call_1", content: SECRET },
      ],
    },
  }),
  createTestSpan({
    spanId: "tool-span",
    parentSpanId: "llm-span",
    spanAttributes: {
      "langwatch.span.type": "tool",
      "langwatch.input": { account: SECRET },
      "langwatch.output": SECRET,
    },
  }),
  createTestSpan({
    spanId: "agent-span",
    parentSpanId: "llm-span",
    spanAttributes: {
      "langwatch.span.type": "agent",
      "langwatch.output": { tool_result: { role: "user", content: SECRET } },
      "app.last_result": SECRET,
    },
  }),
  createTestSpan({
    spanId: "named-span",
    parentSpanId: "llm-span",
    spanAttributes: {
      "langwatch.span.type": "span",
      "gen_ai.tool.name": "lookup",
      "langwatch.output": SECRET,
    },
  }),
  createTestSpan({
    spanId: "vendor-span",
    parentSpanId: "llm-span",
    spanAttributes: {
      "langwatch.span.type": "span",
      "acme.tool.name": "neverSeen",
      "langwatch.output": SECRET,
    },
  }),
];

const summary = {
  ...createInitState(),
  traceId: TRACE_ID,
  occurredAt: 1_000,
  computedInput: QUESTION,
  computedOutput: SECRET,
  containsErrorStatus: true,
  errorMessage: `could not format ${SECRET}`,
};

function exportService(stored: NormalizedSpan[]): TraceExportService {
  const traceCanonicalisation = TraceCanonicalisationService.create();
  const repository = createApiFixture<TraceLegacyReadRepository>(
    {
      listAllTracesForProject: async () => ({
        summaries: [summary],
        totalHits: 1,
        spans: new Map([[TRACE_ID, { summary, spans: stored }]]),
        evaluations: [],
      }),
    },
    "trace read store",
  );

  return TraceExportService.create({
    traceService: TraceLegacyReadService.create({
      traceCanonicalisation,
      traceRead: repository,
      mapping: LegacyTraceMappingService.create({ repository, traceCanonicalisation }),
      editOverlay: TraceEditOverlayService.create(MemoryTraceEditOverlayRepository.create()),
      evaluationRuns: MemoryTraceEvaluationRunsRepository.create(),
    }),
    compileFilter: () => undefined,
    authorizeOwnRead: async () => authorization,
  });
}

async function exported({
  canSee,
  stored = spans,
  ...kind
}: Pick<ExportRequest, "mode" | "format"> & {
  canSee: boolean;
  stored?: NormalizedSpan[];
}): Promise<string> {
  const request: ExportRequest = {
    projectId: PROJECT_ID,
    filters: {},
    startDate: 0,
    endDate: 10_000,
    ...kind,
  };
  let payload = "";
  for await (const { chunk } of exportService(stored).exportTraces({
    request,
    protections: viewerWith(canSee),
    authorization,
  })) {
    payload += chunk;
  }

  return payload;
}

describe("given a trace whose model call, tool call and agent step hold a tool's result", () => {
  describe.each<Pick<ExportRequest, "mode" | "format">>([
    { mode: "full", format: "csv" },
    { mode: "full", format: "json" },
    { mode: "summary", format: "csv" },
    { mode: "summary", format: "json" },
  ])("when it is exported as $mode $format", (kind) => {
    /** @scenario "An export hides tool calls from a viewer who cannot see them" */
    it("holds the question and no tool data for a viewer who cannot see tool calls", async () => {
      const payload = await exported({ ...kind, canSee: false });

      expect(payload).toContain(QUESTION);
      expect(payload).toContain(PLACEHOLDER);
      expect(payload).not.toContain(SECRET);
    });

    /** @scenario "An export hides tool calls from a viewer who cannot see them" */
    it("holds the tool's result for a viewer who can see tool calls", async () => {
      const payload = await exported({ ...kind, canSee: true });

      expect(payload).toContain(SECRET);
      expect(payload).not.toContain(PLACEHOLDER);
    });
  });
});

/** A model step whose own text is not the trace's, so finding it proves the step was shown. */
const stepWith = (attributes: Record<string, unknown>): NormalizedSpan[] => [
  createTestSpan({
    spanAttributes: {
      "langwatch.span.type": "llm",
      "langwatch.input": STEP_QUESTION,
      "langwatch.output": STEP_ANSWER,
      ...attributes,
    },
  }),
];

describe("given a model step whose settings have tool words in them", () => {
  describe.each<Pick<ExportRequest, "mode" | "format">>([
    { mode: "full", format: "csv" },
    { mode: "full", format: "json" },
  ])("when it is exported as $mode $format without sight of tool calls", (kind) => {
    /** @scenario "A step that only mentions a tool still shows its text" */
    it.each(ORDINARY_SETTINGS)("holds its question and answer with %s", async (_what, settings) => {
      const payload = await exported({ ...kind, canSee: false, stored: stepWith(settings) });

      expect(payload).toContain(STEP_QUESTION);
      expect(payload).toContain(STEP_ANSWER);
    });

    /** @scenario "A step that names its tool is a tool call whatever its type" */
    it.each(MARKED_SETTINGS)("holds neither with %s", async (_what, settings) => {
      const payload = await exported({ ...kind, canSee: false, stored: stepWith(settings) });

      expect(payload).toContain(PLACEHOLDER);
      expect(payload).not.toContain(STEP_QUESTION);
      expect(payload).not.toContain(STEP_ANSWER);
    });
  });
});
