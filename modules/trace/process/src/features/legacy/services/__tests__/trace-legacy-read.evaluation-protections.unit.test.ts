/**
 * @vitest-environment node
 * The legacy evaluation reads every REST, search, export and share door goes through.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { TraceEvaluationData } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type {
  CategoryVisibility,
  Evaluation,
  Protections,
  TraceCanonicalisationService,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

vi.mock("langwatch", () => ({
  getLangWatchTracer: () => ({
    withActiveSpan: (_name: string, ...args: unknown[]) => {
      const fn = args.length === 1 ? args[0] : args[1];
      const fakeSpan = { setAttribute: () => {}, setAttributes: () => {} };
      return (fn as (s: typeof fakeSpan) => Promise<unknown>)(fakeSpan);
    },
  }),
}));

import { TraceCanonicalisationService as Canonicalisation } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { createFoldState } from "../../../../eventing/__tests__/trace-subscriber.fixtures.ts";
import { MemoryTraceEditOverlayRepository } from "../../../../repositories/memory/memory.trace-edit-overlay.repository.ts";
import type { ClickHouseEvaluationRunRow } from "../../../../rules/trace-evaluation-mapping.rules.ts";
import { TraceEditOverlayService } from "../../../edit-overlay/services/trace-edit-overlay.service.ts";
import type { TraceLegacyReadRepository } from "../../repositories/trace-legacy-read.repository.ts";
import { LegacyTraceMappingService } from "../legacy-trace-mapping.service.ts";
import { TraceLegacyReadService } from "../trace-legacy-read.service.ts";

const PROJECT_ID = "project-1";
const TRACE_ID = "trace-1";
const SECRET = "tool result 4471";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

const protectionsWith = (tools: CategoryVisibility): Protections => ({
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { input: visible, output: visible, system: visible, tools },
});

const run: TraceEvaluationData = {
  evaluationId: "eval-1",
  evaluatorId: "monitor-1",
  evaluatorType: "langevals/basic",
  evaluatorName: "Faithfulness",
  traceId: TRACE_ID,
  isGuardrail: false,
  status: "error",
  score: 0.2,
  passed: false,
  label: "ungrounded",
  details: `the answer quotes '${SECRET}'`,
  error: `could not parse '${SECRET}'`,
  inputs: { contexts: [SECRET] },
  attempts: 2,
  lastAttemptError: `timed out on '${SECRET}'`,
  lastAttemptAt: 2_000,
  nextAttemptAt: 3_000,
  timestamps: { scheduledAt: 1_000, startedAt: 1_000, completedAt: 1_500 },
};

const row: ClickHouseEvaluationRunRow = {
  ProjectionId: "projection-1",
  TenantId: PROJECT_ID,
  EvaluationId: "eval-1",
  Version: "1",
  EvaluatorId: "monitor-1",
  EvaluatorType: "langevals/basic",
  EvaluatorName: "Faithfulness",
  TraceId: TRACE_ID,
  IsGuardrail: 0,
  Status: "error",
  Score: 0.2,
  Passed: 0,
  Label: "ungrounded",
  Details: `the answer quotes '${SECRET}'`,
  Error: `could not parse '${SECRET}'`,
  Inputs: JSON.stringify({ contexts: [SECRET] }),
  ScheduledAt: "2026-01-01 00:00:00.000",
  StartedAt: null,
  CompletedAt: null,
  LastProcessedEventId: "event-1",
  UpdatedAt: "2026-01-01 00:00:00.000",
};

function readService(): TraceLegacyReadService {
  return TraceLegacyReadService.create({
    traceCanonicalisation: {} as TraceCanonicalisationService,
    traceRead: createApiFixture<TraceLegacyReadRepository>({}, "trace read store"),
    mapping: createApiFixture<LegacyTraceMappingService>({}, "legacy trace mapping"),
    editOverlay: TraceEditOverlayService.create(MemoryTraceEditOverlayRepository.create()),
    evaluationRuns: { findTraceEvaluations: async () => ({ [TRACE_ID]: [run] }) },
  });
}

async function evaluationsMultipleFor(tools: CategoryVisibility): Promise<Evaluation[]> {
  const byTrace = await readService().getEvaluationsMultiple(
    PROJECT_ID,
    [TRACE_ID],
    protectionsWith(tools),
  );
  return byTrace[TRACE_ID] ?? [];
}

async function searchedTraceChecksFor(tools: CategoryVisibility): Promise<Evaluation[]> {
  const mapping = LegacyTraceMappingService.create({
    repository: createApiFixture<TraceLegacyReadRepository>(
      {
        listAllTracesForProject: async () => ({
          summaries: [createFoldState({ traceId: TRACE_ID })],
          totalHits: 1,
          spans: new Map(),
          evaluations: [row],
        }),
      },
      "legacy trace read",
    ),
    traceCanonicalisation: Canonicalisation.create(),
  });
  const result = await mapping.listAllTracesForProject(
    { projectId: PROJECT_ID, startDate: 0, endDate: 10_000, filters: {}, pageSize: 10 },
    protectionsWith(tools),
    { includeSpans: false, ownRead: ownProof({ projectId: PROJECT_ID }) },
  );
  return result.traceChecks[TRACE_ID] ?? [];
}

describe("given dave may read input and output but cannot see tool calls", () => {
  describe("when dave reads a trace's evaluations by id (REST, tRPC, share page)", () => {
    /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
    it("withholds each evaluation's inputs, details and both error texts", async () => {
      const [evaluation] = await evaluationsMultipleFor(hidden);

      expect(JSON.stringify(evaluation)).not.toContain(SECRET);
      expect(evaluation).toMatchObject({
        inputs: null,
        details: null,
        last_attempt_error: null,
        error: { has_error: true, message: "", stacktrace: [] },
      });
    });

    /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
    it("still shows the score, verdict and label", async () => {
      const [evaluation] = await evaluationsMultipleFor(hidden);

      expect(evaluation).toMatchObject({ score: 0.2, passed: false, label: "ungrounded" });
    });
  });

  describe("when dave searches or exports traces with their evaluations", () => {
    /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
    it("withholds each evaluation's inputs, details and error text", async () => {
      const [evaluation] = await searchedTraceChecksFor(hidden);

      expect(JSON.stringify(evaluation)).not.toContain(SECRET);
      expect(evaluation).toMatchObject({ score: 0.2, passed: false, label: "ungrounded" });
    });
  });
});

describe("given a viewer who may read input, output and tool calls", () => {
  describe("when the viewer reads a trace's evaluations by trace id", () => {
    /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
    it("reads every evaluation's inputs, details, error text and last attempt error", async () => {
      const [evaluation] = await evaluationsMultipleFor(visible);

      expect(evaluation).toMatchObject({
        inputs: { contexts: [SECRET] },
        details: `the answer quotes '${SECRET}'`,
        last_attempt_error: `timed out on '${SECRET}'`,
        error: { message: `could not parse '${SECRET}'` },
      });
    });
  });

  describe("when the viewer searches or exports traces with their evaluations", () => {
    /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
    it("reads every evaluation's inputs, details and error text", async () => {
      const [evaluation] = await searchedTraceChecksFor(visible);

      expect(evaluation).toMatchObject({
        inputs: { contexts: [SECRET] },
        details: `the answer quotes '${SECRET}'`,
        error: { message: `could not parse '${SECRET}'` },
      });
    });
  });
});
