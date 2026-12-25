import {
  matchesTriggerEvaluationRow,
  type TriggerMatchPlan,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import {
  type EvaluationApi,
  type EvaluationRunData,
  isAuditEvaluationOrigin,
} from "@langwatch/evaluation-contract";
import type { TraceApi, TraceSummaryData } from "@langwatch/trace-contract";

import type {
  AutomationSettlementEvaluationRepository,
  AutomationSettlementTraceRepository,
} from "../../../repositories/automation-settlement-read.repository.ts";
import { triggerEvaluationRowOfRun } from "../../../rules/trigger-evaluation-row.rules.ts";
import { triggerMatchPathFor } from "../../../rules/trigger-match-path.rules.ts";
import { triggerQueryDigest } from "../../../rules/trigger-settlement.rules.ts";
import type { TriggerQueryFlag } from "../../../services/trigger-query-flag.service.ts";

const EVENT_FILTER_FIELDS = new Set([
  "events.event_type",
  "events.metrics.key",
  "events.metrics.value",
  "events.event_details.key",
]);

function hasEventFilters(filters: Record<string, unknown>): boolean {
  return Object.keys(filters).some((field) => EVENT_FILTER_FIELDS.has(field));
}

function splitFilters(filters: Record<string, unknown>): {
  trace: Record<string, unknown>;
  evaluation: Record<string, unknown>;
} {
  const trace: Record<string, unknown> = {};
  const evaluation: Record<string, unknown> = {};

  for (const [field, value] of Object.entries(filters)) {
    if (field.startsWith("evaluations.")) {
      evaluation[field] = value;
    } else {
      trace[field] = value;
    }
  }

  return { trace, evaluation };
}

/** The trace owner's in-memory query and legacy-filter matchers. */
export type AutomationSettlementTraceFilters = Pick<
  TraceApi,
  "matchesFilterQuery" | "matchesTraceFilters"
>;

/** The evaluation owner's half of a trigger's legacy filters. */
export type AutomationSettlementEvaluationFilters = Pick<EvaluationApi, "matchesEvaluationFilters">;

/** Dispatch-time recheck against the settled trace; it cannot choose delivery,
 * claims, caps or retries. */
export interface AutomationSettlementMatchConfirmation {
  confirms(input: {
    trigger: TriggerSummary;
    projectId: string;
    traceId: string;
    foldState: TraceSummaryData;
    /** Set when the micro-batch matched the trace in ClickHouse. */
    confirmedBy?: "microbatch";
    /** Digest of the query the match was checked against; absent on matches recorded before. */
    checkedQuery?: string;
  }): Promise<boolean>;
}

/** The span read a plan's trace filter needs when it names span fields. */
export type AutomationSettlementTraceSpans = Pick<TraceApi, "getEvaluationMatchSpans">;

type AutomationSettlementMatchConfirmationInput = Readonly<{
  evaluations: AutomationSettlementEvaluationRepository;
  traces: AutomationSettlementTraceRepository;
  traceFilters: AutomationSettlementTraceFilters;
  evaluationFilters: AutomationSettlementEvaluationFilters;
  spans: AutomationSettlementTraceSpans;
  queryFlag: TriggerQueryFlag;
}>;

/** Confirms a recorded match against its settled trace state before delivery.
 * The service owns conditional reads and fail-closed sequencing; each data
 * owner's Api owns the matching over its own data. */
export class AutomationSettlementMatchConfirmationService implements AutomationSettlementMatchConfirmation {
  private readonly evaluations: AutomationSettlementEvaluationRepository;
  private readonly traces: AutomationSettlementTraceRepository;
  private readonly traceFilters: AutomationSettlementTraceFilters;
  private readonly evaluationFilters: AutomationSettlementEvaluationFilters;
  private readonly spans: AutomationSettlementTraceSpans;
  private readonly queryFlag: TriggerQueryFlag;

  private constructor(input: AutomationSettlementMatchConfirmationInput) {
    this.evaluations = input.evaluations;
    this.traces = input.traces;
    this.traceFilters = input.traceFilters;
    this.evaluationFilters = input.evaluationFilters;
    this.spans = input.spans;
    this.queryFlag = input.queryFlag;
  }

  static create(
    input: AutomationSettlementMatchConfirmationInput,
  ): AutomationSettlementMatchConfirmationService {
    return new AutomationSettlementMatchConfirmationService(input);
  }

  async confirms(input: {
    trigger: TriggerSummary;
    projectId: string;
    traceId: string;
    foldState: TraceSummaryData;
    confirmedBy?: "microbatch";
    checkedQuery?: string;
  }): Promise<boolean> {
    const query = input.trigger.query ?? null;
    const queryFlagOn = query !== null && (await this.queryFlag.isOn(input.projectId));
    const path = triggerMatchPathFor({ trigger: input.trigger, queryFlagOn });
    if (path.kind === "skip") return false;
    const isStale =
      input.checkedQuery !== undefined &&
      (query === null || input.checkedQuery !== triggerQueryDigest(query));
    // A micro-batch plan is only checked in ClickHouse: a match its pass recorded for this query
    // holds, any other match of it cannot be confirmed in memory.
    if (path.kind === "microbatch") return input.confirmedBy === "microbatch" && !isStale;
    if (path.kind === "plan") return this.confirmPlan({ ...input, plan: path.plan, isStale });
    if (input.trigger.filterQuery !== null) {
      return this.confirmFilterQuery(input);
    }

    return this.confirmLegacyFilters(input);
  }

  /**
   * A plan's trace conditions against the settled trace. Its evaluation-event conditions were
   * checked when the match was recorded, unless the query changed since: then a stored result of
   * the trace must pass them. No trace condition confirms at once.
   */
  private async confirmPlan(input: {
    plan: TriggerMatchPlan;
    projectId: string;
    traceId: string;
    foldState: TraceSummaryData;
    isStale: boolean;
  }): Promise<boolean> {
    if (input.isStale && input.plan.subject === "evaluations") {
      const runs = await this.findResults(input);
      const plan = input.plan;
      const passes = runs.some((run) =>
        matchesTriggerEvaluationRow({ plan, row: triggerEvaluationRowOfRun(run) }),
      );
      if (!passes) return false;
    }
    const query = input.plan.traceFilter;
    if (query === null) return true;
    const needs = this.traces.classifyQuery({ query });
    const [evaluations, events, spans] = await Promise.all([
      needs.evaluations ? this.findResults(input) : null,
      needs.events ? this.deriveEvents(input) : null,
      needs.spans
        ? this.spans
            .getEvaluationMatchSpans({
              tenantId: input.projectId,
              traceId: input.traceId,
              occurredAtMs: input.foldState.occurredAt,
            })
            .then((read) => (read.complete ? read.spans : null))
        : null,
    ]);

    return this.traceFilters.matchesFilterQuery({
      query,
      foldState: input.foldState,
      evaluations,
      events,
      spans,
    });
  }

  private async confirmFilterQuery(input: {
    trigger: TriggerSummary;
    projectId: string;
    traceId: string;
    foldState: TraceSummaryData;
  }): Promise<boolean> {
    const query = input.trigger.filterQuery;
    if (query === null) {
      return false;
    }

    const needs = this.traces.classifyQuery({ query });
    const evaluations = needs.evaluations ? await this.findResults(input) : null;
    const events = needs.events ? await this.deriveEvents(input) : null;

    return this.traceFilters.matchesFilterQuery({
      query,
      foldState: input.foldState,
      evaluations,
      events,
    });
  }

  private async confirmLegacyFilters(input: {
    trigger: TriggerSummary;
    projectId: string;
    traceId: string;
    foldState: TraceSummaryData;
  }): Promise<boolean> {
    const { trace, evaluation } = splitFilters(input.trigger.filters);
    const events = hasEventFilters(trace) ? await this.deriveEvents(input) : null;

    if (
      Object.keys(trace).length > 0 &&
      !this.traceFilters.matchesTraceFilters({
        filters: trace,
        foldState: input.foldState,
        events,
      })
    ) {
      return false;
    }

    if (Object.keys(evaluation).length === 0) {
      return true;
    }

    const evaluations = await this.findResults(input);

    return this.evaluationFilters.matchesEvaluationFilters({
      filters: evaluation,
      evaluations,
    });
  }

  /** The trace's results a match may rest on: an audit's second opinion confirms none. */
  private async findResults(input: {
    projectId: string;
    traceId: string;
  }): Promise<EvaluationRunData[]> {
    const runs = await this.evaluations.findRunsByTraceId({
      tenantId: input.projectId,
      traceId: input.traceId,
    });
    return runs.filter((run) => !isAuditEvaluationOrigin(run.origin));
  }

  private deriveEvents(input: { projectId: string; traceId: string; foldState: TraceSummaryData }) {
    return this.traces.deriveEvents({
      projectId: input.projectId,
      traceId: input.traceId,
      occurredAtMs: input.foldState.occurredAt,
      foldVersion: input.foldState.spanCount,
    });
  }
}
