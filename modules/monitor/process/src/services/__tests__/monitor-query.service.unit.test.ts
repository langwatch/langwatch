/**
 * @vitest-environment node
 * What a write stores of the online evaluation query fields.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MonitorQueryService } from "../monitor-query.service.ts";

const queries = MonitorQueryService.create({
  analytics: createApiFixture<AnalyticsApi>(),
  featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
  projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
  evaluators: createApiFixture<EvaluatorApi>({ findById: async () => undefined }),
});

describe("one online evaluation as a reader sees it", () => {
  const WRITTEN = "Answer true if {{output}} is in another language than {{input}}.";
  const shownFor = async (prompt: string) => {
    const asked: unknown[] = [];
    const service = MonitorQueryService.create({
      analytics: createApiFixture<AnalyticsApi>(),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      evaluators: createApiFixture<EvaluatorApi>({
        findRetiredTypes: async (input) => {
          asked.push(input);
          return input.question === WRITTEN ? ["lingua/language_detection"] : [];
        },
      }),
    });
    const evaluatorType = "langevals/llm_boolean";
    const evaluator = {
      id: "evaluator-1",
      version: 2,
      config: { evaluatorType, settings: { prompt } },
    };
    const monitor = { id: "monitor-1", projectId: "project-1", preconditions: [], evaluator };
    const shown = await service.forReader({ projectId: "project-1", monitor: monitor as never });
    return { shown, asked };
  };

  /** @scenario "Test it and a backtest send a moved check what its online run sends" */
  it("says its judge asks the question the upgrade wrote, and only then", async () => {
    const written = await shownFor(WRITTEN);
    const edited = await shownFor(`${WRITTEN} Be strict.`);
    const own = await shownFor("Is the reply kind?");

    expect(written.shown).toMatchObject({ id: "monitor-1", asksMovedQuestion: true });
    expect(edited.shown).not.toHaveProperty("asksMovedQuestion");
    expect(own.shown).not.toHaveProperty("asksMovedQuestion");
    const lineage = { projectId: "project-1", evaluatorId: "evaluator-1", version: 2 };
    expect(written.asked).toEqual([{ ...lineage, question: WRITTEN }]);
    expect(own.asked).toEqual([]);
  });
});

describe("the query columns a write stores", () => {
  describe("when the write leaves the stored end rule out", () => {
    /** @scenario "A write stores only the query settings it sends" */
    it("names only the fields the write sent, so the stored end rule is not rewritten", async () => {
      const endRule = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: null };
      const columns = await queries.columnsFor({
        projectId: "project-1",
        write: { dailyCapUsd: 2 },
        existing: { level: "thread", query: null, endRule, schedule: null, dailyCapUsd: 1 },
      });

      expect(columns).toEqual({ dailyCapUsd: 2, matchPlan: null, cappedUntil: null });
      expect(columns).not.toHaveProperty("endRule");
    });
  });

  describe("when the write names an evaluator label", () => {
    /** @scenario "Choosing another evaluator version clears the capped mark" */
    it.each([
      ["clears the mark for another label", null, "production", { cappedUntil: null }],
      ["clears the mark when the label is removed", "production", null, { cappedUntil: null }],
      ["keeps the mark for the same label", "production", "production", {}],
      ["keeps the mark when there was and is no label", null, null, {}],
    ])("%s", async (_title, savedLabel, evaluatorLabel, expected) => {
      const columns = await queries.columnsFor({
        projectId: "project-1",
        write: { evaluatorLabel },
        existing: {
          level: "trace",
          query: null,
          endRule: null,
          schedule: null,
          dailyCapUsd: 1,
          evaluatorLabel: savedLabel,
        },
      });

      expect(columns).toEqual(expected);
    });
  });

  describe("when a conversation monitor with a query has an end rule this release cannot read", () => {
    const existing = {
      level: "thread",
      query: "SELECT TraceId FROM traces WHERE has(Models, 'gpt-6-luna')",
      endRule: null,
      schedule: null,
      dailyCapUsd: 1,
    } as const;

    /** @scenario "An edit that would re-plan without a stored setting this release cannot read is refused" */
    it("refuses an edit that leaves the end rule out, since the plan would drop it", async () => {
      const error: unknown = await queries
        .columnsFor({
          projectId: "project-1",
          write: { dailyCapUsd: 2 },
          existing,
          unreadable: ["endRule"],
        })
        .catch((thrown: unknown) => thrown);

      expect(error).toMatchObject({
        code: "validation_error",
        meta: { issues: [{ field: "endRule", code: "query_setting_unreadable" }] },
      });
    });

    /** @scenario "An edit that would re-plan without a stored setting this release cannot read is refused" */
    it("accepts the edit once it sends the end rule again", async () => {
      const columns = await queries.columnsFor({
        projectId: "project-1",
        write: { endRule: null },
        existing: { ...existing, query: null },
        unreadable: ["endRule"],
      });

      expect(columns).toEqual({ endRule: null, matchPlan: null, threadIdleTimeout: null });
    });
  });
});
