/**
 * A coding agent's question and answer live in log records, joined onto the stored spans at read
 * time: the trace's own text is judged against the joined spans, under the same protections.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type CategoryVisibility, type Protections, teaserOf } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import {
  createInitState,
  createTestSpan,
} from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { MemoryTraceEditOverlayRepository } from "../../../../repositories/memory/memory.trace-edit-overlay.repository.ts";
import { MemoryTraceEvaluationRunsRepository } from "../../../../repositories/memory/memory.trace-evaluation-runs.repository.ts";
import type { TraceLogRecordReader } from "../../../claude-code/rules/claude-code-log-enrichment.rules.ts";
import {
  CLAUDE_CALL_ATTRIBUTES,
  claudeCallLogRows,
} from "../../../claude-code/services/__tests__/claude-code-log-rows.fixtures.ts";
import { TraceEditOverlayService } from "../../../edit-overlay/services/trace-edit-overlay.service.ts";
import type {
  TraceLegacyReadRepository,
  TraceLegacyRow,
} from "../../repositories/trace-legacy-read.repository.ts";
import { LegacyTraceMappingService } from "../legacy-trace-mapping.service.ts";
import { TraceLegacyReadService } from "../trace-legacy-read.service.ts";

vi.mock("langwatch", () => ({
  getLangWatchTracer: () => ({
    withActiveSpan: (_name: string, ...args: unknown[]) => {
      const span = { setAttribute: () => {}, setAttributes: () => {} };
      return (args.at(-1) as (active: typeof span) => Promise<unknown>)(span);
    },
  }),
}));

const projectId = "project-1";
const traceId = "trace-1";
const authorization = ownProof({ projectId });
const QUESTION = "How long do refunds take?";
const ANSWER = "Refunds take five days.";
const PLACEHOLDER = "[REDACTED] (visible to Admins)";

const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const outsider: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: {
    input: visible,
    output: visible,
    system: visible,
    tools: { canSee: false, restrictVisibleTo: "Admins" },
  },
};

/** The read over one stored Claude Code trace, its text only on the summary and in the logs. */
function readOver({
  question = QUESTION,
  attributes = {},
  hasLogs = true,
}: { question?: string; attributes?: Record<string, string>; hasLogs?: boolean } = {}) {
  const row: TraceLegacyRow = {
    summary: {
      ...createInitState(),
      traceId,
      occurredAt: 1_000,
      computedInput: question,
      computedOutput: ANSWER,
      attributes: { "langwatch.origin": "coding_agent" },
    },
    spans: [
      createTestSpan({
        name: "claude_code.llm_request",
        spanAttributes: { "langwatch.span.type": "llm", ...CLAUDE_CALL_ATTRIBUTES, ...attributes },
      }),
    ],
  };
  const rows = hasLogs ? claudeCallLogRows({ question, answer: ANSWER }) : [];
  const getLogsByTraceId = vi.fn<TraceLogRecordReader["getLogsByTraceId"]>(async () => rows);
  const getLogsByTraceIds = vi.fn(async () => new Map([[traceId, rows]]));
  const traceRead = createApiFixture<TraceLegacyReadRepository>(
    {
      findTracesWithSpans: async () => [row],
      findTracesWithSpansByThreadIds: async () => [row],
      listAllTracesForProject: async () => ({
        summaries: [row.summary],
        totalHits: 1,
        spans: new Map([[traceId, row]]),
        evaluations: [],
      }),
    },
    "trace read store",
  );
  const traceCanonicalisation = TraceCanonicalisationService.create();
  const service = TraceLegacyReadService.create({
    traceCanonicalisation,
    traceRead,
    mapping: LegacyTraceMappingService.create({ repository: traceRead, traceCanonicalisation }),
    editOverlay: TraceEditOverlayService.create(MemoryTraceEditOverlayRepository.create()),
    logRecordStorage: { getLogsByTraceId, getLogsByTraceIds },
    evaluationRuns: MemoryTraceEvaluationRunsRepository.create(),
  });
  const list = async (includeSpans: boolean) => {
    const { groups } = await service.getAllTracesForProject(
      { projectId, startDate: 0, endDate: 10_000, filters: {}, pageSize: 10 },
      outsider,
      { includeSpans, ownRead: authorization },
    );
    return groups.flat()[0];
  };

  return { service, list, getLogsByTraceId, getLogsByTraceIds };
}

const one = { authorization, projectId, traceId };

describe("given a stored Claude Code trace read by a viewer who cannot see tool calls", () => {
  /** @scenario "A coding agent's trace shows its text over REST where a joined span shows it" */
  it("shows its question and answer on a single read, from one read of the logs", async () => {
    const { service, getLogsByTraceId } = readOver();

    const trace = await service.findById({ ...one, protections: outsider });

    expect(trace).toMatchObject({
      input: { value: QUESTION },
      output: { value: ANSWER },
      spans: [{ input: { value: QUESTION }, output: { value: ANSWER } }],
    });
    expect(getLogsByTraceId).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A coding agent's trace shows its text over REST where a joined span shows it" */
  it("shows them on a read of several traces, a conversation and a list with spans", async () => {
    const { service, list, getLogsByTraceIds } = readOver();
    const many = { authorization, projectId, protections: outsider };

    const [byId] = await service.getTracesWithSpans({ ...many, traceIds: [traceId] });
    const [byThread] = await service.getTracesWithSpansByThreadIds({ ...many, threadIds: ["t"] });
    const listed = await list(true);

    for (const trace of [byId, byThread, listed]) {
      expect(trace).toMatchObject({ input: { value: QUESTION }, output: { value: ANSWER } });
    }
    expect(getLogsByTraceIds).toHaveBeenCalledTimes(3);
  });

  /** @scenario "A trace read without its spans hides its input and output" */
  it("hides them in a list without spans, which reads no logs", async () => {
    const { list, getLogsByTraceIds } = readOver();

    expect(await list(false)).toMatchObject({
      input: { value: PLACEHOLDER },
      output: { value: PLACEHOLDER },
    });
    expect(getLogsByTraceIds).not.toHaveBeenCalled();
  });

  /** @scenario "Joined text a span hides stays hidden on the trace" */
  it.each([
    ["the joined step is a tool call", { attributes: { tool_name: "lookup" } }],
    ["the logs hold no text", { hasLogs: false }],
  ])("hides both when %s", async (_why, stored) => {
    const { service } = readOver(stored);

    const trace = await service.findById({ ...one, protections: outsider });

    expect(trace).toMatchObject({ input: { value: PLACEHOLDER }, output: { value: PLACEHOLDER } });
    expect(JSON.stringify(trace)).not.toContain(ANSWER);
  });

  /** @scenario "Joined text a span hides stays hidden on the trace" */
  it("keeps the question hidden from a viewer the input is hidden from as well", async () => {
    const { service } = readOver();

    const trace = await service.findById({
      ...one,
      protections: { ...outsider, canSeeCapturedInput: false },
    });

    expect(trace?.output).toEqual({ value: ANSWER });
    expect(JSON.stringify(trace)).not.toContain(QUESTION);
  });

  /** @scenario "Joined text a span hides stays hidden on the trace" */
  it("shows only the plan's preview of a question older than its window", async () => {
    const question = `${QUESTION} ${"Please say. ".repeat(100)}`.trim();
    const { service } = readOver({ question });

    const trace = await service.findById({
      ...one,
      protections: { ...outsider, visibilityCutoffMs: 5_000 },
    });

    expect(trace?.input).toEqual({ value: teaserOf(question) });
  });
});
