import {
  LangWatchQLNotPermittedError,
  type LangWatchQLProtections,
  type LangWatchQLViolation,
} from "@langwatch/analytics-contract";
import { createLogger } from "@langwatch/observability";

import type { LangWatchQLExecutorRepository } from "../repositories/langwatch-ql-executor.repository.ts";
import type { ValidatedLangWatchQL } from "../rules/langwatch-ql-validation-shape.rules.ts";
import { namesKeyedFloorView } from "../rules/lwql-dedup-floor.rules.ts";
import type { LangWatchQLViewDefinition } from "./langwatch-ql-catalog-shapes.service.ts";
import type { LangWatchQLPolicyValidationService } from "./langwatch-ql-policy-validation.service.ts";
import {
  type LangWatchQLReleaseFlagsService,
  LWQL_KEYED_FLOOR_FLAG,
  LWQL_REQUIRE_TIME_BOUND_FLAG,
} from "./langwatch-ql-release-flags.service.ts";

const logger = createLogger("langwatch:analytics:lwql");

type LangWatchQLTimeBoundDependencies = {
  readonly policyValidation: Pick<
    LangWatchQLPolicyValidationService,
    "timeRangeViolations" | "savedTimeRangeViolations"
  >;
  readonly releaseFlags: Pick<LangWatchQLReleaseFlagsService, "isOnForEvery">;
  readonly views: readonly LangWatchQLViewDefinition[];
};

/** The two per-project release flags that change what a run may read. */
export class LangWatchQLTimeBoundService {
  static create(deps: LangWatchQLTimeBoundDependencies): LangWatchQLTimeBoundService {
    return new LangWatchQLTimeBoundService(deps);
  }

  private constructor(private readonly deps: LangWatchQLTimeBoundDependencies) {}

  /** Asked only when the flag can change the statement, so other runs never wait on the store. */
  async isKeyedFloorOn({
    sql,
    projectIds,
  }: {
    readonly sql: string;
    readonly projectIds: readonly string[];
  }): Promise<boolean> {
    if (!namesKeyedFloorView({ sql, views: this.deps.views })) return false;
    return this.deps.releaseFlags.isOnForEvery({ flag: LWQL_KEYED_FLOOR_FLAG, projectIds });
  }

  /**
   * Refuses, while `release_lwql_require_time_bound` is on for every project the run reads, a
   * whole-history read with no usable lower bound (analytics ADR-010), asking the flag only when
   * a read would be refused. A cost guard: with no executor it yields to `lwql_unavailable`.
   */
  async assertTimeBound({
    executor,
    validation,
    database,
    protections,
    projectIds,
    timeBoundExemption,
  }: {
    readonly executor: LangWatchQLExecutorRepository | undefined;
    readonly validation: ValidatedLangWatchQL;
    readonly database: string;
    readonly protections: LangWatchQLProtections;
    readonly projectIds: readonly string[];
    readonly timeBoundExemption?: Readonly<{ reason: string }> | undefined;
  }): Promise<void> {
    if (!executor) return;
    const violations = this.deps.policyValidation.timeRangeViolations({
      validation,
      database,
      protections,
    });
    if (violations.length === 0) return;
    if (timeBoundExemption) {
      logger.info(
        { projectIds, reason: timeBoundExemption.reason },
        "LangWatchQL run exempt from the required time window",
      );
      return;
    }
    await this.refuseWhileRequired({ violations, projectIds });
  }

  /**
   * Refuses saving a statement its run would refuse `TIME_RANGE_REQUIRED` while the flag is on
   * for every project named, with the run's own violations (analytics ADR-010). Any other
   * refusal is the run's to report, so with the flag off a save is unchanged.
   */
  async assertSavedTimeBound({
    sql,
    database,
    protections,
    projectIds,
  }: {
    readonly sql: string;
    readonly database: string;
    readonly protections: LangWatchQLProtections;
    readonly projectIds: readonly string[];
  }): Promise<void> {
    const violations = this.deps.policyValidation.savedTimeRangeViolations({
      sql,
      database,
      protections,
    });
    if (violations.length === 0) return;
    await this.refuseWhileRequired({ violations, projectIds });
  }

  /** Throws `violations` when the required window is on for every project named. */
  private async refuseWhileRequired({
    violations,
    projectIds,
  }: {
    readonly violations: readonly LangWatchQLViolation[];
    readonly projectIds: readonly string[];
  }): Promise<void> {
    const isRequired = await this.deps.releaseFlags.isOnForEvery({
      flag: LWQL_REQUIRE_TIME_BOUND_FLAG,
      projectIds,
    });
    if (!isRequired) return;
    logger.info(
      { projectIds, violations: violations.map(({ code }) => code) },
      "LangWatchQL refused by policy",
    );
    throw new LangWatchQLNotPermittedError(violations);
  }
}
