/** What a public-API save says the automation is about: its query, its filter and their checks. */
import type { LangWatchQLStatementSaver } from "@langwatch/analytics-contract";
import {
  hasActionableTriggerFilters,
  TriggerFilterQueryInvalidError,
  TriggerFiltersRequiredError,
  TriggerKindImmutableError,
  TriggerMonitorMismatchError,
  TriggerQueryConflictError,
  type AutomationRestUpdateInput,
  type CreateTriggerCommand,
  type Trigger,
  type UpdateTriggerCommand,
} from "@langwatch/automation-contract";

import type { AutomationTraceFilterCompiler } from "../app/automation.app.ts";
import { sanitizeFilters } from "../rules/automation-public-api.rules.ts";
import {
  assertQueryStandsAlone,
  normaliseStatedQuery,
} from "../rules/trigger-query-condition.rules.ts";
import { assertValueAlertKeepsACondition } from "../rules/trigger-query-save.rules.ts";
import type { AutomationLogger } from "./automation.service.ts";
import type { TriggerFilterValidationService } from "./trigger-filter-validation.service.ts";
import type { TriggerQueryFlag } from "./trigger-query-flag.service.ts";
import type { TriggerQueryMigrationService } from "./trigger-query-migration.service.ts";
import type { TriggerQueryPlanner, TriggerSwitchOnCheck } from "./trigger-query.service.ts";

export interface AutomationRestConditionCollaborators {
  filterValidation: Pick<TriggerFilterValidationService, "assertWritable">;
  queries: TriggerQueryPlanner;
  traceFilters: AutomationTraceFilterCompiler;
  logger: AutomationLogger;
  /** Translate on write (ADR-258): absent, a save keeps today's columns. */
  queryMigration?: Pick<TriggerQueryMigrationService, "decide">;
  queryFlag?: TriggerQueryFlag;
}

/** The query-born columns an update writes; empty when the save does not touch them. */
export type QueryUpdate = Pick<
  UpdateTriggerCommand,
  "query" | "matchPlan" | "monitorId" | "triggerKind" | "filters" | "filterQuery" | "queryMigration"
>;

/** The columns to write, and the stored query the write must still find, when one was checked. */
export type CheckedQueryUpdate = Readonly<{ columns: QueryUpdate }> & TriggerSwitchOnCheck;

/** The columns translate on write adds to a trace automation's save. */
export type DerivedQuery = Pick<CreateTriggerCommand, "query" | "matchPlan" | "queryMigration">;

type QueryUpdateArgs = {
  projectId: string;
  stored: Trigger;
  input: AutomationRestUpdateInput;
  saver: LangWatchQLStatementSaver;
};

export class AutomationRestConditionService {
  static create(
    collaborators: AutomationRestConditionCollaborators,
  ): AutomationRestConditionService {
    return new AutomationRestConditionService(collaborators);
  }

  private constructor(private readonly deps: AutomationRestConditionCollaborators) {}

  /**
   * The statement an old condition proves equal to, when the project's flag is on (ADR-258).
   * Empty when off or when deciding fails, so the save keeps today's columns.
   */
  async translateConditionToQuery(input: {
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

  /** The query columns an update writes, and the stored query it switches on, once checked. */
  async queryUpdate(update: QueryUpdateArgs): Promise<CheckedQueryUpdate> {
    const { projectId, stored, saver } = update;
    const columns = await this.queryColumns(update);
    // A query this save plans was checked for the saver; a stored one is not yet.
    if (update.input.active !== true || columns.query !== undefined) return { columns };
    const triggerId = stored.id;
    const check = await this.deps.queries.assertMaySwitchOn({ projectId, triggerId, saver });
    return { columns, ...check };
  }

  /**
   * A new query is planned again; null clears it, which a trace automation survives only with a
   * filter left; a stated filter replaces the query.
   */
  private async queryColumns({
    projectId,
    stored,
    input,
    saver,
  }: QueryUpdateArgs): Promise<QueryUpdate> {
    const query = normaliseStatedQuery(input.query);
    if (query) return this.plannedQueryUpdate({ projectId, stored, input, query, saver });
    if (input.monitorId !== undefined && input.monitorId !== null) {
      throw new TriggerMonitorMismatchError();
    }
    const cleared = { query: null, matchPlan: null, monitorId: null, queryMigration: null };
    const statesFilter =
      (input.filterQuery ?? "").trim() !== "" ||
      (input.filters !== undefined && hasActionableTriggerFilters(input.filters));
    if (query === null || statesFilter) assertValueAlertKeepsACondition(stored);
    if (query === null) return cleared;
    // `monitorId: null` unlinks the follow-up alone; the query and its plan stay.
    const unlinked = input.monitorId === null ? { monitorId: null } : {};
    if (input.filterQuery === undefined && input.filters === undefined) return unlinked;
    const derived = await this.derivedUpdate({ projectId, stored, input });
    if (derived) return { ...derived, monitorId: null };
    const migrated = stored.queryMigration?.status === "adopted";
    if (migrated || (statesFilter && (stored.query ?? null) !== null)) return cleared;
    return unlinked;
  }

  /** An update that states a query: planned again, and the whole condition from now on. */
  private async plannedQueryUpdate({
    projectId,
    stored,
    input,
    query,
    saver,
  }: {
    projectId: string;
    stored: Trigger;
    input: AutomationRestUpdateInput;
    query: string;
    saver: LangWatchQLStatementSaver;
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
      saver,
      triggerId: stored.id,
    });
    // A graph alert keeps its graph for the flag-off path; only a value query can stand in for it.
    if (stored.customGraphId !== null && planned.matchPlan.shape !== "value") {
      throw new TriggerQueryConflictError({ field: "customGraphId" });
    }
    // The query's shape decides the kind, and a kind is fixed once the automation exists.
    if (planned.triggerKind !== stored.triggerKind) {
      throw new TriggerKindImmutableError(stored.triggerKind.toLowerCase());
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
        ? this.normaliseFilterQuery({ filterQuery: input.filterQuery, projectId })
        : stored.filterQuery;
    const filters = input.filters !== undefined ? sanitizeFilters(input.filters) : stored.filters;
    const statesFilter = (filterQuery ?? "").trim() !== "" || hasActionableTriggerFilters(filters);
    if (authored && !statesFilter) return undefined;
    return this.translateConditionToQuery({ projectId, filterQuery, filters });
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
    if (clearsQuery) assertValueAlertKeepsACondition(stored);
    if (input.filterQuery === undefined && input.filters === undefined && !clearsQuery) return {};
    const query =
      input.filterQuery !== undefined
        ? this.normaliseFilterQuery({ filterQuery: input.filterQuery, projectId })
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
   * The trace query, trimmed and dry-run through the compiler, so an unreadable
   * one is refused at the save rather than matching nothing at dispatch. The
   * compiler's account can name internal columns, so it goes to the log.
   */
  normaliseFilterQuery({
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
