/**
 * What a decision judge reads of the images and audio in a run (ADR-238 decision 9). Gemini
 * Decision is sent them; any other decision model reads text only, so a field that is one file is
 * skipped by name and a file beside text is named in the details.
 * @see modules/evaluation/specs/judge-media.feature
 */
import type { GuardrailCheckDirection } from "@langwatch/evaluation-contract";
import type { DecisionModelResolution } from "@langwatch/model-provider-contract";

import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import {
  type JudgeTraceMedia,
  judgeMediaScanOf,
} from "../../../rules/evaluation-judge-media-scan.rules.ts";
import {
  type JudgeMediaOutcome,
  judgeMediaSkipOf,
  type JudgeMediaView,
  judgeMediaViewOf,
} from "../../../rules/evaluation-judge-media.rules.ts";
import { llmJudgeFieldNamesOf } from "../../../rules/evaluation-llm-judge.rules.ts";
import { instantEvalJudgeInputsOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import type { EvaluationJudgeMediaService } from "./evaluation-judge-media.service.ts";

type EvaluationDecisionMediaDeps = Readonly<{
  /** Read instead of `isOn` for a guardrail called over REST or an SDK (ADR-282). */
  guardrailBlockFlag?: { isOn(projectId: string): Promise<boolean> } | undefined;
  media: Pick<EvaluationJudgeMediaService, "read">;
}>;

/** The run's content as the decision model reads it, or the skip of a field it cannot read. */
export type EvaluationDecisionMedia =
  | Readonly<{ kind: "read"; view: JudgeMediaView }>
  | Readonly<{ kind: "skip"; result: CausedEvaluationResult }>;

const NO_FILES = judgeMediaViewOf({ scan: { values: {}, found: [] }, outcomes: [] });

export class EvaluationDecisionMediaService {
  static create(deps: EvaluationDecisionMediaDeps): EvaluationDecisionMediaService {
    return new EvaluationDecisionMediaService(deps);
  }

  private constructor(private readonly deps: EvaluationDecisionMediaDeps) {}

  /** The flags and `resolve` are asked only for a run that holds a file (ADR-282). */
  async read({
    isGuardrail,
    guardrailDirection,
    projectId,
    data,
    prompt,
    traceMedia,
    hostedName,
    isOn,
    resolve,
    signal,
  }: {
    isGuardrail: boolean;
    /** Set by the gateway: a guardrail on a virtual key reads text only, whatever the flags say. */
    guardrailDirection: GuardrailCheckDirection | undefined;
    projectId: string;
    data: Record<string, unknown>;
    prompt: string;
    traceMedia: JudgeTraceMedia | undefined;
    /** The LangWatch model the judge picked, as the customer reads its name. */
    hostedName: string;
    isOn: () => Promise<boolean>;
    resolve: () => Promise<DecisionModelResolution>;
    signal: AbortSignal | undefined;
  }): Promise<EvaluationDecisionMedia> {
    // What the judge reads beside the usual fields: a conversation too, though no prompt names it.
    const named = instantEvalJudgeInputsOf({ data, prompt }).named ?? [];
    const names = [...llmJudgeFieldNamesOf({ prompt }), ...named.map(({ name }) => name)];
    const scan = judgeMediaScanOf({ data, names, traceMedia });
    const { found } = scan;
    const isRead = async () => {
      if (guardrailDirection !== undefined) return false;
      if (!isGuardrail) return isOn();
      return (await this.deps.guardrailBlockFlag?.isOn(projectId)) ?? false;
    };
    if (found.length === 0 || !(await isRead())) return { kind: "read", view: NO_FILES };
    const resolved = await resolve();
    // A model that cannot run answers with its own refusal, which no file changes.
    if (resolved.kind === "own_unavailable") return { kind: "read", view: NO_FILES };
    const model = resolved.kind === "own" ? resolved.model : hostedName;
    const outcomes: JudgeMediaOutcome[] =
      resolved.kind === "own" && resolved.wire === "gemini_decisions"
        ? await this.deps.media.read({ found, projectId, model, signal })
        : found.map(() => ({ kind: "left_out", why: "text_only", model }));
    const unread = judgeMediaSkipOf({ found, outcomes });
    if (unread.kind === "skip") {
      const { details, reason } = unread;
      const result: CausedEvaluationResult = { status: "skipped", details, reason };
      return { kind: "skip", result };
    }
    return { kind: "read", view: judgeMediaViewOf({ scan, outcomes }) };
  }
}
