/** The columns a public-API create or update writes, each refused before any secret persists. */
import {
  buildGraphAlertTriggerData,
  buildReportTriggerData,
  GraphAlertIncompleteError,
  GraphNotFoundError,
  hasActionableTriggerFilters,
  ReportIncompleteError,
  TriggerAction,
  TriggerFilterQueryInvalidError,
  TriggerFiltersRequiredError,
  TriggerMonitorMismatchError,
  TriggerQueryConflictError,
  TriggerValueAlertRuleError,
  parseValueAlertRule,
  type AutomationRestCreateInput,
  type AutomationRestUpdateInput,
  type CreateTriggerCommand,
  type GraphAlertActionParams,
  type Trigger,
  type TriggerAction as TriggerActionValue,
  type TriggerKind,
  type TriggerMatchPlan,
  type UpdateTriggerCommand,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import { z } from "zod";

import type {
  AutomationProviderSecrets,
  AutomationTraceFilterCompiler,
} from "../app/automation.app.ts";
import type { AutomationSlackConnectionService } from "../features/slack/services/automation-slack-connection.service.ts";
import {
  createdKind,
  findGraphAlertRule,
  findReportRule,
  getNotifyingAction,
  readReportAction,
  sanitizeFilters,
  storedRule,
  templateColumns,
} from "../rules/automation-public-api.rules.ts";
import {
  assertActionParamsFieldsAreThisChannels,
  assertHeaderValuesTravelWithTheirDestination,
  readDeliveryConfiguration,
  resolveCredentialPlaceholders,
  splitStoredRuleFromDelivery,
} from "../rules/trigger-redaction.rules.ts";
import { assertValueAlertAction } from "../rules/value-alert.rules.ts";
import type { AutomationLogger, AutomationService } from "./automation.service.ts";
import type { TriggerFilterValidationService } from "./trigger-filter-validation.service.ts";
import type { TriggerQueryFlag } from "./trigger-query-flag.service.ts";
import type { TriggerQueryMigrationService } from "./trigger-query-migration.service.ts";
import type { TriggerQueryPlanner } from "./trigger-query.service.ts";

const recordSchema = z.record(z.string(), z.unknown());

type RowColumns = Omit<CreateTriggerCommand, "id" | "projectId">;

interface AutomationRestColumnsCollaborators {
  automation: Pick<AutomationService, "customGraphExistsInProject">;
  providers: AutomationProviderSecrets;
  slackConnections: Pick<
    AutomationSlackConnectionService,
    "connectActionParams" | "withKeptLegacySlackSecret"
  >;
  filterValidation: Pick<TriggerFilterValidationService, "assertWritable">;
  queries: TriggerQueryPlanner;
  traceFilters: AutomationTraceFilterCompiler;
  logger: AutomationLogger;
  /** Translate on write (ADR-258): absent, a save keeps today's columns. */
  queryMigration?: Pick<TriggerQueryMigrationService, "decide">;
  queryFlag?: TriggerQueryFlag;
}

/** The query-born columns an update writes; empty when the save does not touch them. */
type QueryUpdate = Pick<
  UpdateTriggerCommand,
  "query" | "matchPlan" | "monitorId" | "triggerKind" | "filters" | "filterQuery" | "queryMigration"
>;

/** The columns translate on write adds to a trace automation's save. */
type DerivedQuery = Pick<CreateTriggerCommand, "query" | "matchPlan" | "queryMigration">;

/** Blank collapses to absent, as a blank filterQuery does. */
function normaliseStatedQuery(query: string | null | undefined): string | null | undefined {
  if (query === undefined || query === null) return query;
  return query.trim() === "" ? null : query;
}

export class AutomationRestColumnsService {
  static create(collaborators: AutomationRestColumnsCollaborators): AutomationRestColumnsService {
    return new AutomationRestColumnsService(collaborators);
  }

  private constructor(private readonly deps: AutomationRestColumnsCollaborators) {}

  /** The row a create writes, shaped by what the automation is about. */
  async createColumns({
    id,
    projectId,
    input,
    actorId,
  }: {
    id: string;
    projectId: string;
    input: AutomationRestCreateInput;
    actorId: string;
  }): Promise<RowColumns> {
    const query = normaliseStatedQuery(input.query);
    if (query) return this.queryColumns({ projectId, input, query, actorId });
    if (input.monitorId !== undefined) throw new TriggerMonitorMismatchError();
    if (input.valueAlert !== undefined) {
      throw new TriggerValueAlertRuleError({ reason: "not_a_value_query" });
    }
    const filterQuery = this.readFilterQuery({ filterQuery: input.filterQuery, projectId });
    const filters = sanitizeFilters(input.filters ?? {});
    const kind = createdKind(input);
    assertActionParamsFieldsAreThisChannels({
      action: input.action,
      actionParams: input.actionParams,
      kind,
    });
    // Every refusal precedes the delivery persisting: a legacy Slack secret becomes a connection.
    const delivery = () =>
      this.persistedDelivery({
        action: input.action,
        incoming: input.actionParams,
        projectId,
        actorId,
        stored: undefined,
      });
    const templates = templateColumns(input.templates);

    if (input.customGraphId) {
      return this.graphAlertColumns({
        id,
        projectId,
        input,
        customGraphId: input.customGraphId,
        delivery,
        templates,
      });
    }
    if (input.report) {
      const action = readReportAction({ action: input.action });
      const built = buildReportTriggerData({
        id,
        name: input.name,
        projectId,
        action,
        actionParams: { ...(await delivery()), ...input.report },
      });
      return {
        name: built.name,
        action: built.action,
        triggerKind: "REPORT",
        filters: recordSchema.parse(built.filters),
        customGraphId: null,
        // A trace-query report sends what its query selects; a graph or dashboard report has none.
        filterQuery: input.report.source.kind === "traceQuery" ? filterQuery : null,
        actionParams: recordSchema.parse(built.actionParams),
        ...templates,
      };
    }

    // A trace automation says which traces it is about; a query supersedes the structured set.
    if (filterQuery === null) {
      if (!hasActionableTriggerFilters(filters)) throw new TriggerFiltersRequiredError();
      await this.deps.filterValidation.assertWritable({ projectId, filters });
    }
    const storedFilters = filterQuery !== null ? {} : filters;
    const derived = await this.derivedQuery({ projectId, filterQuery, filters: storedFilters });
    return {
      name: input.name,
      action: input.action,
      triggerKind: "AUTOMATION",
      alertType: input.alertType ?? null,
      filters: storedFilters,
      filterQuery,
      actionParams: await delivery(),
      ...derived,
      ...templates,
    };
  }

  /**
   * The statement an old condition proves equal to, when the project's flag is on (ADR-258).
   * Empty when off or when deciding fails, so the save keeps today's columns.
   */
  private async derivedQuery(input: {
    projectId: string;
    filterQuery: string | null;
    filters: Record<string, unknown>;
  }): Promise<DerivedQuery | undefined> {
    const { queryMigration, queryFlag } = this.deps;
    if (!queryMigration || !queryFlag || !(await queryFlag.isOn(input.projectId))) return undefined;
    try {
      return await queryMigration.decide({
        projectId: input.projectId,
        condition: { filterQuery: input.filterQuery, filters: input.filters },
      });
    } catch (error) {
      this.deps.logger.warn(
        {
          projectId: input.projectId,
          error: error instanceof Error ? error.message : String(error),
        },
        "could not derive a statement from the trigger's filter; kept on the old path",
      );
      return undefined;
    }
  }

  /** A create whose condition is a query: then the whole condition (trigger-query.feature). */
  private async queryColumns({
    projectId,
    input,
    query,
    actorId,
  }: {
    projectId: string;
    input: AutomationRestCreateInput;
    query: string;
    actorId: string;
  }): Promise<RowColumns> {
    assertQueryStandsAlone({
      filterQuery: input.filterQuery,
      filters: input.filters,
      customGraphId: input.customGraphId,
      report: input.report,
    });
    assertActionParamsFieldsAreThisChannels({
      action: input.action,
      actionParams: input.actionParams,
      kind: "AUTOMATION",
    });
    const planned = await this.deps.queries.planFor({
      projectId,
      query,
      monitorId: input.monitorId ?? null,
    });
    const rule = readValueAlertRule({
      isValue: planned.matchPlan.shape === "value",
      action: input.action,
      stated: input.valueAlert,
      stored: undefined,
    });
    const delivery = await this.persistedDelivery({
      action: input.action,
      incoming: input.actionParams,
      projectId,
      actorId,
      stored: undefined,
    });
    return {
      name: input.name,
      action: input.action,
      ...planned,
      alertType: input.alertType ?? null,
      filters: {},
      filterQuery: null,
      actionParams: { ...delivery, ...rule },
      ...templateColumns(input.templates),
    };
  }

  /**
   * The query columns an update writes. A new query is planned again; null clears it, which a
   * trace automation survives only with a filter left; a stated filter replaces the query.
   */
  async queryUpdate({
    projectId,
    stored,
    input,
  }: {
    projectId: string;
    stored: Trigger;
    input: AutomationRestUpdateInput;
  }): Promise<QueryUpdate> {
    const query = normaliseStatedQuery(input.query);
    if (query) return this.plannedQueryUpdate({ projectId, stored, input, query });
    if (input.monitorId !== undefined && input.monitorId !== null) {
      throw new TriggerMonitorMismatchError();
    }
    const cleared = { query: null, matchPlan: null, monitorId: null, queryMigration: null };
    if (query === null) return cleared;
    const touchesFilter = input.filterQuery !== undefined || input.filters !== undefined;
    if (!touchesFilter) return {};
    const derived = await this.derivedUpdate({ projectId, stored, input });
    if (derived) return { ...derived, monitorId: null };
    const statesFilter =
      (input.filterQuery ?? "").trim() !== "" ||
      (input.filters !== undefined && hasActionableTriggerFilters(input.filters));
    const migrated = stored.queryMigration?.status === "adopted";
    if (migrated || (statesFilter && (stored.query ?? null) !== null)) return cleared;
    return {};
  }

  /** An update that states a query: planned again, and the whole condition from now on. */
  private async plannedQueryUpdate({
    projectId,
    stored,
    input,
    query,
  }: {
    projectId: string;
    stored: Trigger;
    input: AutomationRestUpdateInput;
    query: string;
  }): Promise<QueryUpdate> {
    assertQueryStandsAlone({
      filterQuery: input.filterQuery,
      filters: input.filters,
      customGraphId: undefined,
      report: stored.triggerKind === "REPORT" ? true : undefined,
    });
    const monitorId = input.monitorId !== undefined ? input.monitorId : (stored.monitorId ?? null);
    const planned = await this.deps.queries.planFor({
      projectId,
      query,
      monitorId,
      triggerId: stored.id,
    });
    // A graph alert keeps its graph for the flag-off path; only a value query can stand in for it.
    if (stored.customGraphId !== null && planned.matchPlan.shape !== "value") {
      throw new TriggerQueryConflictError({ field: "customGraphId" });
    }
    return { ...planned, filters: {}, filterQuery: null, queryMigration: null };
  }

  /** A trace automation's condition after this save, translated when the flag is on. */
  private async derivedUpdate({
    projectId,
    stored,
    input,
  }: {
    projectId: string;
    stored: Trigger;
    input: AutomationRestUpdateInput;
  }): Promise<DerivedQuery | undefined> {
    if (stored.triggerKind !== "AUTOMATION" || stored.customGraphId !== null) return undefined;
    const authored = (stored.query ?? null) !== null && !stored.queryMigration;
    const filterQuery =
      input.filterQuery !== undefined
        ? this.readFilterQuery({ filterQuery: input.filterQuery, projectId })
        : stored.filterQuery;
    const filters = input.filters !== undefined ? sanitizeFilters(input.filters) : stored.filters;
    const statesFilter = (filterQuery ?? "").trim() !== "" || hasActionableTriggerFilters(filters);
    if (authored && !statesFilter) return undefined;
    return this.derivedQuery({ projectId, filterQuery, filters });
  }

  /** An alert's columns: its rule is refused before its delivery persists. */
  private async graphAlertColumns({
    id,
    projectId,
    input,
    customGraphId,
    delivery,
    templates,
  }: {
    id: string;
    projectId: string;
    input: AutomationRestCreateInput;
    customGraphId: string;
    delivery: () => Promise<Record<string, unknown>>;
    templates: Partial<UpdateTriggerCommand>;
  }): Promise<RowColumns> {
    const rule = await this.readGraphAlert({
      projectId,
      input,
      customGraphId,
    });
    const built = buildGraphAlertTriggerData({
      id,
      name: input.name,
      projectId,
      action: rule.action,
      alertType: rule.alertType,
      customGraphId,
      actionParams: { ...(await delivery()), ...rule.graphAlert },
    });
    return {
      name: built.name,
      action: built.action,
      triggerKind: "ALERT",
      alertType: built.alertType,
      filters: recordSchema.parse(built.filters),
      filterQuery: null,
      customGraphId: built.customGraphId,
      actionParams: recordSchema.parse(built.actionParams),
      ...templates,
    };
  }

  /**
   * What the automation is about, as far as this save states it: judged on the
   * condition it leaves behind, so clearing a query-only automation's query is
   * refused as a create with no condition is. Alerts and reports have none.
   */
  async conditionUpdate({
    projectId,
    stored,
    input,
  }: {
    projectId: string;
    stored: Trigger;
    input: AutomationRestUpdateInput;
  }): Promise<Pick<UpdateTriggerCommand, "filters" | "filterQuery">> {
    if (normaliseStatedQuery(input.query)) return {};
    const clearsQuery = input.query !== undefined;
    if (input.filterQuery === undefined && input.filters === undefined && !clearsQuery) return {};
    const query =
      input.filterQuery !== undefined
        ? this.readFilterQuery({ filterQuery: input.filterQuery, projectId })
        : stored.filterQuery;
    const filters = input.filters !== undefined ? sanitizeFilters(input.filters) : stored.filters;
    const statesFilter = (query ?? "").trim() !== "" || hasActionableTriggerFilters(filters);
    // A statement the migration derived follows the filter; only an authored one stands alone.
    const keepsQuery =
      !clearsQuery &&
      (stored.query ?? null) !== null &&
      stored.queryMigration?.status !== "adopted";
    const keepsACondition = statesFilter || keepsQuery;
    if (stored.triggerKind === "AUTOMATION" && !keepsACondition)
      throw new TriggerFiltersRequiredError();
    if (input.filters !== undefined)
      await this.deps.filterValidation.assertWritable({ projectId, filters });
    return {
      ...(input.filterQuery !== undefined ? { filterQuery: query } : {}),
      ...(input.filters !== undefined ? { filters } : {}),
    };
  }

  /**
   * Delivery and rule share one column, so a save touching either states both
   * and the stored row supplies the half this call did not. Only the rule
   * changing leaves the delivery half exactly as stored, never re-persisted.
   */
  async actionParamsUpdate({
    projectId,
    stored,
    input,
    actorId,
    matchPlan,
  }: {
    projectId: string;
    stored: Trigger;
    input: AutomationRestUpdateInput;
    actorId: string;
    /** The plan this save writes: null clears it, undefined keeps the stored one. */
    matchPlan?: TriggerMatchPlan | null;
  }): Promise<Pick<UpdateTriggerCommand, "actionParams">> {
    const plan = matchPlan === undefined ? stored.matchPlan : matchPlan;
    if (plan?.shape === "value" || input.valueAlert !== undefined) {
      const valueRule = readValueAlertRule({
        isValue: plan?.shape === "value",
        action: stored.action,
        stated: input.valueAlert,
        stored: stored.actionParams,
      });
      if (input.actionParams === undefined) {
        return { actionParams: { ...stored.actionParams, ...valueRule } };
      }
      assertActionParamsFieldsAreThisChannels({
        action: stored.action,
        actionParams: input.actionParams,
        kind: "ALERT",
      });
      const delivery = await this.persistedDelivery({
        action: stored.action,
        incoming: input.actionParams,
        projectId,
        actorId,
        stored: stored.actionParams,
      });
      return { actionParams: { ...delivery, ...valueRule } };
    }
    const statedRule = this.statedRule({ stored, input });
    const rule =
      statedRule === undefined && input.actionParams === undefined
        ? undefined
        : { ...storedRule(stored), ...statedRule };

    if (input.actionParams !== undefined) {
      const kind: TriggerKind = stored.customGraphId !== null ? "ALERT" : stored.triggerKind;
      assertActionParamsFieldsAreThisChannels({
        action: stored.action,
        actionParams: input.actionParams,
        kind,
      });
      const delivery = await this.persistedDelivery({
        action: stored.action,
        incoming: input.actionParams,
        projectId,
        actorId,
        stored: stored.actionParams,
      });
      return { actionParams: { ...rule, ...delivery } };
    }
    if (rule === undefined) return {};
    return { actionParams: { ...stored.actionParams, ...rule } };
  }

  /** The rule half an update states: the incoming one, else the stored. None for a trace one. */
  private statedRule({
    stored,
    input,
  }: {
    stored: Trigger;
    input: AutomationRestUpdateInput;
  }): Record<string, unknown> | undefined {
    const isAlert = stored.customGraphId !== null;
    if (!isAlert && stored.triggerKind !== "REPORT") return undefined;
    const stated = isAlert ? input.graphAlert : input.report;
    if (stated === undefined && input.actionParams === undefined) return undefined;
    if (isAlert) {
      const rule = input.graphAlert ?? findGraphAlertRule(stored);
      if (!rule) {
        throw new GraphAlertIncompleteError({
          field: "graphAlert",
          reason:
            "This alert has no rule to fire by. State the series, the operator, the threshold and the time window.",
        });
      }
      return { ...rule };
    }
    const report = input.report ?? findReportRule(stored);
    if (!report) throw new ReportIncompleteError();
    readReportAction({ action: stored.action });
    return { ...report };
  }

  /**
   * A save's delivery in its at-rest form: Slack pointed at a connection (a
   * kept legacy secret moved into one on an update, ADR-093 §5a), each
   * placeholder resolved to the kept sentinel, then the channel's persist hook.
   */
  private async persistedDelivery({
    action,
    incoming,
    projectId,
    actorId,
    stored,
  }: {
    action: TriggerActionValue;
    incoming: Record<string, unknown>;
    projectId: string;
    actorId: string;
    stored: Record<string, unknown> | undefined;
  }): Promise<Record<string, unknown>> {
    const connected =
      action === TriggerAction.SEND_SLACK_MESSAGE
        ? await this.deps.slackConnections.connectActionParams({
            projectId,
            actorId,
            actionParams:
              stored === undefined
                ? incoming
                : this.deps.slackConnections.withKeptLegacySlackSecret({
                    actionParams: incoming,
                    stored,
                  }),
          })
        : incoming;
    assertHeaderValuesTravelWithTheirDestination({ action, incoming: connected, stored });
    const { delivery } = splitStoredRuleFromDelivery(
      resolveCredentialPlaceholders({ action, incoming: connected }),
    );
    const persisted = await this.deps.providers.persistActionParamsFor(action, {
      incoming: readDeliveryConfiguration({
        schema: this.deps.providers.actionParamsSchemaFor(action),
        delivery,
      }),
      loadExisting: () => Promise.resolve(stored),
    });
    return recordSchema.catch({}).parse(persisted);
  }

  /** A graph alert notifies, has a rule and a severity, and fires on a graph of this project. */
  private async readGraphAlert({
    projectId,
    input,
    customGraphId,
  }: {
    projectId: string;
    input: AutomationRestCreateInput;
    customGraphId: string;
  }): Promise<{
    action: "SEND_EMAIL" | "SEND_SLACK_MESSAGE" | "SEND_WEBHOOK";
    alertType: "CRITICAL" | "WARNING" | "INFO";
    graphAlert: GraphAlertActionParams;
  }> {
    const action = getNotifyingAction(input.action);
    if (!input.graphAlert) {
      throw new GraphAlertIncompleteError({
        field: "graphAlert",
        reason:
          "State the series, the operator, the threshold and the time window this alert fires on.",
      });
    }
    if (!input.alertType) {
      throw new GraphAlertIncompleteError({
        field: "alertType",
        reason: "State the severity this alert fires at.",
      });
    }
    const exists = await this.deps.automation.customGraphExistsInProject({
      customGraphId,
      projectId,
    });
    if (!exists) throw new GraphNotFoundError();
    return { action, alertType: input.alertType, graphAlert: input.graphAlert };
  }

  /**
   * The trace query, trimmed and dry-run through the compiler, so an unreadable
   * one is refused at the save rather than matching nothing at dispatch. The
   * compiler's account can name internal columns, so it goes to the log.
   */
  private readFilterQuery({
    filterQuery,
    projectId,
  }: {
    filterQuery: string | null | undefined;
    projectId: string;
  }): string | null {
    const query = filterQuery?.trim() ?? "";
    if (query === "") return null;
    try {
      this.deps.traceFilters.assertCompiles({ query, projectId });
    } catch (error) {
      this.deps.logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "trace query refused by the filter translator",
      );
      throw new TriggerFilterQueryInvalidError();
    }
    return query;
  }
}

/**
 * The rule a value query fires by: the stated one, else the stored one. A value alert only
 * notifies and always has a rule; anything else refuses a stated rule.
 */
function readValueAlertRule(input: {
  isValue: boolean;
  action: TriggerActionValue;
  stated: ValueAlertRule | undefined;
  stored: Record<string, unknown> | undefined;
}): ValueAlertRule | Record<string, never> {
  if (!input.isValue) {
    if (input.stated !== undefined) {
      throw new TriggerValueAlertRuleError({ reason: "not_a_value_query" });
    }
    return {};
  }
  assertValueAlertAction({ action: input.action });
  const rule = input.stated ?? parseValueAlertRule(input.stored);
  if (!rule) throw new TriggerValueAlertRuleError({ reason: "missing" });
  return rule;
}

/** A query is the whole condition: refuse it beside another one rather than pick a winner. */
function assertQueryStandsAlone(input: {
  filterQuery: string | null | undefined;
  filters: Record<string, unknown> | undefined;
  customGraphId: string | null | undefined;
  report: unknown;
}): void {
  if ((input.filterQuery ?? "").trim() !== "") {
    throw new TriggerQueryConflictError({ field: "filterQuery" });
  }
  if (input.filters !== undefined && hasActionableTriggerFilters(input.filters)) {
    throw new TriggerQueryConflictError({ field: "filters" });
  }
  if (input.customGraphId) throw new TriggerQueryConflictError({ field: "customGraphId" });
  if (input.report) throw new TriggerQueryConflictError({ field: "report" });
}
