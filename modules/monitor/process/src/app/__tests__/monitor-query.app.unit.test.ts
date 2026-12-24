/**
 * @vitest-environment node
 * The online evaluation query on the monitor application: validation through the analytics
 * description, the stored match plan, the legacy level, and the flag that hides it all.
 */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLStatementDescription,
} from "@langwatch/analytics-contract";
import type { MonitorCreateInput, MonitorQueryIssue } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate, Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeRecoverySwitch,
} from "./monitor.fixture.ts";

const CHANNEL_IS_WEB: LangWatchQLCondition = {
  text: "Attributes['metadata.channel'] = 'web'",
  expression: {
    kind: "call",
    name: "equals",
    arguments: [
      {
        kind: "call",
        name: "arrayElement",
        arguments: [
          { kind: "column", name: "Attributes" },
          { kind: "literal", value: "metadata.channel" },
        ],
      },
      { kind: "literal", value: "web" },
    ],
  },
};
const USES_LUNA: LangWatchQLCondition = {
  text: "has(Models, 'gpt-6-luna')",
  expression: {
    kind: "call",
    name: "has",
    arguments: [
      { kind: "column", name: "Models" },
      { kind: "literal", value: "gpt-6-luna" },
    ],
  },
};

const ON_WEB = "SELECT TraceId FROM traces WHERE Attributes['metadata.channel'] = 'web'";
const ON_WEB_WITH_LUNA = `${ON_WEB} AND has(Models, 'gpt-6-luna')`;
const READS_TRACE =
  "SELECT TraceId, llm_readable_trace(TraceId, 8000) AS trace FROM traces " +
  "WHERE Attributes['metadata.channel'] = 'web'";
const CUSTOM_AS_ID = "SELECT TraceId AS id FROM traces WHERE 1 = 1";
const COSTLY_NO_ID =
  "SELECT CapturedOutput AS matched FROM traces WHERE Attributes['metadata.channel'] = 'web'";
const COSTLY_ALIASED =
  "SELECT TraceId AS TraceId, CapturedOutput AS matched FROM traces " +
  "WHERE Attributes['metadata.channel'] = 'web'";
const COSTLY_STAR =
  "SELECT *, CapturedOutput AS matched FROM traces WHERE Attributes['metadata.channel'] = 'web'";
const MATCHED_COLUMN = { text: "CapturedOutput AS matched", alias: "matched", appFunction: null };
const ON_WEB_CONVERSATIONS =
  "SELECT TraceId, ConversationId FROM conversations WHERE has(Labels, 'web')";
const CONVERSATIONS_NO_IDS = "SELECT UserId FROM conversations WHERE has(Labels, 'web')";
const QUALIFIED_CONVERSATIONS =
  "SELECT conversations.TraceId, `conversations`.`ConversationId` FROM conversations";
const RENAMED_CONVERSATION = "SELECT TraceId, ConversationId AS thread FROM conversations";
const DOTTED_ALIAS_CONVERSATION =
  "SELECT TraceId, ConversationId AS `c.ConversationId` FROM conversations";
const DOTTED_NAME_CONVERSATION = "SELECT TraceId, `c.ConversationId` FROM conversations";
const LABELLED_WEB: LangWatchQLCondition = {
  text: "has(Labels, 'web')",
  expression: { kind: "other", text: "has(Labels, 'web')" },
};
const IN_WINDOW =
  "SELECT TraceId FROM traces WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}";
const FROM_WINDOW_START =
  "SELECT TraceId FROM traces WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}";
const CONVERSATIONS_IN_WINDOW =
  "SELECT TraceId, ConversationId FROM conversations " +
  "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}";
const PERIOD = [
  { name: "dashboard_context_period_start", type: "DateTime64(3)" },
  { name: "dashboard_context_period_end", type: "DateTime64(3)" },
];
const START: LangWatchQLExpression = {
  kind: "parameter",
  name: "dashboard_context_period_start",
  type: "DateTime64(3)",
};
const END: LangWatchQLExpression = {
  kind: "parameter",
  name: "dashboard_context_period_end",
  type: "DateTime64(3)",
};

/** A comparison of two expressions, as analytics describes `left <op> right`. */
function compared(
  name: string,
  left: LangWatchQLExpression,
  right: LangWatchQLExpression,
): LangWatchQLCondition {
  return { text: `${name}(...)`, expression: { kind: "call", name, arguments: [left, right] } };
}

const atColumn = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const OCCURRED = atColumn("OccurredAt");
const WINDOW_ON = (column: LangWatchQLExpression) => [
  compared("greaterOrEquals", column, START),
  compared("less", column, END),
];
const END_ONLY_IN_SELECT =
  "SELECT TraceId, {dashboard_context_period_end:DateTime64(3)} AS e FROM traces " +
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}";
const END_IN_OR =
  "SELECT TraceId FROM traces WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND (OccurredAt < {dashboard_context_period_end:DateTime64(3)} OR 1 = 1)";
const BOUNDS_SWAPPED =
  "SELECT TraceId FROM traces WHERE OccurredAt < {dashboard_context_period_start:DateTime64(3)} " +
  "AND OccurredAt >= {dashboard_context_period_end:DateTime64(3)}";
const BOUNDS_ON_TWO_COLUMNS =
  "SELECT TraceId, ConversationId FROM conversations " +
  "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND FirstTraceAt < {dashboard_context_period_end:DateTime64(3)}";
const WITH_BASELINE =
  "SELECT TraceId FROM traces " +
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} - INTERVAL 28 DAY " +
  "AND ({dashboard_context_period_end:DateTime64(3)} > OccurredAt AND 1 = 1)";

function described(
  overrides: Partial<Extract<LangWatchQLStatementDescription, { valid: true }>> = {},
): LangWatchQLStatementDescription {
  return {
    valid: true,
    view: "traces",
    conditions: [CHANNEL_IS_WEB],
    selections: [{ text: "TraceId", alias: null, appFunction: null }],
    parameters: [],
    hasLimit: false,
    ...overrides,
  };
}

/** What analytics answers for each statement these tests write. */
const DESCRIPTIONS: Record<string, LangWatchQLStatementDescription> = {
  [ON_WEB]: described(),
  [ON_WEB_WITH_LUNA]: described({ conditions: [CHANNEL_IS_WEB, USES_LUNA] }),
  [`${ON_WEB} LIMIT 10`]: described({ hasLimit: true }),
  [READS_TRACE]: described({
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      {
        text: "llm_readable_trace(TraceId, 8000) AS trace",
        alias: "trace",
        appFunction: "llm_readable_trace",
      },
    ],
  }),
  [COSTLY_NO_ID]: described({ selections: [MATCHED_COLUMN] }),
  [COSTLY_ALIASED]: described({
    selections: [
      { text: "TraceId AS TraceId", alias: "TraceId", appFunction: null },
      MATCHED_COLUMN,
    ],
  }),
  [COSTLY_STAR]: described({
    selections: [{ text: "*", alias: null, appFunction: null }, MATCHED_COLUMN],
  }),
  [IN_WINDOW]: described({ conditions: WINDOW_ON(OCCURRED), parameters: PERIOD }),
  [FROM_WINDOW_START]: described({
    conditions: WINDOW_ON(OCCURRED).slice(0, 1),
    parameters: PERIOD.slice(0, 1),
  }),
  [END_ONLY_IN_SELECT]: described({
    conditions: WINDOW_ON(OCCURRED).slice(0, 1),
    parameters: PERIOD,
  }),
  [END_IN_OR]: described({
    conditions: [
      compared("greaterOrEquals", OCCURRED, START),
      {
        text: "(OccurredAt < ... OR 1 = 1)",
        expression: {
          kind: "call",
          name: "or",
          arguments: [compared("less", OCCURRED, END).expression, { kind: "other", text: "1 = 1" }],
        },
      },
    ],
    parameters: PERIOD,
  }),
  [BOUNDS_SWAPPED]: described({
    conditions: [compared("less", OCCURRED, START), compared("greaterOrEquals", OCCURRED, END)],
    parameters: PERIOD,
  }),
  [WITH_BASELINE]: described({
    conditions: [
      compared("greaterOrEquals", OCCURRED, {
        kind: "call",
        name: "minus",
        arguments: [
          START,
          { kind: "call", name: "toIntervalDay", arguments: [{ kind: "literal", value: 28 }] },
        ],
      }),
      {
        text: "(... > OccurredAt AND 1 = 1)",
        expression: {
          kind: "call",
          name: "and",
          arguments: [
            compared("greater", END, OCCURRED).expression,
            { kind: "other", text: "1 = 1" },
          ],
        },
      },
    ],
    parameters: PERIOD,
  }),
  [BOUNDS_ON_TWO_COLUMNS]: described({
    view: "conversations",
    conditions: [
      compared("greaterOrEquals", atColumn("LastTraceAt"), START),
      compared("less", atColumn("FirstTraceAt"), END),
    ],
    parameters: PERIOD,
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      { text: "ConversationId", alias: null, appFunction: null },
    ],
  }),
  [CONVERSATIONS_IN_WINDOW]: described({
    view: "conversations",
    conditions: WINDOW_ON(atColumn("LastTraceAt")),
    parameters: PERIOD,
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      { text: "ConversationId", alias: null, appFunction: null },
    ],
  }),
  [ON_WEB_CONVERSATIONS]: described({
    view: "conversations",
    conditions: [LABELLED_WEB],
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      { text: "ConversationId", alias: null, appFunction: null },
    ],
  }),
  [QUALIFIED_CONVERSATIONS]: described({
    view: "conversations",
    conditions: [],
    selections: [
      { text: "conversations.TraceId", alias: null, appFunction: null },
      { text: "`conversations`.`ConversationId`", alias: null, appFunction: null },
    ],
  }),
  [RENAMED_CONVERSATION]: described({
    view: "conversations",
    conditions: [],
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      { text: "ConversationId AS thread", alias: "thread", appFunction: null },
    ],
  }),
  [DOTTED_ALIAS_CONVERSATION]: described({
    view: "conversations",
    conditions: [],
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      {
        text: "ConversationId AS `c.ConversationId`",
        alias: "c.ConversationId",
        appFunction: null,
      },
    ],
  }),
  [DOTTED_NAME_CONVERSATION]: described({
    view: "conversations",
    conditions: [],
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      { text: "`c.ConversationId`", alias: null, appFunction: null },
    ],
  }),
  [CONVERSATIONS_NO_IDS]: described({
    view: "conversations",
    conditions: [LABELLED_WEB],
    selections: [{ text: "UserId", alias: null, appFunction: null }],
  }),
  "SELECT TraceId FROM spans": described({ view: "spans", conditions: [] }),
  "SELECT TraceId FROM traces WHERE Colour = 'red'": {
    valid: false,
    issues: [{ code: "UNKNOWN_COLUMN", message: "traces has no column Colour." }],
  },
  "SELECT TraceId FROM traces WHERE has(Models, 'gpt-6-luna')": described({
    conditions: [USES_LUNA],
  }),
  [CUSTOM_AS_ID]: described({
    conditions: [{ text: "1 = 1", expression: { kind: "other", text: "1 = 1" } }],
    selections: [{ text: "TraceId AS id", alias: "id", appFunction: null }],
  }),
  "SELECT TraceId FROM traces WHERE 1 = 1 GROUP BY TraceId": described({
    conditions: [{ text: "1 = 1", expression: { kind: "other", text: "1 = 1" } }],
  }),
};

const created: MonitorCreateInput = {
  projectId: "project-1",
  name: "Web answers",
  checkType: "langevals/llm_boolean",
  preconditions: [],
  parameters: {},
  mappings: {},
  sample: 1,
  executionMode: "ON_MESSAGE",
  evaluatorId: "evaluator-1",
};

const SCHEDULE = { cron: "0 9 * * 1", timezone: "Europe/Amsterdam", windowDays: 7 };

/** An evaluator whose version runs the deterministic query engine (ADR-247). */
const QUERY_EVALUATOR = "evaluator_query";

function harness(options: { flag?: boolean } = {}) {
  const repository = MemoryMonitorRepository.create({ seed: [] });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = options.flag ?? true;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators: new FakeMonitorEvaluators(["evaluator-1", "evaluator_copy", QUERY_EVALUATOR], {
      [QUERY_EVALUATOR]: { evaluatorType: "langwatch/query", settings: { column: "matched" } },
    }),
    recoverySwitch,
    analytics: createApiFixture<AnalyticsApi>({
      describeLangWatchQLStatement: async ({ sql }) => {
        const description = DESCRIPTIONS[sql];
        if (!description) throw new Error(`No description for ${sql}`);
        return description;
      },
    }),
  });

  return { app, repository, recoverySwitch };
}

async function refusalOf(write: Promise<unknown>): Promise<{ code: string; issues: string[] }> {
  const error: unknown = await write.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  const refused = error as { code: string; meta: { issues: MonitorQueryIssue[] } };
  return { code: refused.code, issues: refused.meta.issues.map((issue) => issue.code) };
}

describe("the online evaluation query on a monitor", () => {
  describe("when a trace-level monitor is saved with conditions in the vocabulary", () => {
    /** @scenario "The query is stored with the match plan derived from it" */
    it("stores the query and a streaming plan", async () => {
      const { app, repository } = harness();

      const monitor = await app.create({ ...created, query: ON_WEB_WITH_LUNA });

      const stored = await repository.findById({ id: monitor.id, projectId: "project-1" });
      expect(stored?.query).toBe(ON_WEB_WITH_LUNA);
      expect(stored?.matchPlan).toMatchObject({
        mode: "streaming",
        conditions: [
          { kind: "attribute", runsOn: "arriving_trace" },
          { kind: "model", runsOn: "arriving_trace" },
        ],
      });
    });
  });

  describe("when the statement names a column traces does not have", () => {
    /** @scenario "A column the traces view does not have is refused" */
    it("refuses with the description's issue", async () => {
      const { app } = harness();

      await expect(
        refusalOf(
          app.create({ ...created, query: "SELECT TraceId FROM traces WHERE Colour = 'red'" }),
        ),
      ).resolves.toEqual({ code: "validation_error", issues: ["UNKNOWN_COLUMN"] });
    });
  });

  describe("when the statement reads another view", () => {
    /** @scenario "A query reading another view is refused" */
    it("refuses with query_view_unsupported", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...created, query: "SELECT TraceId FROM spans" })),
      ).resolves.toMatchObject({ issues: ["query_view_unsupported"] });
    });
  });

  describe("when a conversation-level statement reads another view", () => {
    /** @scenario "A conversation-level query reads FROM conversations" */
    it("refuses a query over traces with query_view_unsupported", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...created, level: "conversation", query: ON_WEB })),
      ).resolves.toMatchObject({ issues: ["query_view_unsupported"] });
    });
  });

  describe("when a conversation-level statement leaves out its keys", () => {
    /** @scenario "A conversation-level query outputs its end trace and its conversation" */
    it("refuses with each missing key", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...created, level: "conversation", query: CONVERSATIONS_NO_IDS })),
      ).resolves.toMatchObject({
        issues: ["query_trace_id_missing", "query_conversation_id_missing"],
      });
    });

    /** @scenario "A conversation-level query outputs its end trace and its conversation" */
    it("saves one that outputs both", async () => {
      const { app } = harness();

      await expect(
        app.create({ ...created, level: "conversation", query: ON_WEB_CONVERSATIONS }),
      ).resolves.toMatchObject({ level: "thread", query: ON_WEB_CONVERSATIONS });
    });

    /** @scenario "A conversation-level query outputs its end trace and its conversation" */
    it("reads qualified columns as their own, and refuses a renamed ConversationId", async () => {
      const { app } = harness();

      await expect(
        app.create({ ...created, level: "conversation", query: QUALIFIED_CONVERSATIONS }),
      ).resolves.toMatchObject({ level: "thread" });
      await expect(
        refusalOf(app.create({ ...created, level: "conversation", query: RENAMED_CONVERSATION })),
      ).resolves.toMatchObject({ issues: ["query_conversation_id_missing"] });
    });

    /** @scenario "A conversation-level query outputs its end trace and its conversation" */
    it("refuses an alias or a quoted name that only ends in .ConversationId", async () => {
      const { app } = harness();

      for (const query of [DOTTED_ALIAS_CONVERSATION, DOTTED_NAME_CONVERSATION]) {
        await expect(
          refusalOf(app.create({ ...created, level: "conversation", query })),
        ).resolves.toMatchObject({ issues: ["query_conversation_id_missing"] });
      }
    });
  });

  describe("when the enabled monitors of a project are read for the trigger", () => {
    /** @scenario "An enabled monitor says whether a conversation end reads arriving traces" */
    it("marks a conversation-level monitor that ends on an arrival", async () => {
      const { app, repository } = harness();
      const onArrival = await app.create({
        ...created,
        name: "Ends on arrival",
        level: "conversation",
        query: ON_WEB_CONVERSATIONS,
        endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      });
      const quietOnly = await app.create({
        ...created,
        name: "Ends when quiet",
        level: "conversation",
        query: ON_WEB_CONVERSATIONS,
        endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 },
      });

      const summaries = await repository.findEnabledOnMessage("project-1");

      const byId = new Map(summaries.map((summary) => [summary.id, summary]));
      expect(byId.get(onArrival.id)?.endsOnArrival).toBe(true);
      expect(byId.get(quietOnly.id)?.endsOnArrival).toBe(false);
    });

    /** @scenario "An enabled monitor says whether it runs a conversation-level query" */
    it("marks every conversation-level query, and no trace-level one", async () => {
      const { app, repository } = harness();
      const conversation = await app.create({
        ...created,
        name: "Ends when quiet",
        level: "conversation",
        query: ON_WEB_CONVERSATIONS,
        endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 },
      });
      const trace = await app.create({ ...created, name: "Every trace" });

      const summaries = await repository.findEnabledOnMessage("project-1");

      const byId = new Map(summaries.map((summary) => [summary.id, summary]));
      expect(byId.get(conversation.id)?.runsConversationQuery).toBe(true);
      expect(byId.get(trace.id)?.runsConversationQuery).toBe(false);
    });
  });

  describe("when a trace-level statement has a LIMIT or a period parameter", () => {
    /** @scenario "A query with its own LIMIT or an unbound parameter is refused" */
    it("refuses each", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...created, query: `${ON_WEB} LIMIT 10` })),
      ).resolves.toMatchObject({ issues: ["query_has_limit"] });
      await expect(
        refusalOf(app.create({ ...created, query: FROM_WINDOW_START })),
      ).resolves.toMatchObject({
        issues: ["query_parameter_unbound"],
      });
    });
  });

  describe("when a micro-batch statement outputs TraceId under another name", () => {
    /** @scenario "A micro-batch statement that does not output TraceId is refused" */
    it("refuses it and saves the one selecting TraceId", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...created, level: "trace", query: CUSTOM_AS_ID })),
      ).resolves.toMatchObject({ issues: ["query_trace_id_missing"] });
      await expect(
        app.create({
          ...created,
          level: "trace",
          query: "SELECT TraceId FROM traces WHERE 1 = 1 GROUP BY TraceId",
        }),
      ).resolves.toMatchObject({ matchPlan: { mode: "microbatch" } });
    });
  });

  describe("when a deterministic check's query outputs no TraceId on a streaming plan", () => {
    const deterministic = { ...created, checkType: "langwatch/query", level: "trace" as const };

    /** @scenario "A deterministic check whose query outputs no TraceId is refused on a streaming plan" */
    it("refuses it, where a judge check saves the same query streaming", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...deterministic, query: COSTLY_NO_ID })),
      ).resolves.toMatchObject({ issues: ["query_trace_id_missing"] });
      const judged = await app.create({ ...created, level: "trace", query: COSTLY_NO_ID });
      expect(judged.matchPlan).toMatchObject({ mode: "streaming" });

      await expect(
        refusalOf(
          app.update({
            ...created,
            id: judged.id,
            mappings: {},
            checkType: "langwatch/query",
            level: "trace",
          }),
        ),
      ).resolves.toMatchObject({ issues: ["query_trace_id_missing"] });
    });

    /** @scenario "A deterministic check whose query outputs no TraceId is refused on a streaming plan" */
    it("decides deterministic from the evaluator the monitor runs, not its check type", async () => {
      const { app } = harness();
      const judged = { ...created, checkType: "langevals/llm_boolean", level: "trace" as const };

      await expect(
        refusalOf(app.create({ ...judged, evaluatorId: QUERY_EVALUATOR, query: COSTLY_NO_ID })),
      ).resolves.toMatchObject({ issues: ["query_trace_id_missing"] });

      const saved = await app.create({ ...judged, query: COSTLY_NO_ID });
      await expect(
        refusalOf(
          app.update({ ...judged, id: saved.id, mappings: {}, evaluatorId: QUERY_EVALUATOR }),
        ),
      ).resolves.toMatchObject({ issues: ["query_trace_id_missing"] });
    });

    /** @scenario "An evaluation leaving the query engine is checked for the judge it names" */
    it("saves the judge's query while the evaluator still runs the query engine", async () => {
      const { app } = harness();
      const onQuery = { ...deterministic, evaluatorId: QUERY_EVALUATOR };
      const saved = await app.create({ ...onQuery, query: COSTLY_STAR });
      const judged = {
        ...onQuery,
        id: saved.id,
        mappings: {},
        checkType: "langevals/llm_boolean",
        query: COSTLY_NO_ID,
      };

      await expect(app.update(judged)).resolves.toMatchObject({ query: COSTLY_NO_ID });
      await expect(app.update(judged)).resolves.toMatchObject({ query: COSTLY_NO_ID });
    });

    /** @scenario "A patch is checked for the evaluator its monitor runs, whatever it repeats" */
    it("refuses a patch repeating the evaluator or a check type the evaluator does not run", async () => {
      const { app } = harness();
      const judged = {
        ...deterministic,
        checkType: "langevals/llm_boolean",
        evaluatorId: QUERY_EVALUATOR,
      };
      const saved = await app.create({ ...judged, query: COSTLY_STAR });
      const patches = [
        { query: COSTLY_NO_ID },
        { query: COSTLY_NO_ID, evaluatorId: QUERY_EVALUATOR },
        { query: COSTLY_NO_ID, evaluatorId: QUERY_EVALUATOR, checkType: judged.checkType },
        { query: COSTLY_NO_ID, evaluatorId: QUERY_EVALUATOR, checkType: "langevals/llm_score" },
      ];

      for (const changes of patches) {
        await expect(
          refusalOf(app.patch({ id: saved.id, projectId: created.projectId, changes })),
        ).resolves.toMatchObject({ issues: ["query_trace_id_missing"] });
      }
    });

    /** @scenario "An evaluation leaving the query engine is checked for the judge it names" */
    it("checks the version a new label names, whatever judge the write names", async () => {
      const { app } = harness();
      const onQuery = { ...deterministic, evaluatorId: QUERY_EVALUATOR };
      const saved = await app.create({ ...onQuery, query: COSTLY_STAR });

      await expect(
        refusalOf(
          app.update({
            ...onQuery,
            id: saved.id,
            mappings: {},
            checkType: "langevals/llm_boolean",
            evaluatorLabel: "production",
            query: COSTLY_NO_ID,
          }),
        ),
      ).resolves.toMatchObject({ issues: ["query_trace_id_missing"] });
    });

    /** @scenario "A deterministic query may output TraceId through an alias or a star" */
    it("saves a query outputting TraceId through an alias or a star", async () => {
      const { app } = harness();

      await expect(app.create({ ...deterministic, query: COSTLY_ALIASED })).resolves.toMatchObject({
        query: COSTLY_ALIASED,
      });
      await expect(app.create({ ...deterministic, query: COSTLY_STAR })).resolves.toMatchObject({
        query: COSTLY_STAR,
      });
    });

    /** @scenario "A draft is described with what a deterministic check would refuse" */
    it("describes the draft with the deterministic issues beside its plan", async () => {
      const { app } = harness();

      await expect(
        app.describeQuery({ projectId: "project-1", level: "trace", query: COSTLY_NO_ID }),
      ).resolves.toMatchObject({
        valid: true,
        deterministicIssues: [{ code: "query_trace_id_missing" }],
      });
      await expect(
        app.describeQuery({ projectId: "project-1", level: "trace", query: COSTLY_ALIASED }),
      ).resolves.toMatchObject({ valid: true, deterministicIssues: [] });
    });
  });

  describe("when the level is written as thread or conversation", () => {
    /** @scenario "The level thread is stored and read as thread" */
    it("stores thread and shows thread", async () => {
      const { app, repository } = harness();

      const monitor = await app.create({ ...created, level: "thread" });

      expect(monitor.level).toBe("thread");
      const stored = await repository.findById({ id: monitor.id, projectId: "project-1" });
      expect(stored?.level).toBe("thread");
      await expect(app.listForReaders({ projectId: "project-1" })).resolves.toMatchObject([
        { level: "thread", query: null },
      ]);
    });

    /** @scenario "Level conversation is stored as thread" */
    it("stores conversation as thread", async () => {
      const { app, repository } = harness();

      const monitor = await app.create({ ...created, level: "conversation" });

      const stored = await repository.findById({ id: monitor.id, projectId: "project-1" });
      expect(stored?.level).toBe("thread");
    });
  });

  describe("when the settings do not fit the level", () => {
    /** @scenario "A schedule on a trace-level monitor is refused" */
    it("refuses a schedule on a trace-level monitor", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...created, query: ON_WEB, schedule: SCHEDULE })),
      ).resolves.toMatchObject({ issues: ["schedule_needs_batch_level"] });
    });

    /** @scenario "A batch monitor needs a schedule and a query" */
    it("refuses a batch monitor without a schedule or a query", async () => {
      const { app } = harness();

      await expect(refusalOf(app.create({ ...created, level: "batch" }))).resolves.toMatchObject({
        issues: ["batch_level_needs_schedule", "batch_level_needs_query"],
      });
    });

    /** @scenario "An end rule belongs to a conversation-level monitor and must end it" */
    it("refuses an end rule off conversation level, or one that never ends", async () => {
      const { app } = harness();
      const ends = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: null };
      const never = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: null };

      await expect(refusalOf(app.create({ ...created, endRule: ends }))).resolves.toMatchObject({
        issues: ["end_rule_needs_conversation_level"],
      });
      await expect(
        refusalOf(app.create({ ...created, level: "conversation", endRule: never })),
      ).resolves.toMatchObject({ issues: ["end_rule_never_ends"] });
    });
  });

  describe("when a batch monitor is saved as a guardrail", () => {
    /** @scenario "A batch monitor is refused as a guardrail" */
    it("refuses with batch_level_not_guardrail", async () => {
      const { app } = harness();
      const batch = { ...created, level: "batch" as const, query: IN_WINDOW, schedule: SCHEDULE };

      await expect(
        refusalOf(app.create({ ...batch, executionMode: "AS_GUARDRAIL" })),
      ).resolves.toEqual({ code: "validation_error", issues: ["batch_level_not_guardrail"] });
      const monitor = await app.create(batch);
      await expect(
        refusalOf(
          app.patch({
            id: monitor.id,
            projectId: "project-1",
            changes: { executionMode: "AS_GUARDRAIL" },
          }),
        ),
      ).resolves.toMatchObject({ issues: ["batch_level_not_guardrail"] });
    });
  });

  describe("when a batch statement is not bound to its window or leaves out its keys", () => {
    const batch = { ...created, level: "batch" as const, schedule: SCHEDULE };

    /** @scenario "A batch statement reads FROM traces or FROM conversations and is bound to its window" */
    it("refuses one without both period parameters or without TraceId", async () => {
      const { app } = harness();

      await expect(
        refusalOf(app.create({ ...batch, query: FROM_WINDOW_START })),
      ).resolves.toMatchObject({ issues: ["batch_query_needs_period"] });
      await expect(refusalOf(app.create({ ...batch, query: CUSTOM_AS_ID }))).resolves.toMatchObject(
        { issues: expect.arrayContaining(["query_trace_id_missing", "batch_query_needs_period"]) },
      );
    });

    /** @scenario "A batch statement bounds its window in the WHERE" */
    it("refuses a period read only in the SELECT, inside an OR, on the wrong side or two columns", async () => {
      const { app } = harness();

      for (const query of [END_ONLY_IN_SELECT, END_IN_OR, BOUNDS_SWAPPED, BOUNDS_ON_TWO_COLUMNS]) {
        await expect(refusalOf(app.create({ ...batch, query }))).resolves.toMatchObject({
          code: "validation_error",
          issues: ["batch_query_needs_period"],
        });
      }
    });

    /** @scenario "A batch statement bounds its window in the WHERE" */
    it("saves one that reads a baseline before its window and is bounded above", async () => {
      const { app } = harness();

      await expect(app.create({ ...batch, query: WITH_BASELINE })).resolves.toMatchObject({
        level: "batch",
        query: WITH_BASELINE,
      });
    });

    /** @scenario "A batch statement reads FROM traces or FROM conversations and is bound to its window" */
    it("saves one over conversations that outputs TraceId and ConversationId", async () => {
      const { app } = harness();

      await expect(app.create({ ...batch, query: CONVERSATIONS_IN_WINDOW })).resolves.toMatchObject(
        { level: "batch", query: CONVERSATIONS_IN_WINDOW },
      );
    });
  });

  describe("when a batch monitor is saved with its schedule and window", () => {
    /** @scenario "A batch evaluation runs over its scheduled window" */
    it("stores a scheduled plan", async () => {
      const { app } = harness();

      const monitor = await app.create({
        ...created,
        level: "batch",
        query: IN_WINDOW,
        schedule: SCHEDULE,
        dailyCapUsd: 2,
      });

      expect(monitor).toMatchObject({
        level: "batch",
        schedule: SCHEDULE,
        dailyCapUsd: 2,
        matchPlan: { mode: "scheduled" },
      });
    });
  });

  describe("when a conversation-level end rule names quiet minutes", () => {
    /** @scenario "An end rule's quiet minutes set the conversation idle timeout" */
    it("mirrors them into the thread idle timeout", async () => {
      const { app } = harness();

      const monitor = await app.create({
        ...created,
        level: "conversation",
        endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      });

      expect(monitor.threadIdleTimeout).toBe(1800);
    });

    /** @scenario "An end rule's quiet minutes set the conversation idle timeout" */
    it("mirrors them on a patch that sends only the end rule", async () => {
      const { app } = harness();
      const monitor = await app.create({
        ...created,
        level: "conversation",
        threadIdleTimeout: 60,
      });

      const patched = await app.patch({
        id: monitor.id,
        projectId: "project-1",
        changes: { endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 } },
      });

      expect(patched.threadIdleTimeout).toBe(1800);
    });

    /** @scenario "An end rule without quiet minutes clears the idle timeout" */
    it("clears the idle timeout when a patch unticks the quiet minutes", async () => {
      const { app } = harness();
      const monitor = await app.create({
        ...created,
        level: "conversation",
        query: ON_WEB_CONVERSATIONS,
        endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      });

      const patched = await app.patch({
        id: monitor.id,
        projectId: "project-1",
        changes: { endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: null } },
      });

      expect(patched.threadIdleTimeout).toBeNull();
    });

    /** @scenario "An end rule without quiet minutes clears the idle timeout" */
    it("clears the idle timeout when the monitor moves to trace level", async () => {
      const { app } = harness();
      const monitor = await app.create({
        ...created,
        level: "conversation",
        query: ON_WEB_CONVERSATIONS,
        endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      });

      const patched = await app.patch({
        id: monitor.id,
        projectId: "project-1",
        changes: { level: "trace", query: ON_WEB, endRule: null },
      });

      expect(patched.threadIdleTimeout).toBeNull();
    });

    /** @scenario "An end condition is one condition, not a statement tail" */
    it("refuses an end condition that carries a GROUP BY", async () => {
      const { app } = harness();
      const endRule = {
        onEndedAttribute: false,
        alsoEndsWhen: "1 = 1 GROUP BY TraceId",
        quietMinutes: null,
      };

      await expect(
        refusalOf(app.create({ ...created, level: "conversation", endRule })),
      ).resolves.toMatchObject({ issues: ["end_condition_not_single"] });
    });

    /** @scenario "A conversation end rule reads its condition as one more condition" */
    it("plans the end condition on the arriving trace", async () => {
      const { app } = harness();

      const monitor = await app.create({
        ...created,
        level: "conversation",
        query: ON_WEB_CONVERSATIONS,
        endRule: {
          onEndedAttribute: true,
          alsoEndsWhen: "has(Models, 'gpt-6-luna')",
          quietMinutes: null,
        },
      });

      expect(monitor.matchPlan).toMatchObject({
        mode: "conversation_end",
        end: { conditions: [{ kind: "model", runsOn: "arriving_trace" }] },
      });
    });
  });

  describe("when an update leaves the query fields out", () => {
    /** @scenario "A write that leaves the query out keeps it" */
    it("keeps the query and its plan", async () => {
      const { app, repository } = harness();
      const monitor = await app.create({ ...created, query: ON_WEB });

      await app.update({ ...created, id: monitor.id, name: "Renamed", mappings: {} });

      const stored = await repository.findById({ id: monitor.id, projectId: "project-1" });
      expect(stored).toMatchObject({
        name: "Renamed",
        query: ON_WEB,
        matchPlan: { mode: "streaming" },
      });
    });
  });

  describe("when the daily cap of a capped monitor changes", () => {
    /** @scenario "Changing the daily cap clears the capped mark" */
    it("clears the capped mark", async () => {
      const { app, repository } = harness();
      const monitor = await app.create({ ...created, dailyCapUsd: 1 });
      await repository.markCapped({
        id: monitor.id,
        projectId: "project-1",
        revision: fromDate(monitor.updatedAt),
        until: Temporal.Instant.from("2026-12-14T00:00:00Z"),
      });

      await app.update({ ...created, id: monitor.id, mappings: {}, dailyCapUsd: 2 });

      const stored = await repository.findById({ id: monitor.id, projectId: "project-1" });
      expect(stored).toMatchObject({ dailyCapUsd: 2, cappedUntil: null });
    });

    /** @scenario "Changing what judges clears the capped mark" */
    it.each([
      ["clears the mark for another check", { checkType: "langevals/exact_match" }, null],
      ["keeps the mark for a rename", { name: "Renamed" }, new Date("2026-12-14T00:00:00Z")],
    ])("%s", async (_title, change, cappedUntil) => {
      const { app, repository } = harness();
      const monitor = await app.create({ ...created, dailyCapUsd: 1 });
      await repository.markCapped({
        id: monitor.id,
        projectId: "project-1",
        revision: fromDate(monitor.updatedAt),
        until: Temporal.Instant.from("2026-12-14T00:00:00Z"),
      });

      await app.patch({ id: monitor.id, projectId: "project-1", changes: change });

      const stored = await repository.findById({ id: monitor.id, projectId: "project-1" });
      expect(stored?.cappedUntil).toEqual(cappedUntil);
    });
  });

  describe("when the editor describes a draft", () => {
    /** @scenario "A draft query is described without saving it" */
    it("answers the plan, or the issues a save would refuse with", async () => {
      const { app, repository } = harness();

      await expect(
        app.describeQuery({ projectId: "project-1", level: "trace", query: ON_WEB }),
      ).resolves.toMatchObject({ valid: true, matchPlan: { mode: "streaming" } });
      await expect(
        app.describeQuery({ projectId: "project-1", level: "trace", query: `${ON_WEB} LIMIT 10` }),
      ).resolves.toMatchObject({ valid: false, issues: [{ code: "query_has_limit" }] });
      await expect(repository.findAll({ projectId: "project-1" })).resolves.toHaveLength(0);
    });

    /** @scenario "A draft query reading the LLM-readable trace with a literal budget runs on arrival" */
    it("describes the budgeted readable trace as read on the arriving trace", async () => {
      const { app } = harness();

      await expect(
        app.describeQuery({
          projectId: "project-1",
          level: "trace",
          query: READS_TRACE,
        }),
      ).resolves.toMatchObject({
        valid: true,
        matchPlan: {
          mode: "streaming",
          variables: [{ name: "trace", source: "trace_digest" }],
        },
      });
    });
  });

  describe("when the project does not have release_online_evaluations_editor", () => {
    /** @scenario "Without the flag the query fields are neither read nor written" */
    it("hides stored fields and refuses writes that send them", async () => {
      const { app, recoverySwitch } = harness();
      const monitor = await app.create({
        ...created,
        level: "thread",
        query: ON_WEB_CONVERSATIONS,
      });
      recoverySwitch.onlineEvaluationsEditor = false;

      const [read] = await app.listForReaders({ projectId: "project-1" });
      expect(read?.level).toBe("thread");
      expect(read).not.toHaveProperty("query");
      expect(read).not.toHaveProperty("matchPlan");
      await expect(
        app.getForReaders({ id: monitor.id, projectId: "project-1" }),
      ).resolves.not.toHaveProperty("query");
      await expect(refusalOf(app.create({ ...created, query: ON_WEB }))).resolves.toEqual({
        code: "validation_error",
        issues: ["query_fields_unavailable"],
      });
    });

    /** @scenario "A copied monitor answers as the target project reads it" */
    it("answers a copy without the fields when the target project lacks them", async () => {
      const { app, recoverySwitch, repository } = harness();
      const monitor = await app.create({ ...created, query: ON_WEB });
      recoverySwitch.onlineEvaluationsEditor = false;

      const replica = await app.copy({
        monitorId: monitor.id,
        sourceProjectId: "project-1",
        targetProjectId: "project-2",
        actor: { id: "user-1" },
      });

      expect(replica).not.toHaveProperty("query");
      const stored = await repository.findById({ id: replica.id, projectId: "project-2" });
      expect(stored?.query).toBe(ON_WEB);
    });

    /** @scenario "Without the flag a level change leaves the stored query fields alone" */
    it("changes the level without re-planning or refusing on the stored fields", async () => {
      const { app, recoverySwitch, repository } = harness();
      const endRule = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: null };
      const monitor = await app.create({
        ...created,
        level: "conversation",
        query: ON_WEB_CONVERSATIONS,
        endRule,
      });
      recoverySwitch.onlineEvaluationsEditor = false;

      await app.patch({ id: monitor.id, projectId: "project-1", changes: { level: "trace" } });

      const stored = await repository.findById({ id: monitor.id, projectId: "project-1" });
      expect(stored).toMatchObject({
        level: "trace",
        query: ON_WEB_CONVERSATIONS,
        endRule,
        matchPlan: monitor.matchPlan,
      });
    });

    it("still saves a monitor that sends none of them", async () => {
      const { app } = harness({ flag: false });

      await expect(app.create({ ...created, level: "thread" })).resolves.toMatchObject({
        level: "thread",
      });
    });
  });
});
