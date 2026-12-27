/**
 * A Decisions send lost after its leg gave up on it, over the real HTTP channel: the channel and
 * the leg share one logger, and one lost call is one error. No network: MockAgent is the socket.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import { type Dispatcher, MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { ScriptedInstantEvalLlmJudgeChannel } from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../../channels/http/http.instant-eval-hosted-decisions.channel.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";

const LEG_TIMEOUT_MS = 30;
const LOST_AFTER_MS = 90;

let agent: MockAgent;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});

afterEach(async () => {
  await agent.close();
});

const decisionsPost = () =>
  agent.get("https://eu.api.openai.com").intercept({ path: "/v1/decisions", method: "POST" });

/** The same sockets, each answering late: a mocked error takes no delay of its own. */
const late = (dispatcher: Dispatcher) =>
  dispatcher.compose((dispatch) => (options, handler) => {
    setTimeout(() => dispatch(options, handler), LOST_AFTER_MS);
    return true;
  });

describe("given a Decisions send its leg gave up on", () => {
  /** @scenario "A send given up on is left to finish and its tokens are reported late" */
  it.each([
    ["its connection drops", () => decisionsPost().replyWithError(new Error("reset"))],
    ["its answer is cut off", () => decisionsPost().reply(200, '{"answers": ')],
  ] as const)("logs the lost call once when %s", async (_how, reply) => {
    reply();
    const logger = { error: vi.fn(), warn: vi.fn() };
    const onLateSpend = vi.fn();
    const router = InstantEvalJudgeRouterService.create({
      table: syntheticRouteTable({
        backends: {
          "decision-a": {
            kind: "decisions",
            model: "decision-model-a",
            timeoutMs: LEG_TIMEOUT_MS,
          },
        },
      }),
      pricing: {
        version: "test",
        backends: Object.fromEntries(
          ["decision-a", "decision-b", "llm-a", "llm-b"].map((backend) => [
            backend,
            { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 1 },
          ]),
        ),
      },
      classifier: undefined,
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel.create({
        apiKey: "lw-decisions",
        dispatcher: late(agent),
        logger,
      }),
      llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
        answer: () => ({ outcome: "answered", verdict: true, inputTokens: 1, outputTokens: 1 }),
      }),
      limiter: MemoryInstantEvalRateLimiter.create(),
      logger,
    });
    const unbilled = () =>
      logger.error.mock.calls.filter(([, said]) => /never reported its usage/.test(String(said)));

    const judgement = await router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions: [yesNo("q", "is the user upset")],
      route: { job: "search", tokens: 500 },
      onLateSpend,
    });

    expect(judgement.mayStillBeCharged).toBe(true);
    expect(unbilled()).toEqual([]);
    await vi.waitFor(() => expect(unbilled()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unbilled()).toHaveLength(1);
    expect(onLateSpend).not.toHaveBeenCalled();
  });
});
