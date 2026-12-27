import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  EVALUATOR_ENGINE_MOVE_UNREADABLE_REASONS,
  EVALUATOR_ENGINE_MOVE_WAITING_REASONS,
  type Evaluator,
  type EvaluatorApi,
  type EvaluatorEngineMoveItem,
} from "@langwatch/evaluator-contract";
import {
  classifyMonitorMove,
  needsQueryOnlyMark,
  QUERY_ONLY_PRECONDITION,
  type MonitorMoveItem,
  type MonitorMoveReport,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { fromDate } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { evaluatorTypeOr, monitorParametersOf } from "../rules/monitor-move.rules.ts";
import { moveSwitchesOff } from "../rules/monitor-pii.rules.ts";
import type { MonitorMoveHoldService } from "./monitor-move-hold.service.ts";
import type { MonitorQueryService } from "./monitor-query.service.ts";

type MonitorMoveDeps = Readonly<{
  repository: Pick<MonitorRepository, "findAll" | "findUnreadableQuerySettings" | "recordMove">;
  evaluators: Pick<EvaluatorApi, "moveToEngines" | "findById" | "atLabelOrLatest">;
  queries: Pick<MonitorQueryService, "movedQueryColumns">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  holds: Pick<MonitorMoveHoldService, "holdsOf">;
  privacy: Pick<DataPrivacyApi, "isPiiCheckLeftOn">;
}>;

const logger = createLogger("langwatch:monitor:move");

type ProjectHold = MonitorMoveReport["held"][number]["reason"];

/** `dryRun` holds the move back on a held project too; `reportOnly` is the caller's dry run. */
type ProjectPass = Readonly<{
  projectId: string;
  hold: ProjectHold | null;
  dryRun: boolean;
  reportOnly: boolean;
}>;

/** What the move does to PII detection that is on; `null` where it has nothing to decide. */
type PiiMove = "pii_switched_off" | "pii_left_on" | "unreadable" | null;

/** The query's report with what else the move does to the monitor. */
function reportOf(input: {
  report: MonitorMoveItem["query"];
  marks: boolean;
  pii: Exclude<PiiMove, "unreadable">;
}): MonitorMoveItem["query"] {
  const { report, marks, pii } = input;
  return {
    ...report,
    notes: [...(marks ? (["query_only_marked"] as const) : report.notes), ...(pii ? [pii] : [])],
  };
}

/**
 * Moves an organization's online evaluations onto LangWatch engines and the every-trace or
 * every-conversation query. Switches off PII detection unless its terms leave it on, and touches
 * no other enabled state, mapping, sample or parameter; a second pass is a no-op.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
export class MonitorMoveService {
  static create(deps: MonitorMoveDeps): MonitorMoveService {
    return new MonitorMoveService(deps);
  }

  private constructor(private readonly deps: MonitorMoveDeps) {}

  async moveToQueries(input: {
    organizationId: string;
    dryRun: boolean;
    signal?: AbortSignal;
  }): Promise<MonitorMoveReport & { aborted: boolean }> {
    const { organizationId, dryRun, signal } = input;
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    const held: MonitorMoveReport["held"][number][] = [];
    const items: MonitorMoveItem[] = [];
    for (const projectId of projectIds.toSorted()) {
      if (signal?.aborted) return { held, items, dryRun, aborted: true };
      const holds = await this.deps.holds.holdsOf({ projectId, organizationId });
      held.push(...holds);
      const hold = holds[0]?.reason ?? null;
      const pass = { projectId, hold, dryRun: dryRun || hold !== null, reportOnly: dryRun };
      items.push(...(await this.moveProject(pass)));
    }
    return { held, items, dryRun, aborted: false };
  }

  /** The tenant step's pass: finalized once nothing waits, else held with the report. */
  async migrateTenant(input: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<TenantMigrationOutcome> {
    const { aborted, ...report } = await this.moveToQueries({
      organizationId: input.tenantId,
      dryRun: false,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const raced = report.items.some(
      ({ query }) =>
        query.reason === "changed_during_move" || query.reason === "pii_terms_unreadable",
    );
    const unreadable =
      report.held.some((hold) => hold.reason === "editor_flag_unreadable") ||
      report.items.some(
        ({ engine }) =>
          engine?.reason != null && EVALUATOR_ENGINE_MOVE_UNREADABLE_REASONS.has(engine.reason),
      );
    if (aborted || raced || unreadable) {
      return { status: "migrated", heldReason: "pending", report };
    }
    if (report.held.length > 0) return { status: "migrated", heldReason: "person", report };
    // An evaluator left until a model or licence arrives settles the organization with
    // its reason in the report; a later pass moves it and updates its monitors' check type.
    const evaluatorWaits = report.items.some(
      ({ engine }) =>
        engine?.reason != null && EVALUATOR_ENGINE_MOVE_WAITING_REASONS.has(engine.reason),
    );
    if (evaluatorWaits) return { status: "migrated", report };
    return { status: "finalized", report };
  }

  private async moveProject(pass: ProjectPass): Promise<MonitorMoveItem[]> {
    const { projectId, dryRun } = pass;
    const monitors = await this.deps.repository.findAll({ projectId });
    const monitorParameters = monitorParametersOf(monitors);
    const evaluatorIds = Object.keys(monitorParameters).toSorted();
    const move = { projectId, evaluatorIds, monitorParameters, dryRun };
    const engines =
      evaluatorIds.length === 0 ? [] : (await this.deps.evaluators.moveToEngines(move)).items;
    const moved: MonitorMoveItem[] = [];
    for (const monitor of monitors) {
      const engine = engines.find((item) => item.evaluatorId === monitor.evaluatorId) ?? null;
      moved.push(await this.moveMonitor({ pass, monitor, engine }));
    }
    return moved;
  }

  private async moveMonitor(input: {
    pass: ProjectPass;
    monitor: MonitorWithEvaluator;
    engine: EvaluatorEngineMoveItem | null;
  }): Promise<MonitorMoveItem> {
    const { pass, monitor, engine } = input;
    const version = await this.runVersion(monitor);
    const checkTypeAfter = this.checkTypeAfter({ monitor, engine, version, dryRun: pass.dryRun });
    const query = await this.queryOf({ pass, monitor, version });
    const base = {
      projectId: monitor.projectId,
      monitorId: monitor.id,
      level: monitor.level,
      executionMode: monitor.executionMode,
      enabled: monitor.enabled,
      evaluatorId: monitor.evaluatorId,
      checkTypeBefore: monitor.checkType,
      engine,
      engineReason: monitor.evaluatorId ? null : ("no_evaluator_row" as const),
      runsVersion: version?.version ?? null,
    };
    const writesQuery = query.outcome === "mapped" && query.columns !== undefined;
    const moves = !pass.dryRun && (checkTypeAfter !== monitor.checkType || writesQuery);
    // The mark only holds back the old path, so a project held for its editor flag gets it too.
    const marks = query.outcome === "already_has_query" && needsQueryOnlyMark(monitor);
    const pii = await this.piiMoveOf({ pass, monitor, version });
    if (pii === "unreadable") {
      return {
        ...base,
        checkTypeAfter: monitor.checkType,
        query: { ...query.report, outcome: "held", reason: "pii_terms_unreadable" },
      };
    }
    const switchesOff = pii === "pii_switched_off";
    const report = reportOf({ report: query.report, marks, pii });
    const writes = moves || ((marks || switchesOff) && !pass.reportOnly);
    if (!writes) return { ...base, checkTypeAfter, query: report };
    const written = await this.deps.repository.recordMove({
      id: monitor.id,
      projectId: monitor.projectId,
      revision: fromDate(monitor.updatedAt),
      readCheckType: monitor.checkType,
      checkType: moves ? checkTypeAfter : monitor.checkType,
      ...(moves && writesQuery && query.columns ? { query: query.columns } : {}),
      ...(marks ? { queryOnlyPreconditions: [{ ...QUERY_ONLY_PRECONDITION }] } : {}),
      ...(switchesOff ? { switchOff: true as const } : {}),
    });
    if (written) return { ...base, checkTypeAfter, query: report };
    return {
      ...base,
      checkTypeAfter: monitor.checkType,
      query: {
        outcome: "held",
        reason: "changed_during_move",
        statement: query.report.statement,
        notes: query.report.notes,
      },
    };
  }

  /**
   * PII detection stays on where its price is accepted or staff keep it free. Terms that cannot be
   * read decide nothing: the monitor waits for the next pass instead of being switched off.
   */
  private async piiMoveOf(input: {
    pass: ProjectPass;
    monitor: MonitorWithEvaluator;
    version: Evaluator | undefined;
  }): Promise<PiiMove> {
    const { pass, monitor, version } = input;
    const { projectId } = pass;
    if (pass.hold !== null) return null;
    if (!moveSwitchesOff({ ...monitor, evaluator: version ?? monitor.evaluator })) return null;
    try {
      const isLeftOn = await this.deps.privacy.isPiiCheckLeftOn({ projectId });
      return isLeftOn ? "pii_left_on" : "pii_switched_off";
    } catch (error) {
      logger.warn({ error, projectId }, "PII check terms could not be read, so the move waits");
      return "unreadable";
    }
  }

  /** The evaluator version the monitor runs (its label, else the latest); none without a row. */
  private async runVersion(monitor: MonitorWithEvaluator): Promise<Evaluator | undefined> {
    if (!monitor.evaluatorId) return undefined;
    const evaluator = await this.deps.evaluators.findById({
      id: monitor.evaluatorId,
      projectId: monitor.projectId,
    });
    if (!evaluator) return undefined;
    return this.deps.evaluators.atLabelOrLatest({
      evaluator,
      label: monitor.evaluatorLabel ?? null,
    });
  }

  /**
   * The check type follows the evaluator type of the version the monitor runs once its evaluator
   * moved; a dry run reads the type the move would write on that version.
   */
  private checkTypeAfter(input: {
    monitor: MonitorWithEvaluator;
    engine: EvaluatorEngineMoveItem | null;
    version: Evaluator | undefined;
    dryRun: boolean;
  }): string {
    const { monitor, engine, version, dryRun } = input;
    if (!engine || engine.outcome === "left" || !version) return monitor.checkType;
    const movesThisVersion =
      dryRun && engine.outcome === "moved" && (version.version ?? null) === engine.before.version;
    if (movesThisVersion) return engine.after?.evaluatorType ?? monitor.checkType;
    return evaluatorTypeOr({ version, fallback: monitor.checkType });
  }

  /** What the move does to the monitor's query, and the columns it writes when it maps. */
  private async queryOf(input: {
    pass: ProjectPass;
    monitor: MonitorWithEvaluator;
    version: Evaluator | undefined;
  }): Promise<{
    outcome: MonitorMoveItem["query"]["outcome"];
    report: MonitorMoveItem["query"];
    columns?: Awaited<ReturnType<MonitorQueryService["movedQueryColumns"]>>;
  }> {
    const { pass, monitor, version } = input;
    const decision = classifyMonitorMove({ ...monitor, evaluator: version ?? null });
    const { notes } = decision;
    if (decision.outcome !== "mapped") {
      const { outcome, reason, statement } = decision;
      return { outcome, report: { outcome, reason, statement, notes } };
    }
    // A stored end rule or schedule this release cannot read is read as unset; it stays stored.
    const { id, projectId } = monitor;
    const unreadable = await this.deps.repository.findUnreadableQuerySettings({ id, projectId });
    if (unreadable.length > 0) {
      const reason = "query_settings_present" as const;
      return { outcome: "left", report: { outcome: "left", reason, statement: null, notes } };
    }
    const columns = await this.deps.queries.movedQueryColumns({
      projectId: monitor.projectId,
      query: decision.statement,
      endRule: decision.endRule,
    });
    const { statement } = columns;
    if (pass.hold) {
      const report = { outcome: "held" as const, reason: pass.hold, statement, notes };
      return { outcome: report.outcome, report };
    }
    const report = { outcome: "mapped" as const, reason: null, statement, notes };
    return { outcome: report.outcome, report, columns };
  }
}
