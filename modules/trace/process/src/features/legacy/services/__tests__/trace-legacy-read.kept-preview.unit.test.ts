/**
 * A read tells its caller when a value stored apart could not be read and its preview is answered.
 * @see modules/trace/specs/trace-recent-read.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { startedTraceSummary } from "../../../../__tests__/support/trace-summary.fixture.ts";
import { createTestSpan } from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { MemoryTraceEditOverlayRepository } from "../../../../repositories/memory/memory.trace-edit-overlay.repository.ts";
import { MemoryTraceEvaluationRunsRepository } from "../../../../repositories/memory/memory.trace-evaluation-runs.repository.ts";
import { TraceEditOverlayService } from "../../../edit-overlay/services/trace-edit-overlay.service.ts";
import type {
  TraceLegacyReadRepository,
  TraceLegacyRow,
} from "../../repositories/trace-legacy-read.repository.ts";
import { LegacyTraceMappingService } from "../legacy-trace-mapping.service.ts";
import { TraceLegacyReadService } from "../trace-legacy-read.service.ts";

const projectId = "project-1";
const traceId = "trace-1";

/** A full read of one trace, whose large value was read whole or kept at its preview. */
async function readWhere({ keptPreview }: { keptPreview: boolean }) {
  const row: TraceLegacyRow = {
    summary: startedTraceSummary({ traceId }),
    spans: [createTestSpan({ name: "answer" })],
  };
  const traceRead = createApiFixture<TraceLegacyReadRepository>(
    { findTracesWithSpans: async () => [row] },
    "trace read store",
  );
  const traceCanonicalisation = TraceCanonicalisationService.create();
  const service = TraceLegacyReadService.create({
    traceCanonicalisation,
    traceRead,
    mapping: LegacyTraceMappingService.create({
      repository: traceRead,
      traceCanonicalisation,
      resolveTraceSpansBatch: async (_projectId, spansPerTrace) =>
        spansPerTrace.map((resolvedSpans) => ({
          resolvedSpans,
          recomputedInput: null,
          recomputedOutput: null,
          anyResolved: false,
          keptPreview,
        })),
    }),
    editOverlay: TraceEditOverlayService.create(MemoryTraceEditOverlayRepository.create()),
    logRecordStorage: {
      getLogsByTraceId: async () => [],
      getLogsByTraceIds: async () => new Map(),
    },
    evaluationRuns: MemoryTraceEvaluationRunsRepository.create(),
  });
  const onPreviewKept = vi.fn();
  await service.getTracesWithSpans({
    authorization: ownProof({ projectId }),
    projectId,
    traceIds: [traceId],
    protections: { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true },
    opts: { full: true, onPreviewKept },
  });
  return onPreviewKept;
}

describe("given a trace with a large value stored apart", () => {
  /** @scenario "A read that answered a preview is neither shared nor kept" */
  it("tells the caller when the value stayed a preview", async () => {
    expect(await readWhere({ keptPreview: true })).toHaveBeenCalledTimes(1);
  });

  it("says nothing when the value was read whole", async () => {
    expect(await readWhere({ keptPreview: false })).not.toHaveBeenCalled();
  });
});
