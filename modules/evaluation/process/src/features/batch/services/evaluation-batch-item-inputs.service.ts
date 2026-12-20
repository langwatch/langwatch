import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import {
  storedInputsKindOf,
  type BatchItemInputsSource,
} from "../../../rules/evaluation-batch-inputs.rules.ts";
import { batchTimeWindowOf } from "../../../rules/evaluation-batch.rules.ts";
import { readsConversationsView } from "../../../rules/evaluation-conversation.rules.ts";
import { draftVariablesOf } from "../../../rules/evaluation-draft-test.rules.ts";
import type { EvaluationInputsOffloadService } from "../../execution/services/evaluation-inputs-offload.service.ts";
import { EvaluationBatchPageService } from "./evaluation-batch-page.service.ts";

const logger = createLogger("langwatch:evaluation:batch-item-inputs");

type InputResolution = Pick<EvaluationInputsOffloadService, "resolveInputs">;

/** Stored inputs as readers resolve them; `throw` makes a failed batch read retryable. */
export type StoredInputsResolution = {
  resolveInputs(input: {
    tenantId: string;
    inputs: Record<string, unknown>;
    onReadFailure?: "preview" | "throw";
  }): Promise<Record<string, unknown>>;
};

type EvaluationBatchItemInputsDeps = Readonly<{
  /** How every other stored inputs payload resolves: inline, or the stored object. */
  stored: InputResolution;
  monitors: Pick<MonitorApi, "findById">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveProjectProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "hydrateLangWatchQLTextPage"
    | "executeLangWatchQL"
  >;
}>;

/**
 * Resolves stored inputs. A batch item's result keeps only a preview and its item (ADR-267), so
 * its inputs are read again from that trace or conversation by the evaluation's own page pass
 * over the item's window; when that read cannot run, the marker and its preview are kept.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export class EvaluationBatchItemInputsService implements StoredInputsResolution {
  static create(deps: EvaluationBatchItemInputsDeps): EvaluationBatchItemInputsService {
    return new EvaluationBatchItemInputsService(deps);
  }

  private readonly pages: EvaluationBatchPageService;

  private constructor(private readonly deps: EvaluationBatchItemInputsDeps) {
    this.pages = EvaluationBatchPageService.create(deps);
  }

  async resolveInputs(input: {
    tenantId: string;
    inputs: Record<string, unknown>;
    onReadFailure?: "preview" | "throw";
  }): Promise<Record<string, unknown>> {
    const stored = storedInputsKindOf(input.inputs);
    if (stored.kind === "other") {
      return this.deps.stored.resolveInputs({ tenantId: input.tenantId, inputs: input.inputs });
    }
    const { source } = stored;
    try {
      return (await this.readAgain({ tenantId: input.tenantId, source })) ?? input.inputs;
    } catch (error) {
      if (input.onReadFailure === "throw") throw error;
      logger.warn(
        {
          tenantId: input.tenantId,
          monitorId: source.monitorId,
          traceId: source.traceId,
          error: error instanceof Error ? error.message : String(error),
        },
        "A batch item's inputs could not be read again; returning its preview",
      );
      return input.inputs;
    }
  }

  /** The item's variables as its evaluation's page pass reads them now; undefined when gone. */
  private async readAgain({
    tenantId,
    source,
  }: {
    tenantId: string;
    source: BatchItemInputsSource;
  }): Promise<Record<string, unknown> | undefined> {
    const monitor = await this.deps.monitors.findById({
      projectId: tenantId,
      id: source.monitorId,
    });
    if (!monitor?.query || !monitor.matchPlan || monitor.matchPlan.variables.length === 0) {
      return undefined;
    }
    const sql = monitor.query;
    const byConversation = readsConversationsView(sql);
    if (byConversation && source.conversationId === null) return undefined;
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId: tenantId }),
      this.deps.analytics.resolveProjectProtections({ projectId: tenantId }),
    ]);
    const passCaller = { project, protections, isInstantEvalsEnabled: false as const };
    const calls = this.deps.analytics.validateLangWatchQL({
      projectId: tenantId,
      protections,
      sql,
      isInstantEvalsEnabled: false,
    }).appFunctions;
    const rows = await this.pages.readItemRows({
      admit: () => this.deps.analytics.assertLangWatchQLWithinBounds({ projectId: tenantId }),
      passCaller,
      sql,
      calls,
      traceId: source.traceId,
      conversationId: byConversation ? source.conversationId : null,
      timeWindow: batchTimeWindowOf({ startMs: source.periodStartMs, endMs: source.periodEndMs }),
    });
    const [row] = rows;
    if (!row) return undefined;
    return draftVariablesOf({ row, plan: monitor.matchPlan });
  }
}
