import type { AnalyticsApi } from "@langwatch/analytics-contract";
import {
  deriveTriggerMatchPlan,
  hasActionableTriggerFilters,
  type Trigger,
  type TriggerMatchPlan,
  type TriggerQueryMigration,
  type TriggerQueryMigrationReason,
} from "@langwatch/automation-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import { z } from "zod";

import type { AutomationClock } from "../repositories/automation.repositories.ts";
import type { TriggerRepository } from "../repositories/trigger.repository.ts";
import {
  notAdopted,
  queryMigrationIsSettled,
  queryMigrationOf,
  traceRowsStatement,
  type TriggerOldCondition,
  type TriggerQueryConversion,
} from "../rules/trigger-query-migration.rules.ts";

/** How many triggers one page reads. */
const TRIGGER_PAGE_LIMIT = 200;

/** How many kept-back triggers the step report lists for Ops; each row holds its own decision. */
const LISTED_LIMIT = 500;

const listedSchema = z.object({
  projectId: z.string(),
  triggerId: z.string(),
  reason: z.string(),
  field: z.string().nullable(),
});

/** Where a migration resumes and what it has decided so far: the step's report in Ops. */
export const triggerQueryMigrationCheckpointSchema = z.object({
  after: z.string(),
  adopted: z.number().int().nonnegative(),
  notAdopted: z.number().int().nonnegative(),
  settled: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  byReason: z.record(z.string(), z.number().int().nonnegative()),
  /** The triggers kept on their old path, with the reason, up to `LISTED_LIMIT`. */
  keptOnOldPath: z.array(listedSchema),
});
export type TriggerQueryMigrationCheckpoint = z.infer<typeof triggerQueryMigrationCheckpointSchema>;
export type TriggerQueryMigrationCounts = Omit<TriggerQueryMigrationCheckpoint, "after">;

/** What one decision writes: the statement and plan (null when kept back), and the decision. */
export type TriggerQueryMigrationDecision = Readonly<{
  query: string | null;
  matchPlan: TriggerMatchPlan | null;
  queryMigration: TriggerQueryMigration;
}>;

/** A graph alert's series as a value statement; lane-neutral so the converter can grow apart. */
export interface TriggerGraphAlertConverter {
  convert(input: { trigger: Trigger }): Promise<TriggerQueryConversion>;
}

type MigrationDeps = Readonly<{
  traces: Pick<
    TraceApi,
    | "classifyQuery"
    | "compileLangWatchQLTraceConditions"
    | "sameTraceFilterTree"
    | "translateLegacyFiltersToQuery"
  >;
  analytics: Pick<AnalyticsApi, "describeLangWatchQLStatement">;
  triggers: Pick<TriggerRepository, "findQueryMigrationPage" | "recordQueryMigration">;
  clock: AutomationClock;
  graphAlerts?: TriggerGraphAlertConverter;
}>;

/**
 * Moves old trigger conditions onto statements, adopting one only when it proves equal: the
 * plan runs fully in memory and the filter it derives parses to the original (ADR-258). The
 * write path and the background step share `convert`. Spec: trigger-query-migration.feature.
 */
export class TriggerQueryMigrationService {
  static create(deps: MigrationDeps): TriggerQueryMigrationService {
    return new TriggerQueryMigrationService(deps);
  }

  private constructor(private readonly deps: MigrationDeps) {}

  /** The old condition as a statement when proven equal, else the reason it stays. */
  async convert(input: {
    projectId: string;
    condition: TriggerOldCondition;
  }): Promise<TriggerQueryConversion> {
    const original = this.originalFilter(input.condition);
    if (typeof original !== "string") return original;
    const classified = this.deps.traces.classifyQuery({ query: original });
    if (classified.spans) return notAdopted("span_fields");
    const compiled = this.deps.traces.compileLangWatchQLTraceConditions({ filter: original });
    if (compiled.kind === "empty") return notAdopted("no_condition");
    if (compiled.kind === "unsupported") return notAdopted("unsupported_field", compiled.field);
    if (compiled.kind === "refused") return notAdopted("refused_filter", compiled.field || null);
    const query = traceRowsStatement(compiled.conditions);
    const description = await this.deps.analytics.describeLangWatchQLStatement({
      projectId: input.projectId,
      sql: query,
    });
    if (!description.valid) {
      return notAdopted("statement_refused", description.issues[0]?.code ?? null);
    }
    const derived = deriveTriggerMatchPlan(description);
    if (!derived.ok) return notAdopted("statement_refused", derived.refusal.reason);
    const { plan } = derived;
    if (plan.shape !== "rows" || plan.needsClickHouse) return notAdopted("needs_clickhouse");
    const derivedFilter = plan.traceFilter;
    if (derivedFilter === null) return notAdopted("no_round_trip");
    if (!this.deps.traces.sameTraceFilterTree({ left: original, right: derivedFilter })) {
      return notAdopted("no_round_trip");
    }
    return { status: "adopted", query, matchPlan: plan };
  }

  /** What a save writes for an old condition: the statement when proven, and the decision. */
  async decide(input: {
    projectId: string;
    condition: TriggerOldCondition;
  }): Promise<TriggerQueryMigrationDecision> {
    const conversion = await this.convert(input);
    const adopted = conversion.status === "adopted";
    return {
      query: adopted ? conversion.query : null,
      matchPlan: adopted ? conversion.matchPlan : null,
      queryMigration: queryMigrationOf({
        conversion,
        condition: input.condition,
        checkedAt: this.deps.clock.now().epochMilliseconds,
      }),
    };
  }

  /** The filter the old path ran: the filter query, or the legacy document translated. */
  private originalFilter(condition: TriggerOldCondition): string | TriggerQueryConversion {
    const filterQuery = (condition.filterQuery ?? "").trim();
    const hasFilters = hasActionableTriggerFilters({ ...condition.filters });
    if (filterQuery !== "" && hasFilters) return notAdopted("both_conditions");
    if (filterQuery !== "") return filterQuery;
    if (!hasFilters) return notAdopted("no_condition");
    const translated = this.deps.traces.translateLegacyFiltersToQuery({
      filters: condition.filters,
    });
    if (translated.kind === "unsupported") return notAdopted("legacy_field", translated.field);
    if (translated.kind === "empty") return notAdopted("no_condition");
    return translated.query;
  }

  /** One trigger's decision, a graph alert through its own converter. */
  private convertTrigger(trigger: Trigger): Promise<TriggerQueryConversion> {
    if (trigger.customGraphId !== null) {
      const graphAlerts = this.deps.graphAlerts;
      return graphAlerts
        ? graphAlerts.convert({ trigger })
        : Promise.resolve(notAdopted("graph_alert"));
    }
    return this.convert({ projectId: trigger.projectId, condition: trigger });
  }

  /**
   * Every undecided trigger, a page at a time after `from`. A trigger decided on its current
   * condition is left alone, so a second run changes nothing; a dry run writes nothing.
   */
  async migrate({
    from,
    dryRun,
    signal,
    onPage,
  }: {
    from?: TriggerQueryMigrationCheckpoint;
    dryRun: boolean;
    signal?: AbortSignal;
    onPage?: (checkpoint: TriggerQueryMigrationCheckpoint) => Promise<void>;
  }): Promise<TriggerQueryMigrationCounts> {
    const counts: TriggerQueryMigrationCounts = {
      adopted: from?.adopted ?? 0,
      notAdopted: from?.notAdopted ?? 0,
      settled: from?.settled ?? 0,
      changed: from?.changed ?? 0,
      byReason: { ...from?.byReason },
      keptOnOldPath: [...(from?.keptOnOldPath ?? [])],
    };
    let after = from?.after;
    let more = true;
    while (more) {
      signal?.throwIfAborted();
      const page = await this.deps.triggers.findQueryMigrationPage({
        after,
        limit: TRIGGER_PAGE_LIMIT,
      });
      for (const trigger of page) await this.migrateOne({ trigger, dryRun, counts });
      const last = page.at(-1);
      if (last !== undefined && !dryRun) await onPage?.({ after: last.id, ...counts });
      more = last !== undefined && page.length === TRIGGER_PAGE_LIMIT;
      after = last?.id;
    }
    return counts;
  }

  private async migrateOne({
    trigger,
    dryRun,
    counts,
  }: {
    trigger: Trigger;
    dryRun: boolean;
    counts: TriggerQueryMigrationCounts;
  }): Promise<void> {
    if (queryMigrationIsSettled(trigger)) {
      counts.settled += 1;
      return;
    }
    const conversion = await this.convertTrigger(trigger);
    const written =
      dryRun ||
      (await this.deps.triggers.recordQueryMigration({
        triggerId: trigger.id,
        projectId: trigger.projectId,
        expected: {
          filterQuery: trigger.filterQuery,
          filters: trigger.filters,
          query: trigger.query ?? null,
        },
        write: {
          query: conversion.status === "adopted" ? conversion.query : null,
          matchPlan: conversion.status === "adopted" ? conversion.matchPlan : null,
          queryMigration: queryMigrationOf({
            conversion,
            condition: trigger,
            checkedAt: this.deps.clock.now().epochMilliseconds,
          }),
        },
      }));
    if (!written) {
      counts.changed += 1;
      return;
    }
    if (conversion.status === "adopted") {
      counts.adopted += 1;
      return;
    }
    this.countKept({ trigger, reason: conversion.reason, field: conversion.field, counts });
  }

  private countKept(input: {
    trigger: Trigger;
    reason: TriggerQueryMigrationReason;
    field: string | null;
    counts: TriggerQueryMigrationCounts;
  }): void {
    const { trigger, reason, field, counts } = input;
    counts.notAdopted += 1;
    counts.byReason[reason] = (counts.byReason[reason] ?? 0) + 1;
    if (counts.keptOnOldPath.length >= LISTED_LIMIT) return;
    counts.keptOnOldPath.push({
      projectId: trigger.projectId,
      triggerId: trigger.id,
      reason,
      field,
    });
  }
}
