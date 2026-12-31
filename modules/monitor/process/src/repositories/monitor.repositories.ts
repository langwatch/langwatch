import type { EvaluatorSuggestionCacheRepository } from "./evaluator-suggestion-cache.repository.ts";
import type { MonitorRepository } from "./monitor.repository.ts";

export interface MonitorRepositories {
  readonly monitors: MonitorRepository;
  readonly suggestionCache: EvaluatorSuggestionCacheRepository;
}
