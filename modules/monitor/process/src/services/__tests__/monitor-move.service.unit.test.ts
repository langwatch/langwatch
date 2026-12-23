/**
 * @vitest-environment node
 * The move of online evaluations onto queries: how each evaluation's query is mapped or left.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import {
  MONITOR_MATCH_PLAN_VERSION,
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
} from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import {
  PROJECT,
  JUDGE,
  monitorRow,
  harness,
  itemOf,
  withUnreadableEndRule,
} from "./monitor-move.fixture.ts";

describe("MonitorMoveService", () => {
  describe("when a trace-level online evaluation has empty preconditions", () => {
    /** @scenario "A trace-level evaluation with empty preconditions gets the every-trace query" */
    it("writes the editor's every-trace statement and a streaming plan, and nothing else", async () => {
      const before = monitorRow({ id: "monitor-empty", evaluatorId: "judge" });
      const { stored, move } = await harness({ seed: [before], evaluators: { judge: JUDGE } });

      const report = await move();

      const after = await stored("monitor-empty");
      expect(after?.query).toBe(MONITOR_MOVED_QUERY);
      expect(after?.query).toBe("SELECT TraceId\nFROM traces");
      expect(after?.matchPlan).toMatchObject({
        version: 2,
        mode: "streaming",
        conditions: [],
        variables: [],
        dependsOn: [],
        end: null,
      });
      expect(MONITOR_MATCH_PLAN_VERSION).toBe(2);
      expect(after).toMatchObject({
        enabled: before.enabled,
        preconditions: before.preconditions,
        mappings: before.mappings,
        sample: before.sample,
        parameters: before.parameters,
        updatedAt: before.updatedAt,
        checkType: "langevals/llm_boolean",
      });
      expect(itemOf(report.items, "monitor-empty")?.query).toEqual({
        outcome: "mapped",
        reason: null,
        statement: MONITOR_MOVED_QUERY,
        notes: [],
      });
    });
  });

  describe("when the real describer reads the moved statement", () => {
    /** @scenario "The every-trace statement passes the real statement describer" */
    it("is valid and has no conditions and no aliased selections", async () => {
      const description = await realStatementDescriber().describeLangWatchQLStatement({
        projectId: PROJECT,
        sql: MONITOR_MOVED_QUERY,
      });

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.conditions).toEqual([]);
      expect(description.selections.filter((selection) => selection.alias !== null)).toEqual([]);
    });
  });

  describe("when a trace-level evaluation has preconditions", () => {
    /** @scenario "A trace-level evaluation keeps its preconditions under the every-trace query" */
    it("writes the every-trace query and keeps each list of preconditions", async () => {
      const cases = {
        "monitor-case": [{ field: "metadata.user_id", rule: "is", value: "Alice" }],
        "monitor-regex": [{ field: "input", rule: "matches_regex", value: "^refund" }],
        "monitor-field": [{ field: "input", rule: "contains", value: "refund" }],
      };
      const seed = Object.entries(cases).map(([id, preconditions]) =>
        monitorRow({ id, preconditions }),
      );
      const { stored, move } = await harness({ seed });

      const report = await move();

      for (const { id, preconditions } of seed) {
        expect(await stored(id)).toMatchObject({ query: MONITOR_MOVED_QUERY, preconditions });
        expect(itemOf(report.items, id)?.query).toEqual({
          outcome: "mapped",
          reason: null,
          statement: MONITOR_MOVED_QUERY,
          notes: [],
        });
      }
    });
  });

  describe("when the preconditions cannot be read", () => {
    /** @scenario "Preconditions the runtime cannot read stay with a reason" */
    it("leaves the legacy {} and an unparsed rule on their preconditions", async () => {
      const seed = [
        monitorRow({ id: "monitor-legacy", preconditions: {} }),
        monitorRow({
          id: "monitor-unparsed",
          preconditions: [{ field: "input", rule: "starts_with", value: "a" }],
        }),
      ];
      const { stored, move } = await harness({ seed });

      const report = await move();

      for (const { id } of seed) {
        expect((await stored(id))?.query ?? null).toBeNull();
        expect(itemOf(report.items, id)?.query).toEqual({
          outcome: "left",
          reason: "preconditions_unreadable",
          statement: null,
          notes: [],
        });
      }
    });
  });

  describe("when a conversation-level evaluation has an idle timeout", () => {
    /** @scenario "A conversation-level evaluation gets the conversation statement and a quiet end" */
    it("writes the conversation statement, a quiet end and its plan, and nothing else", async () => {
      const preconditions = [{ field: "traces.origin", rule: "is", value: "application" }];
      const before = monitorRow({
        id: "monitor-thread",
        level: "thread",
        threadIdleTimeout: 300,
        preconditions,
        sample: 0.1,
      });
      const { stored, move } = await harness({ seed: [before] });

      const report = await move();

      const after = await stored("monitor-thread");
      expect(after).toMatchObject({
        query: MONITOR_MOVED_CONVERSATION_QUERY,
        endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 },
        matchPlan: {
          version: 2,
          mode: "conversation_end",
          conditions: [],
          variables: [],
          dependsOn: [],
          end: { onEndedAttribute: false, quietMinutes: 5, conditions: [] },
        },
        preconditions,
        threadIdleTimeout: 300,
        sample: 0.1,
        enabled: before.enabled,
        mappings: before.mappings,
        updatedAt: before.updatedAt,
      });
      expect(itemOf(report.items, "monitor-thread")?.query).toEqual({
        outcome: "mapped",
        reason: null,
        statement: MONITOR_MOVED_CONVERSATION_QUERY,
        notes: ["conversation_sample_subset", "conversation_late_end", "conversation_end_by_time"],
      });
    });

    /** @scenario "A conversation-level evaluation gets the conversation statement and a quiet end" */
    it("passes the real statement describer as a conversation statement", async () => {
      const description = await realStatementDescriber().describeLangWatchQLStatement({
        projectId: PROJECT,
        sql: MONITOR_MOVED_CONVERSATION_QUERY,
      });

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.conditions).toEqual([]);
      expect(description.selections.filter((selection) => selection.alias !== null)).toEqual([]);
    });
  });

  describe("when a conversation-level evaluation has no exact quiet end", () => {
    /** @scenario "A conversation-level evaluation without an exact quiet end stays" */
    it("leaves it on the thread path with the reason", async () => {
      const cases = {
        "monitor-none": [null, "conversation_idle_timeout_missing"],
        "monitor-seconds": [90, "conversation_idle_timeout_unsupported"],
        "monitor-long": [8 * 24 * 3600, "conversation_idle_timeout_unsupported"],
      } as const;
      const seed = Object.entries(cases).map(([id, [threadIdleTimeout]]) =>
        monitorRow({ id, level: "thread", threadIdleTimeout }),
      );
      const { stored, move } = await harness({ seed });

      const report = await move();

      for (const [id, [, reason]] of Object.entries(cases)) {
        expect((await stored(id))?.query ?? null).toBeNull();
        expect(itemOf(report.items, id)?.query).toMatchObject({ outcome: "left", reason });
      }
    });
  });

  describe("when an evaluation is not an online trace-level one", () => {
    /** @scenario "Guardrails and manual evaluations are reported but get no query" */
    it("reports guardrails and manual evaluations as not online", async () => {
      const { stored, move } = await harness({
        seed: [
          monitorRow({ id: "monitor-guardrail", executionMode: "AS_GUARDRAIL" }),
          monitorRow({ id: "monitor-manual", executionMode: "MANUALLY" }),
        ],
      });

      const report = await move();

      for (const id of ["monitor-guardrail", "monitor-manual"]) {
        expect((await stored(id))?.query ?? null).toBeNull();
        expect(itemOf(report.items, id)?.query).toMatchObject({
          outcome: "left",
          reason: "not_online",
        });
      }
    });

    /** @scenario "An evaluation with its own query settings or a query engine stays" */
    it("leaves one with a daily cap and one that runs the query engine", async () => {
      const { stored, move } = await harness({
        seed: [
          monitorRow({ id: "monitor-capped", dailyCapUsd: 5 }),
          monitorRow({ id: "monitor-query-engine", checkType: "langwatch/query" }),
        ],
      });

      const report = await move();

      expect((await stored("monitor-capped"))?.query ?? null).toBeNull();
      expect((await stored("monitor-query-engine"))?.query ?? null).toBeNull();
      expect(itemOf(report.items, "monitor-capped")?.query.reason).toBe("query_settings_present");
      expect(itemOf(report.items, "monitor-query-engine")?.query.reason).toBe("runs_query_engine");
    });

    /** @scenario "An evaluation with its own query settings or a query engine stays" */
    it("leaves one whose stored end rule this release cannot read, which reads as unset", async () => {
      const { stored, move } = await harness({
        seed: [monitorRow({ id: "monitor-later" }), monitorRow({ id: "monitor-plain" })],
        repository: (memory) => withUnreadableEndRule({ memory, monitorId: "monitor-later" }),
      });

      const report = await move();

      expect((await stored("monitor-later"))?.query ?? null).toBeNull();
      expect(itemOf(report.items, "monitor-later")?.query).toEqual({
        outcome: "left",
        reason: "query_settings_present",
        statement: null,
        notes: [],
      });
      expect((await stored("monitor-plain"))?.query).toBe(MONITOR_MOVED_QUERY);
    });
  });
});
