/**
 * A follow-up actions rig: the drawer's save, the set service and the query planner over the
 * memory trigger repository, with LangWatchQL descriptions for one statement family per monitor.
 */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLStatementDescription,
} from "@langwatch/analytics-contract";
import type { CreateTriggerCommand, Trigger } from "@langwatch/automation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { WEBHOOK_HEADER_VALUE_KEPT } from "@langwatch/webhook-contract";

import { SilentLogger } from "../../../__tests__/fixtures/graph-activity.fixture.ts";
import {
  createTestSlackConnections,
  createTestSlackDestinations,
  NOTHING_HELD,
} from "../../../__tests__/testing.ts";
import { MemoryAutomationStore } from "../../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../../repositories/memory/memory.trigger.repository.ts";
import { AutomationAuthoringService } from "../../automation-authoring.service.ts";
import { AutomationFollowUpActionsService } from "../../automation-follow-up-actions.service.ts";
import { AutomationRulesService } from "../../automation-rules.service.ts";
import { AutomationUpsertService } from "../../automation-upsert.service.ts";
import type { AutomationService } from "../../automation.service.ts";
import { TriggerQueryService } from "../../trigger-query.service.ts";

export const PROJECT = "project-1";

/** Failing results of the evaluation: one notification per row. */
export const rowsQuery = (monitorId: string): string =>
  `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${monitorId}' AND Passed = 0`;

/** The pass rate of the evaluation over the window, with its count. */
export const valueQuery = (monitorId: string): string =>
  "SELECT countIf(Passed = 1) / count() AS value, count() AS n FROM evaluations " +
  `WHERE EvaluatorId = '${monitorId}' AND Passed IS NOT NULL ` +
  "AND ScheduledAt >= {dashboard_context_period_start:DateTime64}";

export const LIMIT_QUERY = "SELECT TraceId FROM evaluations WHERE Passed = 0 LIMIT 10";
export const BROKEN_QUERY = "SELECT TraceId FROM evaluations WHERE";
export const UNCONDITIONED_TRACES_QUERY = "SELECT TraceId FROM traces";

export const PASS_RATE_RULE = { operator: "lt", threshold: 0.9, timePeriod: 60 } as const;

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const equals = (name: string, value: string | number): LangWatchQLCondition => ({
  text: `${name} = ${typeof value === "string" ? `'${value}'` : value}`,
  expression: {
    kind: "call",
    name: "equals",
    arguments: [column(name), { kind: "literal", value }],
  },
});
const inPeriod: LangWatchQLCondition = {
  text: "ScheduledAt >= {dashboard_context_period_start:DateTime64}",
  expression: {
    kind: "call",
    name: "greaterOrEquals",
    arguments: [
      column("ScheduledAt"),
      { kind: "parameter", name: "dashboard_context_period_start", type: "DateTime64" },
    ],
  },
};

const ROWS_SHAPE = /^SELECT TraceId FROM evaluations WHERE EvaluatorId = '([^']+)' AND Passed = 0$/;
const VALUE_SHAPE = /EvaluatorId = '([^']+)' AND Passed IS NOT NULL AND ScheduledAt/;

/** What the analytics parser says of the rig's statements. */
export const describeStatement: AnalyticsApi["describeLangWatchQLStatement"] = async ({
  sql,
}): Promise<LangWatchQLStatementDescription> => {
  const rows = ROWS_SHAPE.exec(sql);
  if (rows?.[1]) {
    return {
      valid: true,
      view: "evaluations",
      conditions: [equals("EvaluatorId", rows[1]), equals("Passed", 0)],
      selections: [{ text: "TraceId", alias: null, appFunction: null }],
      parameters: [],
      hasLimit: false,
    };
  }
  const value = VALUE_SHAPE.exec(sql);
  if (value?.[1]) {
    return {
      valid: true,
      view: "evaluations",
      conditions: [equals("EvaluatorId", value[1]), inPeriod],
      selections: [
        { text: "countIf(Passed = 1) / count() AS value", alias: "value", appFunction: null },
        { text: "count() AS n", alias: "n", appFunction: null },
      ],
      parameters: [{ name: "dashboard_context_period_start", type: "DateTime64" }],
      hasLimit: false,
    };
  }
  if (sql === UNCONDITIONED_TRACES_QUERY) {
    return {
      valid: true,
      view: "traces",
      conditions: [],
      selections: [{ text: "TraceId", alias: null, appFunction: null }],
      parameters: [],
      hasLimit: false,
    };
  }
  if (sql === LIMIT_QUERY) {
    return {
      valid: true,
      view: "evaluations",
      conditions: [equals("Passed", 0)],
      selections: [{ text: "TraceId", alias: null, appFunction: null }],
      parameters: [],
      hasLimit: true,
    };
  }
  return {
    valid: false,
    issues: [{ code: "SYNTAX_ERROR", message: "unexpected end", at: { line: 1, column: 38 } }],
  };
};

/** The rig: everything reads and writes the one memory trigger table. */
export function followUpRig({
  refusingProjects = [],
  monitorIds = ["mon-1", "mon-2", "mon-9"],
  failsDelete = false,
  refusedSaver,
}: {
  /** Projects where analytics hides cost from everyone, so no statement plans there. */
  refusingProjects?: string[];
  monitorIds?: string[];
  failsDelete?: boolean;
  /** The member analytics hides cost from; every statement of the rig reads it for them. */
  refusedSaver?: string;
} = {}) {
  const store = MemoryAutomationStore.create();
  const triggers = MemoryTriggerRepository.create(store);
  const softDeleted: string[] = [];
  const toggled: { triggerId: string; active: boolean }[] = [];
  const automation = createApiFixture<AutomationService>({
    create: ({ actorId: _actorId, ...command }) => triggers.create(command),
    update: async (command) => {
      if (command.active !== undefined) {
        toggled.push({ triggerId: command.id, active: command.active });
      }
      return triggers.update(command);
    },
    findById: (input) => triggers.findById(input),
    findByCustomGraphId: async () => null,
    softDeleteById: async ({ triggerId, projectId }) => {
      if (failsDelete) throw new Error("the delete did not land");
      softDeleted.push(triggerId);
      return triggers.update({ id: triggerId, projectId, active: false, deleted: true });
    },
    removeReportSchedule: async () => undefined,
    syncReportSchedule: async () => undefined,
    invalidate: async () => undefined,
    validateTemplateDraft: () => undefined,
  });
  const queries = TriggerQueryService.create({
    analytics: createApiFixture<AnalyticsApi>({
      describeLangWatchQLStatement: async (input) => {
        const { projectId, saver } = input;
        const isSaverRefused =
          !!refusedSaver && !!saver && "userId" in saver && saver.userId === refusedSaver;
        if (!isSaverRefused && !refusingProjects.includes(projectId)) {
          return describeStatement(input);
        }
        const issue = { code: "GATED_COLUMN", message: "column TotalCost is hidden" };
        return { valid: false, issues: [issue] };
      },
    }),
    monitors: createApiFixture<MonitorApi>({
      findById: async ({ id }) => (monitorIds.includes(id) ? ({ id } as never) : undefined),
    }),
    triggers,
  });
  const slackConnections = createTestSlackConnections();
  const collaborators = {
    automation,
    rules: AutomationRulesService.create({
      automation,
      projects: createApiFixture<ProjectApi>({
        findSummaryById: async () => ({ name: "Test", slug: "test" }),
      }),
    }),
    monitors: createApiFixture<MonitorApi>({ getAllByIds: async () => [] }),
    monitorGate: { classify: async () => new Map() },
    providers: {
      actionParamsSchemaFor: () => ({
        safeParse: (data: unknown) => ({ success: true as const, data }),
      }),
      // Kept header values resolve from the saved row, as the webhook provider's hook does.
      persistActionParamsFor: async (
        _action: unknown,
        args: { incoming: unknown; loadExisting: () => Promise<unknown> },
      ) => withKeptHeaders({ incoming: args.incoming, existing: await args.loadExisting() }),
      // The rig's one secret: a stored signing secret never reads back.
      redactActionParamsFor: (_action: unknown, params: unknown) => {
        const { signingSecret: _secret, ...rest } = params as Record<string, unknown>;
        return rest;
      },
      decryptWebhookHeaders: () => ({}),
      decryptWebhookSigningSecrets: () => [],
    },
    holds: NOTHING_HELD,
    slackChannels: { list: async () => ({ channels: [], error: null, gaps: [] }) },
    slackDestinations: createTestSlackDestinations(),
    slackConnections,
    traceFilters: { assertCompiles: () => undefined },
    limits: { count: async () => ({ allowed: true, resetAt: 0 }) },
    filterValidation: { assertWritable: async () => undefined },
    logger: new SilentLogger(),
    queries,
  } as Parameters<typeof AutomationAuthoringService.create>[0];
  const authoring = AutomationAuthoringService.create(collaborators);
  const followUps = AutomationFollowUpActionsService.create({
    triggers,
    upserts: AutomationUpsertService.create(collaborators),
    authoring,
    automation,
    queries,
    logger: new SilentLogger(),
  });

  /** A stored trigger, written straight to the table. */
  const seed = (command: Partial<CreateTriggerCommand> & { id: string }): Promise<Trigger> =>
    triggers.create({
      projectId: PROJECT,
      name: command.id,
      action: "SEND_EMAIL",
      actionParams: { members: ["a@example.com"] },
      ...command,
    });

  return {
    store,
    triggers,
    authoring,
    followUps,
    queries,
    softDeleted,
    toggled,
    seed,
    slackConnections,
  };
}

/** A follow-up action as stored: a rows query on `monitorId`, created at `minute`. */
export function followUpOf({
  id,
  monitorId,
  minute,
  projectId = PROJECT,
  action = "SEND_EMAIL",
  actionParams = { members: ["a@example.com"] },
}: {
  id: string;
  monitorId: string;
  minute: number;
  projectId?: string;
  action?: Trigger["action"];
  actionParams?: Record<string, unknown>;
}): Partial<CreateTriggerCommand> & { id: string } & { createdAt: Date } {
  return {
    id,
    projectId,
    action,
    actionParams,
    query: rowsQuery(monitorId),
    monitorId,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, minute)),
  };
}

function withKeptHeaders({ incoming, existing }: { incoming: unknown; existing: unknown }) {
  const params = incoming as { headers?: Record<string, string> };
  if (!params.headers) return incoming;
  const saved = (existing as { headers?: Record<string, string> } | undefined)?.headers ?? {};
  const headers = Object.fromEntries(
    Object.entries(params.headers).map(([name, value]) => [
      name,
      value === WEBHOOK_HEADER_VALUE_KEPT ? saved[name] : value,
    ]),
  );
  return { ...params, headers };
}
