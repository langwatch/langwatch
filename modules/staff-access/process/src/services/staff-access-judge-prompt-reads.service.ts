/**
 * evaluators.prompt_conditions (ADR-202): how many saved judges, and monitors with a judge prompt
 * of their own, hold `{% %}` tags, per form, and which ones. Ids and counts only, never the text.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type {
  EvaluatorApi,
  EvaluatorPromptConditions,
  EvaluatorPromptTagCounts,
} from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorPromptConditions } from "@langwatch/monitor-contract";
import {
  STAFF_ACCESS_FUNCTION_LIMITS,
  StaffFunctionBadCursorError,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import { cursorOf, keyOfCursor } from "../rules/staff-access-function.rules.ts";

const NAME = "evaluators.prompt_conditions";

type JudgePromptReadsDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findPromptConditions">;
  monitors: Pick<MonitorApi, "findPromptConditions">;
}>;

export class StaffAccessJudgePromptReadsService {
  private constructor(private readonly deps: JudgePromptReadsDeps) {}

  static create(deps: JudgePromptReadsDeps): StaffAccessJudgePromptReadsService {
    return new StaffAccessJudgePromptReadsService(deps);
  }

  /** The first page reads every judge for the totals; a later one reads on from its cursor. */
  async promptConditions({
    input: { limit = STAFF_ACCESS_FUNCTION_LIMITS.defaultPageSize, cursor },
  }: {
    input: StaffAccessFunctionInput<"evaluators.prompt_conditions">;
  }): Promise<StaffAccessFunctionOutput<"evaluators.prompt_conditions">> {
    const after = cursor === undefined ? undefined : judgeAfter(cursor);
    const evaluators = await this.evaluatorsAfter({ after, limit: limit + 1 });
    const readsMonitors = after === undefined || evaluators.length <= limit;
    const monitors = readsMonitors
      ? await this.monitorsAfter({ after, limit: limit + 1 - evaluators.length })
      : [];
    const rows = [
      ...evaluators.map((row) => ({ kind: "evaluator" as const, ...row })),
      ...monitors.map((row) => ({ kind: "monitor" as const, ...row })),
    ];
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const truncated = rows.length > items.length;
    return {
      totals: after === undefined ? totalsOf({ evaluators, monitors }) : null,
      judges: {
        items,
        total: items.length,
        truncated,
        nextCursor: truncated && last ? cursorOf({ key: judgeKeyOf(last), name: NAME }) : null,
      },
    };
  }

  private async evaluatorsAfter({
    after,
    limit,
  }: {
    after: JudgeKey | undefined;
    limit: number;
  }): Promise<EvaluatorPromptConditions[]> {
    if (after === undefined) return this.deps.evaluators.findPromptConditions({});
    if (after.kind === "monitor") return [];
    return this.deps.evaluators.findPromptConditions({ afterEvaluatorId: after.id, limit });
  }

  private async monitorsAfter({
    after,
    limit,
  }: {
    after: JudgeKey | undefined;
    limit: number;
  }): Promise<MonitorPromptConditions[]> {
    if (after === undefined) return this.deps.monitors.findPromptConditions({});
    const afterMonitorId = after.kind === "monitor" ? after.id : undefined;
    return this.deps.monitors.findPromptConditions({ afterMonitorId, limit });
  }
}

/** The last judge of a page. Evaluators come first, in their store's order, then monitors. */
type JudgeKey = Readonly<{ kind: "evaluator" | "monitor"; id: string }>;

function judgeKeyOf(
  row: { kind: "evaluator"; evaluatorId: string } | { kind: "monitor"; monitorId: string },
): string {
  return row.kind === "evaluator" ? `evaluator ${row.evaluatorId}` : `monitor ${row.monitorId}`;
}

/** @throws {StaffFunctionBadCursorError} for a cursor this function did not hand out */
function judgeAfter(cursor: string): JudgeKey {
  const [kind, id] = keyOfCursor({ cursor, name: NAME }).split(" ");
  if ((kind !== "evaluator" && kind !== "monitor") || !id) throw new StaffFunctionBadCursorError();
  return { kind, id };
}

function totalsOf({
  evaluators,
  monitors,
}: {
  evaluators: readonly EvaluatorPromptConditions[];
  monitors: readonly MonitorPromptConditions[];
}): StaffAccessFunctionOutput<"evaluators.prompt_conditions">["totals"] {
  return {
    evaluators: evaluators.length,
    monitors: monitors.length,
    evaluatorsByLatest: judgesPerForm(evaluators.map(({ latest }) => latest)),
    evaluatorsByOlderVersions: judgesPerForm(evaluators.map(({ olderVersions }) => olderVersions)),
    monitorsOnOwnSettings: judgesPerForm(monitors.map(({ tags }) => tags)),
  };
}

/** How many judges hold each form at least once; a judge with two forms counts in both. */
function judgesPerForm(counts: readonly EvaluatorPromptTagCounts[]): EvaluatorPromptTagCounts {
  return {
    closedConditions: counts.filter((judge) => judge.closedConditions > 0).length,
    unclosedConditions: counts.filter((judge) => judge.unclosedConditions > 0).length,
    otherTags: counts.filter((judge) => judge.otherTags > 0).length,
  };
}
