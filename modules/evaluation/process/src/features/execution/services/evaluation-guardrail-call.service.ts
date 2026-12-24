import type {
  GuardrailConversation,
  GuardrailConversationInput,
} from "@langwatch/evaluation-contract";
import type { Trace, TraceApi } from "@langwatch/trace-contract";

import {
  EVALUATION_THREAD_READ_MAX_BYTES,
  evaluationRenderBudget,
} from "../../../rules/evaluation-render-budget.rules.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import { EvaluationSpanDigestService } from "./evaluation-span-digest.service.ts";

type EvaluationGuardrailCallDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  traces: Pick<
    TraceApi,
    | "readThreadsTraces"
    | "resolveApiKeyProtections"
    | "renderReadableTrace"
    | "renderThreadTranscript"
  >;
}>;

function turnOf({ input, output }: Trace): GuardrailConversation["turns"][number] {
  return {
    ...(input?.value ? { input: input.value } : {}),
    ...(output?.value ? { output: output.value } : {}),
  };
}

/**
 * What a guardrail call over REST or an SDK asks before its evaluator runs (ADR-282).
 * @see modules/evaluation/specs/guardrail-api.feature
 */
export class EvaluationGuardrailCallService {
  static create(deps: EvaluationGuardrailCallDeps): EvaluationGuardrailCallService {
    return new EvaluationGuardrailCallService(deps);
  }

  private readonly digest: EvaluationSpanDigestService;

  private constructor(private readonly deps: EvaluationGuardrailCallDeps) {
    this.digest = EvaluationSpanDigestService.create(deps.traces);
  }

  failsClosed({ projectId }: Readonly<{ projectId: string }>): Promise<boolean> {
    return this.deps.flag.isOn(projectId);
  }

  /** The thread's stored turns, oldest first, with what the calling key may not read left out. */
  async readConversation({
    projectId,
    threadId,
    settings,
    principal,
  }: GuardrailConversationInput): Promise<GuardrailConversation> {
    const protections = await this.deps.traces.resolveApiKeyProtections({
      projectId,
      principal,
    });
    const traces = await this.deps.traces.readThreadsTraces({
      projectId,
      threadIds: [threadId],
      protections,
      maxBytesPerThread: EVALUATION_THREAD_READ_MAX_BYTES,
    });
    if (traces.length === 0) return { transcript: "", turns: [] };
    const transcript = await this.digest.formatThread({
      threadKey: threadId,
      traces,
      maxTokens: evaluationRenderBudget({ settings }),
    });
    const turns = traces
      .toSorted((a, b) => a.timestamps.started_at - b.timestamps.started_at)
      .map(turnOf);

    return { transcript, turns };
  }
}
