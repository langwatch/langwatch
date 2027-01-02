/**
 * A pair's two models asked side by side. A question one refuses and the other
 * answers is settled, so it goes to no fallback.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalQuestion } from "@langwatch/instant-eval-judge-contract";

import type { InstantEvalJudgeLeg as Leg } from "../rules/instant-eval-judge-route.rules.ts";
import { instantEvalRefusedIdsIn } from "../rules/instant-eval-model-refusal.rules.ts";
import type { InstantEvalJudgeBeside } from "./instant-eval-judge-step-legs.service.ts";

type AskBeside = (beside: InstantEvalJudgeBeside) => Promise<Leg>;

export class InstantEvalJudgePairAskService {
  private constructor(private readonly isGuardrail: boolean) {}

  static create({ isGuardrail }: { isGuardrail: boolean }): InstantEvalJudgePairAskService {
    return new InstantEvalJudgePairAskService(isGuardrail);
  }

  /** Both legs, settled before a stop is rethrown, so one answering after it is billed. */
  async askBoth({ primary, pairWith }: { primary: AskBeside; pairWith: AskBeside }): Promise<{
    primary: Leg;
    pairWith: Leg;
  }> {
    const own = firstAnswer();
    const partner = firstAnswer();
    const a = primary(this.besideOf({ own, other: partner }));
    const b = pairWith(this.besideOf({ own: partner, other: own }));
    // An ask that ends without telling has no answer, so the other never waits for it.
    await Promise.allSettled([a.finally(() => own.tell()), b.finally(() => partner.tell())]);
    return { primary: await a, pairWith: await b };
  }

  /** What one model of a pair still has to ask for; the same questions where there is no pair. */
  static async openAfter({
    beside,
    pending,
    asked,
    leg,
  }: {
    beside: InstantEvalJudgeBeside | undefined;
    pending: readonly InstantEvalQuestion[];
    asked: readonly InstantEvalQuestion[];
    leg: Leg;
  }): Promise<readonly InstantEvalQuestion[]> {
    if (!beside) return pending;
    const settled = await beside.settledAfter({ questions: asked, leg });
    return pending.filter(({ id }) => !settled.has(id));
  }

  /** A guardrail has no time to wait for the other model: it reads what is there already. */
  private besideOf({
    own,
    other,
  }: {
    own: FirstAnswer;
    other: FirstAnswer;
  }): InstantEvalJudgeBeside {
    return {
      settledAfter: async ({ questions, leg }) => {
        own.tell(leg);
        const refused = instantEvalRefusedIdsIn({ questions, leg });
        if (refused.length === 0) return new Set();
        if (!this.isGuardrail) await other.told;
        return new Set(refused.filter((id) => other.answered().has(id)));
      },
    };
  }
}

type FirstAnswer = Readonly<{
  /** Takes the first answer only; called with none, the model gave none. */
  tell: (leg?: Leg) => void;
  told: Promise<void>;
  answered: () => ReadonlySet<string>;
}>;

function firstAnswer(): FirstAnswer {
  let ids: ReadonlySet<string> | undefined;
  let settle = () => {};
  const told = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const tell = (leg?: Leg) => {
    ids ??= new Set(leg?.outcome === "answered" ? leg.answers.keys() : []);
    settle();
  };
  return { tell, told, answered: () => ids ?? new Set() };
}
