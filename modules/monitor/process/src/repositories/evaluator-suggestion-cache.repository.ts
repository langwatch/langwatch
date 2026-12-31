/**
 * The evaluators suggested to a project from its latest traces, kept so that a day of visits
 * calls the model once. An entry is the suggestions alone, never the traces they came from.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
export interface EvaluatorSuggestionCacheRepository {
  /** The project's suggestions, or undefined when none are kept or they expired. */
  find(input: Readonly<{ projectId: string }>): Promise<readonly string[] | undefined>;
  save(
    input: Readonly<{ projectId: string; suggestions: readonly string[]; ttlSeconds: number }>,
  ): Promise<void>;
}
