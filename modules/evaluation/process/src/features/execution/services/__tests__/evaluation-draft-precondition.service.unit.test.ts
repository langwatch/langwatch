/** @see modules/evaluation/specs/online-evaluation-backfill.feature */
import { QueryTimeoutError } from "@langwatch/analytics-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { EvaluationDraftPreconditionService } from "../evaluation-draft-precondition.service.ts";

describe("counting the matches that meet kept conditions", () => {
  /** @scenario "A count gives up on conditions that take too long to check" */
  it("is refused as too slow when a read never answers", async () => {
    const service = EvaluationDraftPreconditionService.create({
      traces: createApiFixture<TraceApi>({ findSummary: () => new Promise(() => undefined) }),
      deadlineMs: 10,
    });

    const counted = service.pickInTime({
      projectId: "project-1",
      preconditions: [{ field: "input", rule: "contains", value: "order" }],
      protections: { canSeeCapturedInput: true, canSeeCapturedOutput: true },
      traceIds: ["trace-1"],
    });

    await expect(counted).rejects.toBeInstanceOf(QueryTimeoutError);
  });
});
