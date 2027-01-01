import { isDeepStrictEqual } from "node:util";

import type {
  GuardrailConversation,
  GuardrailConversationInput,
  GuardrailConversationReading,
} from "@langwatch/evaluation-contract";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import { extractReadableText } from "@langwatch/trace-contract/transcript";

import {
  mayHideContent,
  type ReadProtections,
  withContentShown,
} from "../../../rules/evaluation-read-protections.rules.ts";
import {
  EVALUATION_THREAD_READ_MAX_BYTES,
  evaluationRenderBudget,
} from "../../../rules/evaluation-render-budget.rules.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationGuardrailBlockFlagService } from "./evaluation-guardrail-block-flag.service.ts";
import {
  type AskedQuestion,
  type EvaluationMovedJudgeDeps,
  findTypesWrittenFor,
} from "./evaluation-moved-judge.service.ts";
import { EvaluationSpanDigestService } from "./evaluation-span-digest.service.ts";

type EvaluationGuardrailCallDeps = Readonly<{
  blockFlag: Pick<EvaluationGuardrailBlockFlagService, "isOn">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOn">;
  evaluators: EvaluationMovedJudgeDeps["evaluators"];
  traces: Pick<
    TraceApi,
    | "readThreadsTraces"
    | "resolveApiKeyProtections"
    | "renderReadableTrace"
    | "renderThreadTranscript"
    | "renderTraceMessages"
  >;
}>;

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
    return this.deps.blockFlag.isOn(projectId);
  }

  /** The evaluations that read stored traces came with the editor, and are refused by its flag. */
  refusesStoredResults({ projectId }: Readonly<{ projectId: string }>): Promise<boolean> {
    return this.deps.editorFlag.isOn(projectId);
  }

  /** The old id of a check the upgrade moved, while its question is as written; else its own. */
  async getEvaluatorType(asked: AskedQuestion): Promise<string> {
    const [retiredType] = await findTypesWrittenFor({ evaluators: this.deps.evaluators, asked });
    return retiredType ?? asked.evaluatorType;
  }

  /** The thread's conversation; hidden when the key may not see all of what is read of it. */
  async readConversation({
    principal,
    reads,
    ...thread
  }: GuardrailConversationInput): Promise<GuardrailConversationReading> {
    const protections = await this.deps.traces.resolveApiKeyProtections({
      projectId: thread.projectId,
      principal,
    });
    if (!mayHideContent(protections)) {
      return { kind: "read", ...(await this.conversationOf({ ...thread, protections })) };
    }
    // Read again on a difference: a turn stored between the two reads differs once, not twice.
    const visible =
      (await this.wholeConversation({ ...thread, reads, protections })) ??
      (await this.wholeConversation({ ...thread, reads, protections }));

    return visible ? { kind: "read", ...visible } : { kind: "hidden" };
  }

  /** What the key sees of the thread, or undefined when a reader of all content reads more. */
  private async wholeConversation({
    reads,
    protections,
    ...thread
  }: Omit<GuardrailConversationInput, "principal"> & {
    protections: ReadProtections;
  }): Promise<GuardrailConversation | undefined> {
    const [visible, whole] = await Promise.all([
      this.conversationOf({ ...thread, protections }),
      this.conversationOf({ ...thread, protections: withContentShown(protections) }),
    ]);

    return isDeepStrictEqual(visible[reads], whole[reads]) ? visible : undefined;
  }

  /** The thread's stored turns, oldest first, as a reader with these protections sees them. */
  private async conversationOf({
    projectId,
    threadId,
    settings,
    protections,
  }: Omit<GuardrailConversationInput, "principal" | "reads"> & {
    protections: ReadProtections;
  }): Promise<GuardrailConversation> {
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
    const ordered = traces.toSorted((a, b) => a.timestamps.started_at - b.timestamps.started_at);

    return { transcript, turns: await Promise.all(ordered.map((trace) => this.turnOf(trace))) };
  }

  /** A side with no captured text reads its model span's messages, as the transcript does. */
  private async turnOf(trace: Trace): Promise<GuardrailConversation["turns"][number]> {
    const [input, output] = await Promise.all([
      trace.input?.value || this.messagesText({ trace, side: "input" }),
      trace.output?.value || this.messagesText({ trace, side: "output" }),
    ]);

    return { ...(input ? { input } : {}), ...(output ? { output } : {}) };
  }

  private async messagesText({
    trace,
    side,
  }: {
    trace: Trace;
    side: "input" | "output";
  }): Promise<string> {
    const messages = await this.deps.traces.renderTraceMessages({ trace, side });

    return extractReadableText(messages, side === "input" ? "user" : "assistant");
  }
}
