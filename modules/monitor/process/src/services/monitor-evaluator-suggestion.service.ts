/**
 * What to build an evaluator for, suggested from the project's own traces by its fast model.
 * One answer serves the project for a day, and a project with no trace calls no model.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { AnalyticsApi, LangWatchQLProtections } from "@langwatch/analytics-contract";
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

/**
 * Whether no privacy rule hides a text or an attribute from anyone. One answer serves every
 * member who may read traces, so it is only written from what all of them may read.
 */
function isReadByEveryMember({
  canSeeCapturedInput,
  canSeeCapturedOutput,
  contentCategories,
  hiddenAttributes = [],
}: LangWatchQLProtections): boolean {
  // An absent tools entry reads as visible, as on every span read.
  const readsTools = contentCategories?.tools?.canSee !== false;
  return (
    canSeeCapturedInput === true &&
    canSeeCapturedOutput === true &&
    readsTools &&
    hiddenAttributes.length === 0
  );
}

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
    // Asked before the kept answer too, so a rule switched on since hides that one as well.
    const protections = await this.options.analytics.resolveProjectProtections({ projectId });
    if (!isReadByEveryMember(protections)) return { suggestions: [] };
    const kept = await this.options.cache.find({ projectId });
    if (kept) return { suggestions: [...kept] };
    const turns = await this.#latestTurns({ projectId, protections });
    if (turns.length === 0) return { suggestions: [] };
    const suggestions = await this.#suggest({ projectId, turns });
    await this.options.cache.save({ projectId, suggestions, ttlSeconds: KEPT_SECONDS });
    return { suggestions };
  }

  async #latestTurns({
    projectId,
    protections,
  }: {
    projectId: string;
    protections: LangWatchQLProtections;
  }): Promise<SuggestionTurn[]> {
    const project = await this.options.analytics.resolveApiKeyRunCaller({ projectId });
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
