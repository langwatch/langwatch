/**
 * The per-project release flags a LangWatchQL run reads: on for a run only when on for every
 * project it reads, and off, with one warning, when the lookup fails or does not answer in time.
 * @see specs/lwql/dedup-floor.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import { keyedFloorFlagsNamed } from "../rules/lwql-dedup-floor.rules.ts";
import {
  type LangWatchQLKeyedFloorFlag,
  LWQL_KEYED_FLOOR_FLAG,
  LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG,
} from "../rules/lwql-view-dedup-shape.rules.ts";
import type { LangWatchQLViewDefinition } from "./langwatch-ql-catalog-shapes.service.ts";

const defaultLogger = createLogger("langwatch:analytics:lwql");

/** The release flags a LangWatchQL run reads. */
export { LWQL_KEYED_FLOOR_FLAG, LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG };
export const LWQL_REQUIRE_TIME_BOUND_FLAG = "release_lwql_require_time_bound";
export type LangWatchQLReleaseFlag =
  | LangWatchQLKeyedFloorFlag
  | typeof LWQL_REQUIRE_TIME_BOUND_FLAG;

/** Whether `flag` is on for one project; the app answers it from its feature flags. */
export type LangWatchQLFlagLookup = (input: {
  flag: LangWatchQLReleaseFlag;
  projectId: string;
}) => Promise<boolean>;

/** Settles with `fallback` after `ms`, so a lookup that never answers cannot hold a run. */
function timeout<T>({ ms, fallback }: { ms: number; fallback: T }): {
  promise: Promise<T>;
  clear: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return { promise, clear: () => clearTimeout(timer) };
}

const TIMED_OUT = Symbol("timed out");

export class LangWatchQLReleaseFlagsService {
  /** How long one run waits for its flags before reading them as off. */
  static readonly DEFAULT_TIMEOUT_MS = 1_000;

  static create({
    isEnabled,
    timeoutMs = LangWatchQLReleaseFlagsService.DEFAULT_TIMEOUT_MS,
    logger = defaultLogger,
  }: {
    /** Absent: every flag is off, as on a deployment that never wired one. */
    isEnabled?: LangWatchQLFlagLookup;
    timeoutMs?: number;
    logger?: Pick<Logger, "warn">;
  }): LangWatchQLReleaseFlagsService {
    return new LangWatchQLReleaseFlagsService({ isEnabled, timeoutMs, logger });
  }

  /**
   * The lookup over the feature-flag store, targeting the project inside its organisation so an
   * organisation-wide rollout of the flag reaches it as a project's own rule does.
   */
  static lookupOver({
    featureFlags,
    projects,
  }: {
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    projects: Pick<ProjectApi, "getOrganizationId">;
  }): LangWatchQLFlagLookup {
    return async ({ flag, projectId }) => {
      const organizationId = await projects.getOrganizationId(projectId);
      return featureFlags.isEnabled(flag, { kind: "project", projectId, organizationId });
    };
  }

  private readonly isEnabled: LangWatchQLFlagLookup | undefined;
  private readonly timeoutMs: number;
  private readonly logger: Pick<Logger, "warn">;

  private constructor({
    isEnabled,
    timeoutMs,
    logger,
  }: {
    isEnabled: LangWatchQLFlagLookup | undefined;
    timeoutMs: number;
    logger: Pick<Logger, "warn">;
  }) {
    this.isEnabled = isEnabled;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
  }

  /**
   * The keyed-floor flags on for every one of `projectIds`, asking only the flags of the
   * keyed-floor views the statement names, so other runs never wait on the store.
   */
  async isKeyedFloorOn({
    sql,
    views,
    projectIds,
  }: {
    sql: string;
    views: readonly LangWatchQLViewDefinition[];
    projectIds: readonly string[];
  }): Promise<ReadonlySet<LangWatchQLKeyedFloorFlag>> {
    const named = [...keyedFloorFlagsNamed({ sql, views })];
    const isOn = await Promise.all(named.map((flag) => this.isOnForEvery({ flag, projectIds })));
    return new Set(named.filter((_, index) => isOn[index]));
  }

  /** Whether `flag` is on for every one of `projectIds`; never throws. */
  async isOnForEvery({
    flag,
    projectIds,
  }: {
    flag: LangWatchQLReleaseFlag;
    projectIds: readonly string[];
  }): Promise<boolean> {
    const { isEnabled } = this;
    if (!isEnabled || projectIds.length === 0) return false;
    const limit = timeout<typeof TIMED_OUT>({ ms: this.timeoutMs, fallback: TIMED_OUT });
    try {
      const answers = await Promise.race([
        Promise.all(projectIds.map((projectId) => isEnabled({ flag, projectId }))),
        limit.promise,
      ]);
      if (answers === TIMED_OUT) {
        this.logger.warn(
          { flag, projectCount: projectIds.length, timeoutMs: this.timeoutMs },
          "LangWatchQL release flag lookup timed out; read as off",
        );
        return false;
      }
      return answers.every((isOn) => isOn);
    } catch (error) {
      this.logger.warn(
        { flag, projectCount: projectIds.length, error: String(error) },
        "LangWatchQL release flag lookup failed; read as off",
      );
      return false;
    } finally {
      limit.clear();
    }
  }
}
