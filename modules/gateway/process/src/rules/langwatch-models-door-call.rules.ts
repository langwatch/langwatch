/**
 * A System One or Decisions call at the door: its one deadline, what the judge answered, and the
 * structured line each call logs. Spec: specs/ai-gateway/systemone-langwatch-models.feature.
 */
import type {
  InstantEvalJudgeRouting,
  InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";

import type {
  LangwatchModelsDoorAnswer,
  SystemOneUsage,
} from "./langwatch-models-door-refusals.rules.ts";
import {
  type AnsweredRoute,
  answeredRouteOf,
  type QuestionModel,
  routeHeaderOf,
} from "./langwatch-models-systemone-wire.rules.ts";

/** How the judge routed and waited, for the call's log line; never on the wire. */
type JudgedTiming = Readonly<{ routing?: InstantEvalJudgeRouting; limiterWaitMs?: number }>;

export type JudgedOnce =
  | (Readonly<{ outcome: "refused"; answer: LangwatchModelsDoorAnswer }> & JudgedTiming)
  | (Readonly<{
      outcome: "judged";
      judgement: InstantEvalJudgement;
      usage: SystemOneUsage;
      answered: AnsweredRoute;
    }> &
      JudgedTiming);

/**
 * One structured line per System One or Decisions call, so a slow or dear call can be explained
 * from logs: how it was routed, each leg's time and any time limit hit. Backend names stay in
 * this internal line; the text, the questions and the key are never in it.
 */
export function doorCallLogOf({
  operation,
  envelope,
  model,
  judged,
  elapsedMs,
}: {
  operation: "systemone" | "decisions";
  envelope: Readonly<{ organization_id: string; project_id: string }>;
  model: QuestionModel;
  judged: JudgedOnce | undefined;
  elapsedMs: number;
}): Record<string, unknown> {
  const routing = judged?.routing;
  const answered = answeredRouteOf(routing);
  let status: number | null = null;
  if (judged) status = judged.outcome === "refused" ? judged.answer.status : 200;
  return {
    operation,
    organizationId: envelope.organization_id,
    projectId: envelope.project_id,
    model: model.id,
    status,
    elapsedMs,
    // A refused call sent no route header, so its line names none.
    route: status === 200 ? routeHeaderOf({ model, answered }) : null,
    isRouted: routing !== undefined,
    escalated: routing?.escalated ?? 0,
    fallback: answered.fallback,
    answeredBy: routing?.answeredBy ?? {},
    legMs: routing?.legMs ?? {},
    timedOut: routing?.timedOut ?? [],
    // Questions each backend refused, so a refusal is counted apart from an outage.
    refused: routing?.refused ?? {},
    flags: routing?.flags ?? [],
    limiterWaitMs: judged?.limiterWaitMs ?? 0,
  };
}
