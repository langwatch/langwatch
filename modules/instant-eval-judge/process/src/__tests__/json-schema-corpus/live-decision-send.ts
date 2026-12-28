/**
 * One live call to a decision backend: the rule's question asked, and its verdict written out.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJudgeRouteTable } from "@langwatch/instant-eval-judge-contract";
import type { Dispatcher } from "undici";

import { HttpInstantEvalClassifierChannel } from "../../channels/http/http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../../channels/http/http.instant-eval-hosted-decisions.channel.ts";
import { MemoryInstantEvalRateLimiter } from "../support/instant-eval-rate-limiter.test-fakes.ts";
import { answers } from "./answers.ts";
import { fitOfFixture } from "./fixture-fit.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import type { LiveCall, LiveSendResult } from "./live-call.ts";
import { LIVE_TEXT } from "./run-constants.ts";

export async function sendLiveToDecision({
  call,
  fixture,
  config,
  key,
  gatewayBaseUrl,
  withDispatcher,
}: {
  call: LiveCall;
  fixture: SchemaFixture;
  config: InstantEvalJudgeRouteTable["backends"][string];
  key: string | undefined;
  /** Where a System One backend is asked: it has no other host. */
  gatewayBaseUrl: string | undefined;
  withDispatcher: { dispatcher?: Dispatcher };
}): Promise<LiveSendResult> {
  const fit = fitOfFixture(fixture);
  if (!key || fit.outcome !== "fits") return { conforms: false };
  const isSystemOne = call.kind === "systemone";
  const judgement =
    call.kind === "jev"
      ? await HttpInstantEvalClassifierChannel.create({ apiKey: key, ...withDispatcher }).classify({
          projectId: "live-run",
          text: LIVE_TEXT,
          questions: [fit.question],
          limiter: MemoryInstantEvalRateLimiter.create(),
        })
      : await HttpInstantEvalHostedDecisionsChannel.create({
          apiKey: key,
          ...(isSystemOne && gatewayBaseUrl ? { gatewayBaseUrl } : {}),
          ...withDispatcher,
        }).classify({
          text: LIVE_TEXT,
          questions: [fit.question],
          model: config.model ?? "",
          isSystemOne,
        });
  const [verdict] = judgement.verdicts;
  if (judgement.skippedReason) return { conforms: false };
  const { inputTokens, outputTokens } = judgement;
  const usage = { usage: { inputTokens, ...(outputTokens === undefined ? {} : { outputTokens }) } };
  const filling = verdict ? fit.fill({ verdict, answeredBy: "decision" }) : undefined;
  if (filling?.outcome !== "filled") return { conforms: false, ...usage };
  const checked = answers.checkAnswerText({ schema: fixture.schema, text: filling.content });
  return { conforms: checked.outcome === "valid", ...usage };
}
