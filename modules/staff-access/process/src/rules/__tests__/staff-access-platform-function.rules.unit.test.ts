/** @see modules/staff-access/specs/staff-access-functions-platform.feature */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  countsByPlainWord,
  evaluatorKindsOf,
  foldFallbacks,
  imageTagOf,
  plainWordOf,
  upgradeErrorCodeOf,
  utcMonthsUntil,
} from "../staff-access-platform-function.rules.ts";

describe("the platform ops function rules", () => {
  /** @scenario "A service role or image tag that is not a plain word reads as other" */
  it("reads a role or image tag with spaces or slashes as other", () => {
    expect(plainWordOf("api")).toBe("api");
    expect(plainWordOf("api server")).toBe("other");
    expect(plainWordOf("api/ACME")).toBe("other");
    expect(imageTagOf("ghcr.io/langwatch/langwatch:3.24.0@sha256:feed")).toBe("3.24.0");
    expect(imageTagOf("langwatch")).toBe("latest");
    expect(imageTagOf("ghcr.io/langwatch/langwatch@sha256:feed")).toBe("other");
    expect(imageTagOf("langwatch:ACME build")).toBe("other");
    expect(imageTagOf("")).toBe("other");
  });

  it("sums the counts of stored states that both read as other", () => {
    expect(countsByPlainWord({ done: 4, "ACME state": 2, "Another/State": 3, failed: 1 })).toEqual({
      done: 4,
      other: 5,
      failed: 1,
    });
  });

  /** @scenario "An upgrade error with no code reads as other" */
  it("keeps a leading code, names a target failure and reads free text as other", () => {
    expect(upgradeErrorCodeOf("ACME's spans could not be read")).toBe("other");
    expect(upgradeErrorCodeOf("jane_doe: not found")).toBe("other");
    expect(upgradeErrorCodeOf("query_timeout: SELECT took 30s")).toBe("query_timeout");
    expect(upgradeErrorCodeOf("failed on 2 of 3 targets")).toBe("targets_failed");
    expect(upgradeErrorCodeOf("release 3.24.0 declares no such step")).toBe("step_not_declared");
  });

  it("answers 12 UTC months oldest first, the last ending at the asked time", () => {
    const at = Temporal.Instant.from("2026-11-02T10:00:00Z");

    const months = utcMonthsUntil({ at, count: 12 });

    expect(months.map((month) => month.key)).toEqual([
      "2025-12",
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
    ]);
    expect(months[0]?.since).toBe(Date.parse("2025-12-01T00:00:00Z"));
    expect(months[10]?.until).toBe(Date.parse("2026-11-01T00:00:00Z"));
    expect(months[11]?.until).toBe(at.epochMilliseconds);
  });

  describe("when a project's runs of one type are folded into kinds", () => {
    /** @scenario "A run no monitor of the project explains reads as an api run" */
    it("reads a deleted monitor as api, an experiment monitor as experiment, a guardrail run as guardrail", () => {
      const kinds = evaluatorKindsOf({
        evaluators: [
          { evaluatorId: "monitor_deleted", guardrail: false },
          { evaluatorId: "monitor_experiment", guardrail: false },
          { evaluatorId: "guardrail_api", guardrail: true },
        ],
        monitors: [
          { id: "monitor_experiment", experimentId: "experiment_1", executionMode: "ON_MESSAGE" },
        ],
      });

      expect(kinds).toEqual(["api", "experiment", "guardrail"]);
    });

    it("reads a monitor by its own mode, whatever the run said", () => {
      expect(
        evaluatorKindsOf({
          evaluators: [
            { evaluatorId: "monitor_live", guardrail: false },
            { evaluatorId: "monitor_guard", guardrail: false },
          ],
          monitors: [
            { id: "monitor_live", experimentId: null, executionMode: "ON_MESSAGE" },
            { id: "monitor_guard", experimentId: null, executionMode: "AS_GUARDRAIL" },
          ],
        }),
      ).toEqual(["guardrail", "monitor"]);
    });
  });

  describe("when tallied outcomes are folded into fallbacks", () => {
    it("counts answered outcomes as model batches and the rest as fallbacks by plain reason", () => {
      const fold = foldFallbacks({
        tallies: [
          { day: 2, organizationId: "org_globex", outcome: "ok", batches: 5 },
          { day: 1, organizationId: "org_acme", outcome: "ok", batches: 9 },
          { day: 1, organizationId: "org_acme", outcome: "held", batches: 1 },
          { day: 1, organizationId: "org_acme", outcome: "timeout", batches: 2 },
          { day: 2, organizationId: "org_acme", outcome: "ACME broke", batches: 1 },
        ],
        answered: ["ok", "held"],
      });

      expect(fold).toEqual({
        fallbacks: 3,
        modelBatches: 15,
        organizationsAffected: 1,
        days: [
          {
            day: 1,
            modelBatches: 10,
            fallbacks: 2,
            fallbacksByReason: { timeout: 2 },
            organizations: 1,
          },
          {
            day: 2,
            modelBatches: 5,
            fallbacks: 1,
            fallbacksByReason: { other: 1 },
            organizations: 1,
          },
        ],
        organizations: [
          {
            organizationId: "org_acme",
            fallbacks: 3,
            fallbacksByReason: { timeout: 2, other: 1 },
            modelBatches: 10,
          },
        ],
      });
    });
  });
});
