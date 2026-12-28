import type { MonitorApi, MonitorMoveItem } from "@langwatch/monitor-contract";
import type {
  STAFF_ACCESS_ONLINE_EVALUATION_MOVE_FUNCTIONS,
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import {
  pageInputOf,
  pageOf,
  plainEvaluatorType,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";

type Output = StaffAccessFunctionOutput<"org.online_evaluations_move">;
type Row = Output["items"][number];
type MoveReadsDeps = Readonly<{ monitors: Pick<MonitorApi, "moveToQueries"> }>;

/**
 * The online evaluations move function's read (ADR-274): a dry run of monitor's move, so it
 * writes nothing. Ids, types and reasons only; a stored query's text never leaves.
 */
export class StaffAccessOnlineEvaluationMoveReadsService {
  readonly reads: StaffAccessFunctionRuns<
    keyof typeof STAFF_ACCESS_ONLINE_EVALUATION_MOVE_FUNCTIONS
  >;

  private constructor(private readonly deps: MoveReadsDeps) {
    this.reads = { "org.online_evaluations_move": (call) => this.move(call) };
  }

  static create(deps: MoveReadsDeps): StaffAccessOnlineEvaluationMoveReadsService {
    return new StaffAccessOnlineEvaluationMoveReadsService(deps);
  }

  private async move({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<"org.online_evaluations_move">;
    organizationId: string;
  }): Promise<Output> {
    const report = await this.deps.monitors.moveToQueries({ organizationId, dryRun: true });
    const rows: Row[] = [
      ...report.held.map((held): Row => ({
        kind: "held_project",
        projectId: held.projectId,
        reason: held.reason,
      })),
      ...report.items.map(rowOf),
    ];
    return pageOf({
      rows,
      keyOf: (row) => `${row.projectId}:${row.kind === "evaluation" ? row.monitorId : ""}`,
      name: "org.online_evaluations_move",
      ...pageInputOf(input),
    });
  }
}

function rowOf(item: MonitorMoveItem): Row {
  const engine = item.engine;
  return {
    kind: "evaluation",
    projectId: item.projectId,
    monitorId: item.monitorId,
    level: item.level,
    executionMode: item.executionMode,
    enabled: item.enabled,
    evaluatorId: item.evaluatorId,
    checkTypeBefore: plainEvaluatorType(item.checkTypeBefore),
    checkTypeAfter: plainEvaluatorType(item.checkTypeAfter),
    engineOutcome: engine?.outcome ?? null,
    engineReason: engine?.reason ?? item.engineReason,
    engineBefore: engine
      ? { ...engine.before, evaluatorType: plainEvaluatorType(engine.before.evaluatorType) }
      : null,
    engineAfter: engine?.after
      ? { ...engine.after, evaluatorType: plainEvaluatorType(engine.after.evaluatorType) }
      : null,
    labelsMoved: engine?.labelsMoved.length ?? 0,
    labelsLeftVersions: engine?.labelsLeft.map((left) => left.version) ?? [],
    runsVersion: item.runsVersion,
    queryOutcome: item.query.outcome,
    queryReason: item.query.reason,
    queryNotes: [...item.query.notes],
  };
}
