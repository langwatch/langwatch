/**
 * A trace search that asks for no spans still knows a result's root span type from its summary.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { CategoryVisibility, Protections, TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import type { TraceLegacyReadRepository } from "../../repositories/trace-legacy-read.repository.ts";
import { LegacyTraceMappingService } from "../legacy-trace-mapping.service.ts";

const PROJECT_ID = "project-1";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };
const PLACEHOLDER = "[REDACTED] (visible to Admins)";

function summary(rootSpanType: string | null): TraceSummaryData {
  return {
    traceId: "trace-1",
    spanCount: 1,
    totalDurationMs: 1000,
    computedIOSchemaVersion: "v1",
    computedInput: '{"account":"4471"}',
    computedOutput: "balance 9120",
    timeToFirstTokenMs: null,
    timeToLastTokenMs: null,
    tokensPerSecond: null,
    containsErrorStatus: false,
    containsOKStatus: true,
    errorMessage: null,
    models: [],
    totalCost: null,
    nonBilledCost: null,
    tokensEstimated: false,
    totalPromptTokenCount: null,
    totalCompletionTokenCount: null,
    outputFromRootSpan: true,
    outputSpanEndTimeMs: 2000,
    blockedByGuardrail: false,
    rootSpanType,
    containsAi: false,
    containsPrompt: false,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    topicId: null,
    subTopicId: null,
    annotationIds: [],
    attributes: {},
    traceName: "lookup",
    occurredAt: 1000,
    createdAt: 1000,
    updatedAt: 2000,
    LastEventOccurredAt: 2000,
  };
}

async function searchWithoutSpans({
  rootSpanType,
  tools,
}: {
  rootSpanType: string | null;
  tools: CategoryVisibility;
}) {
  const service = LegacyTraceMappingService.create({
    repository: createApiFixture<TraceLegacyReadRepository>(
      {
        listAllTracesForProject: async () => ({
          summaries: [summary(rootSpanType)],
          totalHits: 1,
          spans: new Map(),
          evaluations: [],
        }),
      },
      "legacy trace read",
    ),
    traceCanonicalisation: TraceCanonicalisationService.create(),
  });
  const protections: Protections = {
    canSeeCosts: true,
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
  const result = await service.listAllTracesForProject(
    { projectId: PROJECT_ID, startDate: 0, endDate: 10_000, filters: {}, pageSize: 10 },
    protections,
    { includeSpans: false, ownRead: ownProof({ projectId: PROJECT_ID }) },
  );

  return result.groups.flat()[0];
}

describe("given dave cannot see tool calls", () => {
  describe("when dave searches without spans and the result's root span is a tool call", () => {
    /** @scenario "A trace search without spans hides a tool-rooted trace's input and output" */
    it("hides the result's input and output", async () => {
      const trace = await searchWithoutSpans({ rootSpanType: "tool", tools: hidden });

      expect(trace?.input).toEqual({ value: PLACEHOLDER });
      expect(trace?.output).toEqual({ value: PLACEHOLDER });
    });
  });

  describe("when the result's root span is a model call", () => {
    /** @scenario "A trace search without spans hides a tool-rooted trace's input and output" */
    it("leaves the result's input and output visible", async () => {
      const trace = await searchWithoutSpans({ rootSpanType: "llm", tools: hidden });

      expect(JSON.stringify(trace?.output)).toContain("balance 9120");
    });
  });
});
