/**
 * What a routed run's sends took, hit and refused, by backend: for logs and the routing record,
 * never the wire. A refusal is counted apart from a send that failed.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  isInstantEvalJudgeLlmBackend,
  type InstantEvalJudgeRouteTable,
  type InstantEvalJudgeRouting,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";

import type { InstantEvalJudgeAnsweredBy } from "../rules/instant-eval-judge-compared.rules.ts";
import type {
  InstantEvalJudgeFirstLeg,
  InstantEvalJudgeLeg as Leg,
  InstantEvalJudgeRefusedBy,
  InstantEvalJudgeRoutePlan,
} from "../rules/instant-eval-judge-route.rules.ts";
import { instantEvalRefusedIdsIn } from "../rules/instant-eval-model-refusal.rules.ts";

export class InstantEvalJudgeLegRecordService {
  private readonly legMs: Record<string, number> = {};
  private readonly timedOut = new Set<string>();
  private readonly refused: Record<string, number> = {};
  /** Questions the last model asked refused; a later answer or failure takes one out again. */
  private readonly refusedIds = new Set<string>();
  private readonly refusals = new Map<string, Set<string>>();

  private constructor() {}

  static create(): InstantEvalJudgeLegRecordService {
    return new InstantEvalJudgeLegRecordService();
  }

  /**
   * One backend's answer, timed: its wall time, any time limit it hit and what it refused. A gate
   * and a switched-off backend judge nothing, so neither changes which questions are refused.
   */
  async keep({
    backend,
    questions,
    isJudging,
    send,
  }: {
    backend: string;
    questions: readonly InstantEvalQuestion[];
    isJudging: boolean;
    send: () => Promise<Leg>;
  }): Promise<Leg> {
    const startedAt = performance.now();
    try {
      const leg = await send();
      // A leg that answered some questions and ran out of time on the rest counts too.
      if (leg.isTimedOut === true) this.timedOut.add(backend);
      const refused = instantEvalRefusedIdsIn({ questions, leg });
      if (refused.length > 0) this.refused[backend] = (this.refused[backend] ?? 0) + refused.length;
      if (isJudging) {
        this.noteRefusals({ questions, refused });
        this.noteRefusedBy(new Map([[backend, new Set(refused)]]));
      }
      return leg;
    } finally {
      const ms = Math.round(performance.now() - startedAt);
      this.legMs[backend] = (this.legMs[backend] ?? 0) + ms;
    }
  }

  /** A first send another kind's run made and counted: only these questions' refusals are noted. */
  noteShared({
    questions,
    first,
  }: {
    questions: readonly InstantEvalQuestion[];
    first: InstantEvalJudgeFirstLeg;
  }): void {
    for (const leg of [first.primary, first.pairWith]) {
      if (leg)
        this.noteRefusals({ questions, refused: instantEvalRefusedIdsIn({ questions, leg }) });
    }
    this.noteRefusedBy(first.refusedBy);
  }

  get refusedBy(): InstantEvalJudgeRefusedBy {
    return this.refusals;
  }

  /** Of these questions, those the backend neither answered nor refused before. */
  openTo({
    backend,
    questions,
    answeredBy,
  }: {
    backend: string;
    questions: readonly InstantEvalQuestion[];
    answeredBy: InstantEvalJudgeAnsweredBy | undefined;
  }): readonly InstantEvalQuestion[] {
    const refused = this.refusals.get(backend);
    return questions.filter(({ id }) => !answeredBy?.get(id)?.has(backend) && !refused?.has(id));
  }

  /** Why these have no answer while no model is asked: the refusal they all got, if they did. */
  unaskedLegOf(questions: readonly InstantEvalQuestion[]): Leg {
    const isRefused = questions.length > 0 && questions.every((one) => this.isRefused(one));
    const reason = isRefused ? "classifier_refused" : "classifier_provider_unavailable";
    return { outcome: "failed", reason };
  }

  isRefused({ id }: InstantEvalQuestion): boolean {
    return this.refusedIds.has(id);
  }

  /** The refused questions that got no verdict, as a judgement carries them. */
  refusedFieldOf({ answered }: { answered: readonly string[] }): {
    refusedQuestionIds?: readonly string[];
  } {
    const left = [...this.refusedIds].filter((id) => !answered.includes(id));
    return left.length > 0 ? { refusedQuestionIds: left } : {};
  }

  /** What the run reports of its route. */
  routingOf({
    plan: { mode, slot, inputView },
    table,
    flags,
    answeredBy = {},
    escalated = 0,
  }: {
    plan: InstantEvalJudgeRoutePlan;
    table: InstantEvalJudgeRouteTable;
    flags: readonly string[];
    answeredBy?: Record<string, number>;
    escalated?: number;
  }): InstantEvalJudgeRouting {
    return {
      answeredBy,
      escalated,
      mode,
      slot,
      inputView,
      flags: [...flags],
      isLlmAnswered: Object.keys(answeredBy).some((backend) =>
        isInstantEvalJudgeLlmBackend({ backend, table }),
      ),
      legMs: { ...this.legMs },
      ...(this.timedOut.size > 0 ? { timedOut: [...this.timedOut] } : {}),
      ...(Object.keys(this.refused).length > 0 ? { refused: { ...this.refused } } : {}),
    };
  }

  private noteRefusals({
    questions,
    refused,
  }: {
    questions: readonly InstantEvalQuestion[];
    refused: readonly string[];
  }): void {
    for (const { id } of questions) this.refusedIds.delete(id);
    for (const id of refused) this.refusedIds.add(id);
  }

  private noteRefusedBy(refusedBy: InstantEvalJudgeRefusedBy): void {
    for (const [backend, ids] of refusedBy) {
      this.refusals.set(backend, new Set([...(this.refusals.get(backend) ?? []), ...ids]));
    }
  }
}
