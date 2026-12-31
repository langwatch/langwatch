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
  const WITHHELD = { code: "trace_attribute_values_withheld" };
  const CHECKED = { ids: [], checked: 1 };
  const pickUnder = ({
    condition,
    ...rules
  }: {
    condition: CheckPrecondition;
    hiddenAttributes: string[];
    isContentPolicyUnreadable?: boolean;
  }) =>
    EvaluationDraftPreconditionService.create({
      traces: createApiFixture<TraceApi>({ findSummary: async () => null }),
    }).pick({
      projectId: "project-1",
      preconditions: [condition],
      protections: { canSeeCapturedInput: true, canSeeCapturedOutput: true, ...rules },
      traceIds: ["trace-1"],
    });
  const onUser: CheckPrecondition = { field: "metadata.user_id", rule: "is", value: "user-1" };
  const onKey = (key: string, rule: CheckPrecondition["rule"], value: string) =>
    ({ field: "metadata.value", key, rule, value }) satisfies CheckPrecondition;

  const named = [
    { name: "the user", condition: onUser, rule: "langwatch.user_id" },
    {
      name: "a metadata value",
      condition: onKey("salary_band", "is", "b2"),
      rule: "metadata.salary_band",
    },
    ...["metadata.salary_band", "langwatch·metadata·salary_band"].map((key) => ({
      name: `a metadata value written as ${key}`,
      condition: onKey(key, "is", "b2"),
      rule: "salary_band",
    })),
  ];

  /** @scenario "A condition on a restricted attribute is refused" */
  it.each(named)("refuses $name before a trace is read", async ({ condition, rule }) => {
    await expect(pickUnder({ condition, hiddenAttributes: [rule] })).rejects.toMatchObject(
      WITHHELD,
    );
    await expect(pickUnder({ condition, hiddenAttributes: ["acme.*"] })).resolves.toEqual(CHECKED);
  });

  const nested = [
    { condition: onKey("profile", "contains", '"age":42'), rule: "metadata.profile.age" },
    { condition: onKey("profile", "not_contains", "42"), rule: "metadata.profile.*" },
    { condition: onKey("profile", "is", '{"age":42}'), rule: "metadata.profile.age" },
    { condition: onKey("profile", "matches_regex", "4[0-9]"), rule: "*.age" },
    { condition: onKey("profile", "is", ' {"age":42}'), rule: "*.age" },
  ];

  /** @scenario "A condition on an attribute that holds a restricted key is refused" */
  it.each(nested)(
    "refuses $condition.rule on the whole attribute under $rule",
    async ({ condition, rule }) => {
      await expect(pickUnder({ condition, hiddenAttributes: [rule] })).rejects.toMatchObject(
        WITHHELD,
      );
    },
  );

  /** @scenario "A condition on an attribute that holds a restricted key is refused" */
  it("checks a condition the rule cannot reach into", async () => {
    const plan = onKey("plan", "contains", "pro");

    await expect(
      pickUnder({ condition: plan, hiddenAttributes: ["metadata.profile.age"] }),
    ).resolves.toEqual(CHECKED);
    await expect(
      pickUnder({ condition: onKey("plan", "is", "pro"), hiddenAttributes: ["*.age"] }),
    ).resolves.toEqual(CHECKED);
  });

  /** @scenario "Conditions no run can read list nothing, and no trace is read for them" */
  it("lists nothing for a stored list no run can read, whatever is restricted", async () => {
    const condition = JSON.parse("null") as CheckPrecondition;

    await expect(
      pickUnder({ condition, hiddenAttributes: ["langwatch.user_id"] }),
    ).resolves.toEqual(CHECKED);
  });

  /** @scenario "A condition is refused for now while the privacy rules cannot be read" */
  it("says the rules cannot be read instead of naming a rule", async () => {
    const unreadable = { hiddenAttributes: ["*"], isContentPolicyUnreadable: true };

    await expect(pickUnder({ condition: onUser, ...unreadable })).rejects.toMatchObject({
      code: "data_privacy_rules_unavailable",
      httpStatus: 503,
      retryable: true,
    });
  });
});
