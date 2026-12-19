import type {
  EvaluationRunData,
  ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";

import type { EvaluationConversationMarkRepository } from "../../../repositories/evaluation-conversation-mark.repository.ts";
import {
  CONVERSATION_MARK_TTL_MS,
  conversationMarkKey,
} from "../../../rules/evaluation-conversation.rules.ts";

const logger = createLogger("langwatch:evaluation:conversation-mark");

type EvaluationConversationMarkDeps = Readonly<{
  marks: EvaluationConversationMarkRepository;
  /** The project's runs on one trace, read as the platform. */
  runsOnTrace: (input: { projectId: string; traceId: string }) => Promise<EvaluationRunData[]>;
}>;

/**
 * Whether a matched conversation end may be judged: the first command to claim the mark of its
 * (evaluation, conversation, end trace) is, and a redelivery of that same command is. When the
 * claim is gone, a run of the evaluation on the end trace still marks it judged. ADR-260.
 */
export class EvaluationConversationMarkService {
  static create(deps: EvaluationConversationMarkDeps): EvaluationConversationMarkService {
    return new EvaluationConversationMarkService(deps);
  }

  private constructor(private readonly deps: EvaluationConversationMarkDeps) {}

  async claim(data: ExecuteEvaluationCommandData & { threadId: string }): Promise<boolean> {
    const holder = data.evaluationId;
    const judgedByRun = await this.judgedByAnotherRun(data);
    if (judgedByRun) return false;
    const held = await this.deps.marks.claim({
      key: conversationMarkKey({
        projectId: data.tenantId,
        monitorId: data.evaluatorId,
        conversationId: data.threadId,
        endTraceId: data.traceId,
      }),
      holder,
      ttlMs: CONVERSATION_MARK_TTL_MS,
    });
    return held === holder;
  }

  /** A run of the evaluation on the end trace other than this command's, skipped ones aside. */
  private async judgedByAnotherRun(data: ExecuteEvaluationCommandData): Promise<boolean> {
    try {
      const runs = await this.deps.runsOnTrace({ projectId: data.tenantId, traceId: data.traceId });
      return runs.some(
        (run) =>
          run.evaluatorId === data.evaluatorId &&
          run.evaluationId !== data.evaluationId &&
          run.status !== "skipped",
      );
    } catch (error) {
      logger.warn(
        {
          tenantId: data.tenantId,
          evaluatorId: data.evaluatorId,
          traceId: data.traceId,
          error: error instanceof Error ? error.message : String(error),
        },
        "Could not read the runs on a conversation's end trace; the claim alone decides",
      );
      return false;
    }
  }
}
