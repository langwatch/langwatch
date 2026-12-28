/**
 * The ops function `platform.stored_error_leftovers` (ADR-202): each owning module counts its own
 * rows through its `*Api`.
 * Spec: modules/staff-access/specs/staff-access-functions-stored-errors.feature
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { ExperimentApi } from "@langwatch/experiment-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import {
  STAFF_ACCESS_STORED_ERROR_LIMITS,
  type STAFF_ACCESS_STORED_ERROR_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import {
  cursorOf,
  keyOfCursor,
  type StaffAccessCalledFunctionRuns,
} from "../rules/staff-access-function.rules.ts";

const NAME = "platform.stored_error_leftovers";
type Input = StaffAccessFunctionInput<typeof NAME>;
type StoredErrorFunctionDeps = Readonly<{
  evaluations: Pick<EvaluationApi, "listStoredErrorLeftovers">;
  experiments: Pick<ExperimentApi, "listStoredErrorLeftovers">;
  scenarios: Pick<ScenarioApi, "listStoredErrorLeftovers">;
}>;

export class StaffAccessStoredErrorFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<keyof typeof STAFF_ACCESS_STORED_ERROR_FUNCTIONS>;

  private constructor(private readonly deps: StoredErrorFunctionDeps) {
    this.reads = { [NAME]: ({ input }) => this.leftovers(input) };
  }

  static create(deps: StoredErrorFunctionDeps): StaffAccessStoredErrorFunctionService {
    return new StaffAccessStoredErrorFunctionService(deps);
  }

  /** @throws {StaffFunctionBadCursorError} for a cursor another function or kind handed out */
  private async leftovers({
    kind,
    projectId,
    limit = STAFF_ACCESS_STORED_ERROR_LIMITS.defaultProjects,
    cursor,
  }: Input): Promise<StaffAccessFunctionOutput<typeof NAME>> {
    const tag = `${NAME}:${kind}`;
    const { projects, nextProjectId } = await this.ownerOf(kind).listStoredErrorLeftovers({
      limit,
      ...(projectId === undefined ? {} : { projectId }),
      ...(cursor === undefined ? {} : { afterProjectId: keyOfCursor({ cursor, name: tag }) }),
    });
    const items = projects.map(({ keptByWeek: _keptByWeek, ...counts }) => counts);
    const nextCursor = nextProjectId === null ? null : cursorOf({ key: nextProjectId, name: tag });
    return { items, total: items.length, truncated: nextCursor !== null, nextCursor };
  }

  private ownerOf(kind: Input["kind"]): Pick<EvaluationApi, "listStoredErrorLeftovers"> {
    if (kind === "evaluation") return this.deps.evaluations;
    return kind === "experiment" ? this.deps.experiments : this.deps.scenarios;
  }
}
