/**
 * Runs one schema on one decision kind through the real HTTP channel, with a fake upstream: the
 * rule's question is asked, and the verdict is written out and checked. A refused schema has no
 * question, so there is nothing to ask.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type {
  InstantEvalJsonSchemaFit,
  InstantEvalJudgeBackendKind,
  InstantEvalQuestion,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import type { MockAgent } from "undici";

import { HttpInstantEvalClassifierChannel } from "../../channels/http/http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../../channels/http/http.instant-eval-hosted-decisions.channel.ts";
import { MemoryInstantEvalRateLimiter } from "../support/instant-eval-rate-limiter.test-fakes.ts";
import {
  type DecisionBadCase,
  FAKE_GATEWAY,
  FAKE_UPSTREAMS,
  installReply,
  MODEL,
  type UpstreamLog,
} from "./fake-upstreams.ts";
import { fitOfFixture } from "./fixture-fit.ts";
import type { FixtureDecision } from "./fixture-types.ts";
import type { RunOutcome } from "./run-outcome.ts";
import { writeAndCheck } from "./write-and-check.ts";

/** A decision backend asked through its real channel: the verdicts it gave, or none. */
async function askDecisionKind({
  kind,
  agent,
  question,
}: {
  kind: InstantEvalJudgeBackendKind;
  agent: MockAgent;
  question: InstantEvalQuestion;
}): Promise<readonly InstantEvalVerdict[]> {
  if (kind === "jev") {
    const channel = HttpInstantEvalClassifierChannel.create({
      apiKey: "fake-key",
      dispatcher: agent,
      sleep: async () => undefined,
    });
    const judgement = await channel.classify({
      projectId: "project",
      text: "The reply under judgement.",
      questions: [question],
      limiter: MemoryInstantEvalRateLimiter.create(),
    });
    return judgement.verdicts;
  }
  const channel = HttpInstantEvalHostedDecisionsChannel.create({
    apiKey: "fake-key",
    dispatcher: agent,
    ...(kind === "systemone" ? { gatewayBaseUrl: FAKE_GATEWAY } : {}),
  });
  const judgement = await channel.classify({
    text: "The reply under judgement.",
    questions: [question],
    model: MODEL,
    isSystemOne: kind === "systemone",
  });
  return judgement.verdicts;
}

interface DecisionRunInput {
  readonly kind: InstantEvalJudgeBackendKind;
  readonly agent: MockAgent;
  readonly schema: unknown;
  readonly instructions?: string;
  /** A good answer of the fake for this decision, or a bad one. */
  readonly reply: FixtureDecision | { bad: DecisionBadCase };
}

interface DecisionRun {
  readonly outcome: RunOutcome;
  /** What the upstream saw; absent when the rule refused and nothing was asked. */
  readonly log?: UpstreamLog;
  readonly fit: InstantEvalJsonSchemaFit;
  readonly direct?: InstantEvalVerdict;
}

export async function runDecisionKind({
  kind,
  agent,
  schema,
  instructions,
  reply,
}: DecisionRunInput): Promise<DecisionRun> {
  const fake = FAKE_UPSTREAMS[kind];
  if (fake.family !== "decision") throw new Error(`${kind} is not a decision kind`);
  const fit = fitOfFixture({ schema, ...(instructions === undefined ? {} : { instructions }) });
  if (fit.outcome === "refused") return { outcome: fit, fit };
  const { question } = fit;
  const fakeReply =
    "bad" in reply
      ? fake.bad({ question, badCase: reply.bad })
      : fake.answer({ question, decision: reply });
  const log = installReply({ agent, fake, reply: fakeReply });
  try {
    const [direct] = await askDecisionKind({ kind, agent, question });
    const outcome = writeAndCheck({ fit, schema, verdict: direct });
    return { outcome, log, fit, ...(direct ? { direct } : {}) };
  } catch {
    return { outcome: { outcome: "failed", failure: "channel_failed" }, log, fit };
  }
}
