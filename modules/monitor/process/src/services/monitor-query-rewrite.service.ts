/**
 * Edit with Langy: a draft statement changed as asked in plain words, on the project's own
 * model. Nothing is saved, and a statement the query check refuses is never answered as one.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { structuredFailureOf, type ModelProviderApi } from "@langwatch/model-provider-contract";
import {
  monitorQueryLevelOf,
  type MonitorDescribeQueryInput,
  type MonitorQueryDescription,
  type MonitorQueryRewrite,
  type MonitorRewriteQueryInput,
} from "@langwatch/monitor-contract";

import {
  draftedStatementOf,
  isSameStatement,
  queryRewriteDraftSchema,
  queryRewritePrompt,
  queryRewriteSystemPrompt,
  rewrittenItemOf,
  type QueryRewriteDraft,
  type RefusedRewrite,
} from "../rules/monitor-query-rewrite.rules.ts";
import { queryFieldUnavailableIssue } from "../rules/monitor-query.rules.ts";

type MonitorQueryRewriteServiceOptions = Readonly<{
  analytics: Pick<AnalyticsApi, "describeLangWatchQLSchema" | "resolveProjectProtections">;
  /** The project's model the statement is changed on. */
  models: Pick<ModelProviderApi, "generateStructured">;
  isEnabled: (projectId: string) => Promise<boolean>;
  describe: (input: MonitorDescribeQueryInput) => Promise<MonitorQueryDescription>;
  /** The project's online evaluations, which a condition on a result names by id. */
  findEvaluations: (input: {
    projectId: string;
  }) => Promise<readonly Readonly<{ id: string; name: string }>[]>;
}>;

const REWRITE_FEATURE = {
  featureKey: "monitor.rewrite_query",
  role: "FAST",
  featureDisplayName: "Edit with Langy",
} as const;
const REWRITE_TIMEOUT_MS = 30_000;

/** The first try, and one more that reads why the first was refused. */
const ATTEMPTS = 2;

/** The most online evaluations the instructions list. */
const LISTED_EVALUATIONS = 100;

export class MonitorQueryRewriteService {
  static create(options: MonitorQueryRewriteServiceOptions): MonitorQueryRewriteService {
    return new MonitorQueryRewriteService(options);
  }

  private constructor(private readonly options: MonitorQueryRewriteServiceOptions) {}

  async rewrite(input: MonitorRewriteQueryInput): Promise<MonitorQueryRewrite> {
    const { projectId, level, query, schedule, request } = input;
    if (!(await this.options.isEnabled(projectId))) {
      return { outcome: "refused", issues: [queryFieldUnavailableIssue("query")] };
    }
    const system = await this.#instructionsFor(input);
    let refused: RefusedRewrite | undefined;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const draft = await this.#draft({
        projectId,
        system,
        prompt: queryRewritePrompt({ query, request, refused }),
      });
      const rewritten = draftedStatementOf(draft);
      const isUnchanged = draft.change !== "edited" || isSameStatement(rewritten, query);
      // A model that gives up after a refusal leaves the refusal as the answer.
      if (isUnchanged && refused) break;
      if (isUnchanged) {
        const isPossible = draft.change !== "not_possible";
        return { outcome: "unchanged", reason: isPossible ? "already_asked" : "not_possible" };
      }
      const described = await this.options.describe({
        projectId,
        level,
        query: rewritten,
        ...(schedule ? { schedule } : {}),
      });
      if (described.valid) return { outcome: "rewritten", query: rewritten };
      refused = { query: rewritten, issues: described.issues };
    }
    return { outcome: "refused", issues: [...(refused?.issues ?? [])] };
  }

  async #instructionsFor(input: MonitorRewriteQueryInput): Promise<string> {
    const { projectId, query } = input;
    const level = monitorQueryLevelOf(input.level);
    const [protections, evaluations] = await Promise.all([
      this.options.analytics.resolveProjectProtections({ projectId }),
      this.options.findEvaluations({ projectId }),
    ]);
    const schema = await this.options.analytics.describeLangWatchQLSchema({
      projectId,
      protections,
    });
    return queryRewriteSystemPrompt({
      level,
      item: rewrittenItemOf({ level, query }),
      schema,
      names: {
        spanNames: input.spanNames ?? [],
        metadataKeys: input.metadataKeys ?? [],
        evaluations: evaluations.slice(0, LISTED_EVALUATIONS),
      },
    });
  }

  async #draft({
    projectId,
    system,
    prompt,
  }: {
    projectId: string;
    system: string;
    prompt: string;
  }): Promise<QueryRewriteDraft> {
    try {
      return queryRewriteDraftSchema.parse(
        await this.options.models.generateStructured({
          projectId,
          featureKey: REWRITE_FEATURE.featureKey,
          schema: queryRewriteDraftSchema,
          system,
          prompt,
          timeoutMs: REWRITE_TIMEOUT_MS,
          maxRetries: 1,
        }),
      );
    } catch (error) {
      throw structuredFailureOf({
        error,
        feature: REWRITE_FEATURE,
        invalidAnswer: "The model answered without a valid statement",
      });
    }
  }
}
