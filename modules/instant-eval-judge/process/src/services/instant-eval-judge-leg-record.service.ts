/**
 * What a routed run's sends took, hit and refused, by backend: for logs and the routing record,
 * never the wire. A refusal is counted apart from a send that failed.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type {
  InstantEvalJudgeRouting,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";

import type {
  InstantEvalJudgeFirstLeg,
  InstantEvalJudgeLeg as Leg,
} from "../rules/instant-eval-judge-route.rules.ts";

export class InstantEvalJudgeLegRecordService {
  private readonly legMs: Record<string, number> = {};
  private readonly timedOut = new Set<string>();
  private readonly refused: Record<string, number> = {};
  /** Questions the last model asked refused; a later answer or failure takes one out again. */
  private readonly refusedIds = new Set<string>();

  private constructor() {}

  static create(): InstantEvalJudgeLegRecordService {
    return new InstantEvalJudgeLegRecordService();
  }

  /** One backend's answer, timed: its wall time, any time limit it hit and what it refused. */
  async keep({
    backend,
    questions,
    send,
  }: {
    backend: string;
    questions: readonly InstantEvalQuestion[];
    send: () => Promise<Leg>;
  }): Promise<Leg> {
    const startedAt = performance.now();
    try {
      const leg = await send();
      // A leg that answered some questions and ran out of time on the rest counts too.
      if (leg.isTimedOut === true) this.timedOut.add(backend);
      const refused = this.noteRefusals({ questions, leg });
      if (refused > 0) this.refused[backend] = (this.refused[backend] ?? 0) + refused;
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
      if (leg) this.noteRefusals({ questions, leg });
    }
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

  fields(): Pick<InstantEvalJudgeRouting, "legMs" | "timedOut" | "refused"> {
    return {
      legMs: { ...this.legMs },
      ...(this.timedOut.size > 0 ? { timedOut: [...this.timedOut] } : {}),
      ...(Object.keys(this.refused).length > 0 ? { refused: { ...this.refused } } : {}),
    };
  }

  private noteRefusals({
    questions,
    leg,
  }: {
    questions: readonly InstantEvalQuestion[];
    leg: Leg;
  }): number {
    const isAllRefused = leg.outcome === "failed" && leg.reason === "classifier_refused";
    const isRefused = ({ id }: InstantEvalQuestion) =>
      leg.refusedIds ? leg.refusedIds.includes(id) : isAllRefused;
    const refused = questions.filter(isRefused);
    for (const { id } of questions) this.refusedIds.delete(id);
    for (const { id } of refused) this.refusedIds.add(id);
    return refused.length;
  }
}
