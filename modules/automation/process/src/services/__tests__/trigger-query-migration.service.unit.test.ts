/**
 * Spec: modules/automation/specs/trigger-query-migration.feature. Trace's filter compiler and tree
 * comparison are proven in modules/trace (trace-filter-statement-migration.feature); here a
 * table of filters stands in for them, and analytics answers with canned descriptions.
 */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLLiteral,
} from "@langwatch/analytics-contract";
import {
  triggerConditionSource,
  type CreateTriggerCommand,
  type Trigger,
} from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type {
  LangWatchQLTraceConditions,
  LegacyFiltersQuery,
  TraceApi,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import {
  TriggerQueryMigrationService,
  type TriggerQueryMigrationCheckpoint,
} from "../trigger-query-migration.service.ts";

const PROJECT = "project-1";
const CHECKED_AT = 1_766_016_000_000;

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const literal = (value: LangWatchQLLiteral): LangWatchQLExpression => ({ kind: "literal", value });
const call = (name: string, ...args: LangWatchQLExpression[]): LangWatchQLExpression => ({
  kind: "call",
  name,
  arguments: args,
});
const condition = (text: string, expression: LangWatchQLExpression): LangWatchQLCondition => ({
  text,
  expression,
});

type Description = Awaited<ReturnType<AnalyticsApi["describeLangWatchQLStatement"]>>;
const traces = (conditions: LangWatchQLCondition[]): Description => ({
  valid: true,
  view: "traces",
  conditions,
  selections: [{ text: "TraceId", alias: null, appFunction: null }],
  parameters: [],
  hasLimit: false,
});

const COST_OVER = condition("TotalCost > 0.5", call("greater", column("TotalCost"), literal(0.5)));
const COST_OVER_ONE = condition("TotalCost > 1", call("greater", column("TotalCost"), literal(1)));
const TOPIC = condition(
  "TopicId = 'billing'",
  call("equals", column("TopicId"), literal("billing")),
);
const TEXT_SEARCH = condition(
  "positionCaseInsensitive(CapturedOutput, 'refund') > 0",
  call(
    "greater",
    call("positionCaseInsensitive", column("CapturedOutput"), literal("refund")),
    literal(0),
  ),
);

/** What trace compiles each filter of these scenarios into. */
const COMPILED: Record<string, LangWatchQLTraceConditions> = {
  "cost:>0.5": { kind: "compiled", conditions: [COST_OVER.text] },
  "cost:>1": { kind: "compiled", conditions: [COST_OVER_ONE.text] },
  'topic:"billing"': { kind: "compiled", conditions: [TOPIC.text] },
  "output:refund": { kind: "compiled", conditions: [TEXT_SEARCH.text] },
  // A compiler that loses the bound: the plan derives "cost:>0.5", another tree.
  "cost:>=0.5": { kind: "compiled", conditions: [COST_OVER.text] },
  "unknownField:x": {
    kind: "unsupported",
    field: "unknownField",
    supportedFields: ["cost"],
  },
  "evaluator:judge AND NOT evaluatorVerdict:pass": {
    kind: "refused",
    field: "evaluatorVerdict",
    reason: "negated evaluator result",
  },
  "cost:>2": { kind: "compiled", conditions: ["TotalCost > 2"] },
};

/** What analytics answers for each statement; an unknown statement is refused as unparsed. */
const DESCRIPTIONS: Record<string, Description> = {
  [`SELECT TraceId FROM traces WHERE ${COST_OVER.text}`]: traces([COST_OVER]),
  [`SELECT TraceId FROM traces WHERE ${COST_OVER_ONE.text}`]: traces([COST_OVER_ONE]),
  [`SELECT TraceId FROM traces WHERE ${TOPIC.text}`]: traces([TOPIC]),
  [`SELECT TraceId FROM traces WHERE ${TEXT_SEARCH.text}`]: traces([TEXT_SEARCH]),
};

const unquoted = (filter: string) => filter.replaceAll('"', "");

function traceDouble() {
  return createApiFixture<TraceApi>({
    classifyQuery: ({ query }) => ({
      spans: query.includes("span."),
      evaluations: query.includes("evaluator"),
      events: false,
    }),
    compileLangWatchQLTraceConditions: ({ filter }) =>
      COMPILED[filter] ?? { kind: "unsupported", field: filter, supportedFields: [] },
    sameTraceFilterTree: ({ left, right }) => unquoted(left) === unquoted(right),
    translateLegacyFiltersToQuery: ({ filters }): LegacyFiltersQuery => {
      const keys = Object.keys(filters);
      if (keys.length === 0) return { kind: "empty" };
      if (keys.some((key) => key !== "topics.topics")) {
        return { kind: "unsupported", field: keys.find((key) => key !== "topics.topics")! };
      }
      const [topic] = filters["topics.topics"] as string[];
      return { kind: "translated", query: `topic:"${topic}"` };
    },
  });
}

function setup() {
  const store = MemoryAutomationStore.create();
  const triggers = MemoryTriggerRepository.create(store);
  const service = TriggerQueryMigrationService.create({
    traces: traceDouble(),
    analytics: createApiFixture<AnalyticsApi>({
      describeLangWatchQLStatement: async ({ sql }) =>
        DESCRIPTIONS[sql] ?? {
          valid: false,
          issues: [{ code: "PARSE_FAILED", message: "unreadable", at: { line: 1, column: 1 } }],
        },
    }),
    triggers,
    clock: { now: () => Temporal.Instant.fromEpochMilliseconds(CHECKED_AT) },
  });

  const add = (id: string, columns: Partial<CreateTriggerCommand> = {}) =>
    triggers.create({
      id,
      projectId: PROJECT,
      name: `Automation ${id}`,
      action: "SEND_EMAIL",
      actionParams: {},
      filters: {},
      ...columns,
    } satisfies CreateTriggerCommand);

  const read = async (id: string): Promise<Trigger> => {
    const row = await triggers.findById({ triggerId: id, projectId: PROJECT });
    if (!row) throw new Error(`no trigger ${id}`);
    return row;
  };

  const run = async (
    options: { dryRun?: boolean; from?: TriggerQueryMigrationCheckpoint } = {},
  ) => {
    const saves: TriggerQueryMigrationCheckpoint[] = [];
    const report = await service.migrate({
      dryRun: options.dryRun ?? false,
      ...(options.from ? { from: options.from } : {}),
      onPage: async (checkpoint) => void saves.push(checkpoint),
    });
    return { report, saves };
  };

  const decide = async (columns: Partial<CreateTriggerCommand>) => {
    await add("t", columns);
    await run();
    return read("t");
  };

  return { service, triggers, add, read, run, decide };
}

const notAdopted = (reason: string, field: string | null = null) => ({
  query: null,
  matchPlan: null,
  queryMigration: expect.objectContaining({ status: "not_adopted", reason, field }),
});

describe("TriggerQueryMigrationService", () => {
  describe("when the migration decides one trace automation", () => {
    /** @scenario "A filter query that proves equal is adopted with its statement and plan" */
    it("adopts a filter query that proves equal, keeping the filter query", async () => {
      const { decide } = setup();

      const row = await decide({ filterQuery: "cost:>0.5" });

      expect(row.query).toBe("SELECT TraceId FROM traces WHERE TotalCost > 0.5");
      expect(row.matchPlan).toMatchObject({
        shape: "rows",
        needsClickHouse: false,
        traceFilter: "cost:>0.5",
      });
      expect(row.queryMigration).toEqual({
        version: 1,
        status: "adopted",
        reason: null,
        field: null,
        checkedAt: CHECKED_AT,
        source: triggerConditionSource({ filterQuery: "cost:>0.5", filters: {} }),
      });
      expect(row.filterQuery).toBe("cost:>0.5");
    });

    /** @scenario "A legacy filters document that proves equal is adopted" */
    it("adopts a legacy filters document through its translated filter", async () => {
      const { decide } = setup();

      const row = await decide({ filters: { "topics.topics": ["billing"] } });

      expect(row.query).toBe("SELECT TraceId FROM traces WHERE TopicId = 'billing'");
      expect(row.queryMigration?.status).toBe("adopted");
      expect(row.filters).toEqual({ "topics.topics": ["billing"] });
    });

    /** @scenario "A filter that reads spans stays on the old path" */
    it("keeps a filter that reads spans with span_fields", async () => {
      const { decide } = setup();

      expect(await decide({ filterQuery: "span.name:retrieve" })).toMatchObject(
        notAdopted("span_fields"),
      );
    });

    /** @scenario "A filter with a field the trace view cannot answer stays on the old path" */
    it("keeps a filter naming an unanswerable field with unsupported_field", async () => {
      const { decide } = setup();

      expect(await decide({ filterQuery: "unknownField:x" })).toMatchObject(
        notAdopted("unsupported_field", "unknownField"),
      );
    });

    /** @scenario "A filter the statement compiler refuses stays on the old path" */
    it("keeps a refused filter with refused_filter", async () => {
      const { decide } = setup();

      expect(
        await decide({ filterQuery: "evaluator:judge AND NOT evaluatorVerdict:pass" }),
      ).toMatchObject(notAdopted("refused_filter", "evaluatorVerdict"));
    });

    /** @scenario "A trigger holding both a filter query and a filters document stays on the old path" */
    it("keeps a trigger with both conditions set with both_conditions", async () => {
      const { decide } = setup();

      expect(
        await decide({ filterQuery: "cost:>0.5", filters: { "topics.topics": ["billing"] } }),
      ).toMatchObject(notAdopted("both_conditions"));
    });

    /** @scenario "A legacy field with no equal filter-language reading stays on the old path" */
    it("keeps a legacy field with no equal reading with legacy_field", async () => {
      const { decide } = setup();

      expect(await decide({ filters: { "traces.error": ["true"] } })).toMatchObject(
        notAdopted("legacy_field", "traces.error"),
      );
    });

    /** @scenario "A statement analytics refuses stays on the old path" */
    it("keeps a statement analytics refuses with statement_refused and the issue code", async () => {
      const { decide } = setup();

      expect(await decide({ filterQuery: "cost:>2" })).toMatchObject(
        notAdopted("statement_refused", "PARSE_FAILED"),
      );
    });

    /** @scenario "A statement whose plan needs ClickHouse stays on the old path" */
    it("keeps a statement whose plan needs ClickHouse with needs_clickhouse", async () => {
      const { decide } = setup();

      expect(await decide({ filterQuery: "output:refund" })).toMatchObject(
        notAdopted("needs_clickhouse"),
      );
    });

    /** @scenario "A statement whose derived filter is a different tree stays on the old path" */
    it("keeps a plan whose derived filter is another tree with no_round_trip", async () => {
      const { decide } = setup();

      expect(await decide({ filterQuery: "cost:>=0.5" })).toMatchObject(
        notAdopted("no_round_trip"),
      );
    });

    /** @scenario "A graph alert keeps its series" */
    it("keeps a graph alert with graph_alert", async () => {
      const { decide } = setup();

      expect(
        await decide({ triggerKind: "ALERT", customGraphId: "graph_1", filters: {} }),
      ).toMatchObject(notAdopted("graph_alert"));
    });
  });

  describe("when the migration step runs", () => {
    /** @scenario "A statement an author wrote is never touched by the migration" */
    it("leaves an automation with an authored statement exactly as it was", async () => {
      const { add, read, run } = setup();
      await add("authored", { query: "SELECT TraceId FROM traces WHERE TotalCost > 9" });
      const before = await read("authored");

      const { report } = await run();

      expect(await read("authored")).toEqual(before);
      expect(report).toMatchObject({ adopted: 0, notAdopted: 0, settled: 0 });
    });

    /** @scenario "The step report lists the automations kept on their old path with the reason" */
    it("counts each decision and lists the kept automation with its reason", async () => {
      const { add, run } = setup();
      await add("a", { filterQuery: "cost:>0.5" });
      await add("b", { filterQuery: "span.name:retrieve" });

      const { report, saves } = await run();

      expect(report).toEqual({
        adopted: 1,
        notAdopted: 1,
        settled: 0,
        changed: 0,
        byReason: { span_fields: 1 },
        keptOnOldPath: [{ projectId: PROJECT, triggerId: "b", reason: "span_fields", field: null }],
      });
      expect(saves).toEqual([{ after: "b", ...report }]);
    });

    /** @scenario "Running the migration step twice changes nothing the second time" */
    it("counts every automation settled on a second run and writes none", async () => {
      const { add, read, run } = setup();
      await add("a", { filterQuery: "cost:>0.5" });
      await add("b", { filterQuery: "span.name:retrieve" });
      await run();
      const before = [await read("a"), await read("b")];

      const { report } = await run();

      expect(report).toMatchObject({ adopted: 0, notAdopted: 0, settled: 2, changed: 0 });
      expect([await read("a"), await read("b")]).toEqual(before);
    });

    /** @scenario "A dry run of the migration step writes nothing" */
    it("writes no decision and saves no checkpoint on a dry run", async () => {
      const { add, read, run } = setup();
      await add("a", { filterQuery: "cost:>0.5" });

      const { report, saves } = await run({ dryRun: true });

      expect(report.adopted).toBe(1);
      expect(await read("a")).toMatchObject({ query: null, matchPlan: null, queryMigration: null });
      expect(saves).toEqual([]);
    });

    /** @scenario "The migration step resumes after its checkpoint" */
    it("decides only the automations after the checkpoint it resumes from", async () => {
      const { add, read, run } = setup();
      await add("a", { filterQuery: "cost:>0.5" });
      await add("b", { filterQuery: "cost:>1" });

      const { report } = await run({
        from: {
          after: "a",
          adopted: 7,
          notAdopted: 0,
          settled: 0,
          changed: 0,
          byReason: {},
          keptOnOldPath: [],
        },
      });

      expect(report.adopted).toBe(8);
      expect((await read("a")).queryMigration).toBeNull();
      expect((await read("b")).queryMigration?.status).toBe("adopted");
    });

    /** @scenario "An automation edited while the step decides it is left alone" */
    it("writes nothing and counts it changed when the filter moved since it was read", async () => {
      const { add, read, triggers } = setup();
      await add("a", { filterQuery: "cost:>0.5" });
      const service = TriggerQueryMigrationService.create({
        traces: traceDouble(),
        analytics: createApiFixture<AnalyticsApi>({
          // Another save lands while the step asks analytics about the statement.
          describeLangWatchQLStatement: async ({ sql }) => {
            await triggers.update({ id: "a", projectId: PROJECT, filterQuery: "cost:>1" });
            return DESCRIPTIONS[sql]!;
          },
        }),
        triggers,
        clock: { now: () => Temporal.Instant.fromEpochMilliseconds(CHECKED_AT) },
      });

      const report = await service.migrate({ dryRun: false });

      expect(report).toMatchObject({ adopted: 0, changed: 1 });
      expect(await read("a")).toMatchObject({
        filterQuery: "cost:>1",
        query: null,
        queryMigration: null,
      });
    });
  });
});
