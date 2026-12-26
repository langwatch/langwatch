/**
 * The channels of a live run, on the keys it read; `dispatcher` is a suite's stand-in socket.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  type InstantEvalJudgeBackendKind,
  type InstantEvalJudgeLlmKind,
  isInstantEvalJudgeLlmKind,
} from "@langwatch/instant-eval-judge-contract";
import type { Dispatcher } from "undici";

import { HttpInstantEvalLlmJudgeChannel } from "../../channels/http/http.instant-eval-llm-judge.channel.ts";
import { fitOfFixture } from "./fixture-fit.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import type { LiveCall, LiveSendResult } from "./live-call.ts";
import { sendLiveToDecision } from "./live-decision-send.ts";
import { sendLiveToLlm } from "./live-llm-send.ts";
import type { LiveSetup } from "./live-setup.ts";

export function makeLiveSender({
  setup,
  corpus,
  dispatcher,
}: {
  setup: LiveSetup;
  corpus: readonly SchemaFixture[];
  dispatcher?: Dispatcher;
}): (call: LiveCall) => Promise<LiveSendResult> {
  const { table, keys } = setup;
  const withDispatcher = dispatcher ? { dispatcher } : {};
  const quiet = { warn: () => undefined, error: () => undefined };
  const direct = HttpInstantEvalLlmJudgeChannel.create({
    keys: llmKeysOf(keys),
    ...withDispatcher,
    logger: quiet,
  });
  const viaGateway = setup.gatewayBaseUrl
    ? HttpInstantEvalLlmJudgeChannel.create({
        keys: llmKeysOf(keys),
        ...withDispatcher,
        logger: quiet,
        gatewayBaseUrl: setup.gatewayBaseUrl,
      })
    : direct;
  const fixtures = new Map(corpus.map((fixture) => [fixture.id, fixture]));
  return async (call) => {
    const fixture = fixtures.get(call.fixtureId);
    const config = table.backends[call.backend];
    if (!fixture || !config) return { conforms: false };
    if (!isInstantEvalJudgeLlmKind(call.kind)) {
      return sendLiveToDecision({
        call,
        fixture,
        config,
        key: keys[call.kind],
        gatewayBaseUrl: setup.gatewayBaseUrl,
        withDispatcher,
      });
    }
    const fit = fitOfFixture(fixture);
    const question = fit.outcome === "fits" ? fit.question : undefined;
    const llm = call.kind === "openai_responses" ? direct : viaGateway;
    return sendLiveToLlm({ llm, call: { ...call, kind: call.kind }, fixture, question, config });
  };
}

function llmKeysOf(
  keys: Readonly<Partial<Record<InstantEvalJudgeBackendKind, string>>>,
): Partial<Record<InstantEvalJudgeLlmKind, string>> {
  return {
    ...(keys.anthropic_messages ? { anthropic_messages: keys.anthropic_messages } : {}),
    ...(keys.openai_responses ? { openai_responses: keys.openai_responses } : {}),
    ...(keys.gemini_generate_content
      ? { gemini_generate_content: keys.gemini_generate_content }
      : {}),
  };
}
