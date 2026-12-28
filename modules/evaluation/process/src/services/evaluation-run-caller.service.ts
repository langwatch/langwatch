import type { AnalyticsApi, LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import { MONITOR_MOVED_CONVERSATION_QUERY } from "@langwatch/monitor-contract";

type EvaluationRunCallerDeps = Readonly<{
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveSavedBackgroundQueryProtections"
    | "resolveSystemStatementProtections"
  >;
}>;

/**
 * Who an evaluation's unattended run reads as: the project under its Data privacy rules, or the
 * system for a statement LangWatch wrote itself. No reader's access is decided here (ADR-266).
 */
export class EvaluationRunCallerService {
  static create(deps: EvaluationRunCallerDeps): EvaluationRunCallerService {
    return new EvaluationRunCallerService(deps);
  }

  private constructor(private readonly deps: EvaluationRunCallerDeps) {}

  /** The project, as a saved query's background run is judged. */
  async asProject({ projectId }: { projectId: string }): Promise<LangWatchQLRunCaller> {
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
      this.deps.analytics.resolveSavedBackgroundQueryProtections({ projectId }),
    ]);
    return { project, protections };
  }

  /** The same project with no rule applied; only for a statement whose text is LangWatch's own. */
  async asSystem({
    project,
  }: Pick<LangWatchQLRunCaller, "project">): Promise<LangWatchQLRunCaller> {
    const protections = await this.deps.analytics.resolveSystemStatementProtections({
      projectId: project.id,
    });
    return { project, protections };
  }

  /** The run's own caller, or the system for the exact conversation statement the move writes. */
  async forStatement({
    sql,
    caller,
  }: {
    sql: string;
    caller: LangWatchQLRunCaller;
  }): Promise<LangWatchQLRunCaller> {
    return sql === MONITOR_MOVED_CONVERSATION_QUERY ? this.asSystem(caller) : caller;
  }
}
