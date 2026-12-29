/**
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import { QueryTimeoutError } from "@langwatch/analytics-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { CheckPrecondition, TraceApi } from "@langwatch/trace-contract";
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

describe("picking the matches of a condition on a restricted attribute", () => {
  /** @scenario "A condition on a restricted attribute is refused" */
  it.each<[string, CheckPrecondition, string]>([
    ["the user", { field: "metadata.user_id", rule: "is", value: "user-1" }, "langwatch.user_id"],
    [
      "a metadata value",
      { field: "metadata.value", key: "salary_band", rule: "is", value: "b2" },
      "metadata.salary_band",
    ],
  ])("refuses %s before a trace is read", async (_, condition, rule) => {
    const service = EvaluationDraftPreconditionService.create({
      traces: createApiFixture<TraceApi>({ findSummary: async () => null }),
    });
    const pickUnder = (hiddenAttributes: string[]) =>
      service.pick({
        projectId: "project-1",
        preconditions: [condition],
        protections: {
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
          hiddenAttributes,
        },
        traceIds: ["trace-1"],
      });

    await expect(pickUnder([rule])).rejects.toMatchObject({
      code: "trace_attribute_values_withheld",
    });
    await expect(pickUnder(["acme.*"])).resolves.toEqual({ ids: [], checked: 1 });
  });
});
