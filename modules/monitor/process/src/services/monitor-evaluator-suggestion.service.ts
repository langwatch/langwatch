/**
 * What to build an evaluator for, suggested from the project's own traces by its fast model.
 * One answer serves the project for a day, and a project with no trace calls no model.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { structuredFailureOf, type ModelProviderApi } from "@langwatch/model-provider-contract";
import {
  MonitorTemplatesNotEnabledError,
  type MonitorEvaluatorSuggestions,
} from "@langwatch/monitor-contract";

import type { EvaluatorSuggestionCacheRepository } from "../repositories/evaluator-suggestion-cache.repository.ts";
import {
  EVALUATOR_SUGGESTION_SYSTEM_PROMPT,
  evaluatorSuggestionDraftSchema,
  evaluatorSuggestionPrompt,
  LATEST_TRACES_SQL,
  offeredSuggestionsOf,
  readTraceIdsOf,
  suggestionTurnsOf,
  traceTextsSqlOf,
  type SuggestionTurn,
} from "../rules/monitor-evaluator-suggestion.rules.ts";

type MonitorEvaluatorSuggestionServiceOptions = Readonly<{
  cache: EvaluatorSuggestionCacheRepository;
  analytics: Pick<
    AnalyticsApi,
    "resolveApiKeyRunCaller" | "resolveProjectProtections" | "executeLangWatchQL"
  >;
  models: Pick<ModelProviderApi, "generateStructured">;
  isEnabled: (projectId: string) => Promise<boolean>;
}>;

const SUGGESTION_FEATURE = {
  featureKey: "monitor.suggest_evaluators",
  role: "FAST",
  featureDisplayName: "Evaluator suggestions",
} as const;
/** Past this the member has written their own, so the examples stay. */
const SUGGESTION_TIMEOUT_MS = 10_000;
const KEPT_SECONDS = 24 * 60 * 60;

export class MonitorEvaluatorSuggestionService {
  static create(
    options: MonitorEvaluatorSuggestionServiceOptions,
  ): MonitorEvaluatorSuggestionService {
    return new MonitorEvaluatorSuggestionService(options);
  }

  private constructor(private readonly options: MonitorEvaluatorSuggestionServiceOptions) {}

  async findSuggestions({
    projectId,
  }: {
    projectId: string;
  }): Promise<MonitorEvaluatorSuggestions> {
    if (!(await this.options.isEnabled(projectId))) throw new MonitorTemplatesNotEnabledError();
    const kept = await this.options.cache.find({ projectId });
    if (kept) return { suggestions: [...kept] };
    const turns = await this.#latestTurns(projectId);
    if (turns.length === 0) return { suggestions: [] };
    const suggestions = await this.#suggest({ projectId, turns });
    await this.options.cache.save({ projectId, suggestions, ttlSeconds: KEPT_SECONDS });
    return { suggestions };
  }

  /** Read as the project, so a text its privacy rules hide is not read. */
  async #latestTurns(projectId: string): Promise<SuggestionTurn[]> {
    const [project, protections] = await Promise.all([
      this.options.analytics.resolveApiKeyRunCaller({ projectId }),
      this.options.analytics.resolveProjectProtections({ projectId }),
    ]);
    const read = (sql: string) =>
      this.options.analytics.executeLangWatchQL({ project, protections, sql });
    const latest = await read(LATEST_TRACES_SQL);
    const ids = readTraceIdsOf(
      latest.rows.flatMap(({ TraceId }) => (typeof TraceId === "string" ? [TraceId] : [])),
    );
    return ids.length === 0 ? [] : suggestionTurnsOf((await read(traceTextsSqlOf(ids))).rows);
  }

  async #suggest({
    projectId,
    turns,
  }: {
    projectId: string;
    turns: readonly SuggestionTurn[];
  }): Promise<string[]> {
    try {
      const draft = await this.options.models.generateStructured({
        projectId,
        featureKey: SUGGESTION_FEATURE.featureKey,
        schema: evaluatorSuggestionDraftSchema,
        system: EVALUATOR_SUGGESTION_SYSTEM_PROMPT,
        prompt: evaluatorSuggestionPrompt(turns),
        timeoutMs: SUGGESTION_TIMEOUT_MS,
        maxRetries: 0,
      });
      return offeredSuggestionsOf(evaluatorSuggestionDraftSchema.parse(draft));
    } catch (error) {
      throw structuredFailureOf({
        error,
        feature: SUGGESTION_FEATURE,
        invalidAnswer: "The model answered without suggestions",
      });
    }
  }
}
