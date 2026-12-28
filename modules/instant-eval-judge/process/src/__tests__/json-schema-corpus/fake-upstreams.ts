/**
 * One fake upstream per backend kind, over undici's MockAgent, with good answers and bad ones.
 * The `Record` over the kinds makes a new kind fail `tsc` until it has a fake.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type {
  InstantEvalJudgeBackendKind,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { MockAgent } from "undici";

import type { FixtureDecision } from "./fixture-types.ts";

/** A reply: a string body is sent as it is, so it can be broken JSON. */
export interface FakeReply {
  readonly status: number;
  readonly body: unknown;
}

export const MODEL = "fake-model";
/** Anthropic and Gemini are reached only through the gateway, which has no EU-less direct host. */
export const FAKE_GATEWAY = "https://gateway.example.com";
const USAGE = { tokensIn: 700, tokensOut: 40 };

export type DecisionBadCase =
  | "broken_json"
  | "missing_answer"
  | "option_not_offered"
  | "probability_over_one"
  | "refusal";

export type LlmBadCase = "broken_json" | "prose_around" | "refusal" | "cut_off";

export interface DecisionFake {
  readonly family: "decision";
  readonly origin: string;
  readonly path: string;
  answer(args: { question: InstantEvalQuestion; decision: FixtureDecision }): FakeReply;
  bad(args: { question: InstantEvalQuestion; badCase: DecisionBadCase }): FakeReply;
}

export interface LlmFake {
  readonly family: "llm";
  readonly origin: string;
  readonly path: string;
  /** The reply of a model that called `tool` with `input`. */
  toolCall(args: { tool: string; input: unknown }): FakeReply;
  bad(args: { tool: string; input: unknown; badCase: LlmBadCase }): FakeReply;
  /** The parameters the request offered the one tool. */
  sentParameters(body: unknown): unknown;
}

export type FakeUpstream = DecisionFake | LlmFake;

const ok = (body: unknown): FakeReply => ({ status: 200, body });
const BROKEN = '{"answers": {"q": {"type": "noul", "noul": 0.9';

function labelsOf(question: InstantEvalQuestion): string[] {
  return question.kind === "category" ? question.options.map((option) => option.name) : [];
}

function jevAnswer({
  question,
  decision,
}: {
  question: InstantEvalQuestion;
  decision: FixtureDecision;
}) {
  if ("label" in decision) {
    const rest = labelsOf(question).filter((name) => name !== decision.label);
    const probabilities = Object.fromEntries([
      [decision.label, 0.9],
      ...rest.map((name) => [name, 0.1 / Math.max(1, rest.length)]),
    ]);
    return { type: "choice", choice: decision.label, probabilities };
  }
  return { type: "noul", noul: decision.probability };
}

const jev: DecisionFake = {
  family: "decision",
  origin: "https://api.typesafe.ai",
  path: "/v1/systemone",
  answer: ({ question, decision }) =>
    ok({
      model: "fake-1",
      answers: { [question.id]: jevAnswer({ question, decision }) },
      usage: { input_tokens: USAGE.tokensIn, output_tokens: USAGE.tokensOut },
    }),
  bad({ question, badCase }) {
    const answers = (answer: unknown) => ok({ answers: { [question.id]: answer } });
    if (badCase === "broken_json") return ok(BROKEN);
    if (badCase === "missing_answer") return ok({ answers: {} });
    if (badCase === "refusal") return { status: 422, body: { detail: "refused" } };
    if (question.kind === "category") {
      return badCase === "option_not_offered"
        ? answers({
            type: "choice",
            choice: "not-an-option",
            probabilities: { "not-an-option": 1 },
          })
        : answers({
            type: "choice",
            probabilities: Object.fromEntries(labelsOf(question).map((n) => [n, 1.5])),
          });
    }
    return badCase === "option_not_offered"
      ? answers({ type: "choice", choice: "maybe" })
      : answers({ type: "noul", noul: 1.5 });
  },
};

const decisions: DecisionFake = {
  family: "decision",
  origin: "https://eu.api.openai.com",
  path: "/v1/decisions",
  answer({ question, decision }) {
    const { id } = question;
    if ("label" in decision) {
      const probabilities = labelsOf(question).map((value) => ({
        value,
        probability:
          value === decision.label ? 0.9 : 0.1 / Math.max(1, labelsOf(question).length - 1),
      }));
      return ok({ answers: [{ type: "choice", name: id, choice: decision.label, probabilities }] });
    }
    return ok({
      answers: [{ type: "predicate", name: id, probability: decision.probability }],
      usage: { input_tokens: USAGE.tokensIn, output_tokens: USAGE.tokensOut },
    });
  },
  bad({ question, badCase }) {
    const { id } = question;
    if (badCase === "broken_json") return ok(BROKEN);
    if (badCase === "missing_answer") return ok({ answers: [] });
    if (badCase === "refusal") return ok({ answers: [{ type: "refusal", name: id }] });
    if (question.kind === "category") {
      return badCase === "option_not_offered"
        ? ok({ answers: [{ type: "choice", name: id, choice: "not-an-option" }] })
        : ok({
            answers: [
              {
                type: "choice",
                name: id,
                probabilities: labelsOf(question).map((value) => ({ value, probability: 1.5 })),
              },
            ],
          });
    }
    return badCase === "option_not_offered"
      ? ok({ answers: [{ type: "choice", name: id, choice: "maybe" }] })
      : ok({ answers: [{ type: "predicate", name: id, probability: 1.5 }] });
  },
};

const prose = (input: unknown) => `Sure, here is the JSON you asked for: ${JSON.stringify(input)}`;

const anthropic: LlmFake = {
  family: "llm",
  origin: FAKE_GATEWAY,
  path: "/v1/messages",
  toolCall: ({ tool, input }) =>
    ok({
      content: [{ type: "tool_use", name: tool, input }],
      usage: { input_tokens: USAGE.tokensIn, output_tokens: USAGE.tokensOut },
    }),
  bad({ tool, input, badCase }) {
    if (badCase === "broken_json")
      return ok('{"content":[{"type":"tool_use","name":"x","input":{"a');
    if (badCase === "prose_around") return ok({ content: [{ type: "text", text: prose(input) }] });
    if (badCase === "refusal") {
      return ok({ stop_reason: "refusal", content: [{ type: "text", text: "I cannot help." }] });
    }
    return ok({
      stop_reason: "max_tokens",
      content: [{ type: "tool_use", name: tool, input: {} }],
    });
  },
  sentParameters: (body) => (body as { tools: { input_schema: unknown }[] }).tools[0]?.input_schema,
};

const openai: LlmFake = {
  family: "llm",
  origin: "https://eu.api.openai.com",
  path: "/v1/responses",
  toolCall: ({ tool, input }) =>
    ok({
      output: [{ type: "function_call", name: tool, arguments: JSON.stringify(input) }],
      usage: { input_tokens: USAGE.tokensIn, output_tokens: USAGE.tokensOut },
    }),
  bad({ tool, input, badCase }) {
    if (badCase === "broken_json") {
      return ok({ output: [{ type: "function_call", name: tool, arguments: '{"ok": tr' }] });
    }
    if (badCase === "prose_around") {
      return ok({
        output: [{ type: "message", content: [{ type: "output_text", text: prose(input) }] }],
      });
    }
    if (badCase === "refusal") {
      return ok({ output: [{ type: "message", content: [{ type: "refusal", refusal: "No." }] }] });
    }
    return ok({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [{ type: "function_call", name: tool, arguments: JSON.stringify(input).slice(0, 8) }],
    });
  },
  sentParameters: (body) => (body as { tools: { parameters: unknown }[] }).tools[0]?.parameters,
};

const gemini: LlmFake = {
  family: "llm",
  origin: FAKE_GATEWAY,
  path: `/v1beta/models/${MODEL}:generateContent`,
  toolCall: ({ tool, input }) =>
    ok({
      candidates: [{ content: { parts: [{ functionCall: { name: tool, args: input } }] } }],
      usageMetadata: { promptTokenCount: USAGE.tokensIn, candidatesTokenCount: USAGE.tokensOut },
    }),
  bad({ tool, input, badCase }) {
    if (badCase === "broken_json") return ok('{"candidates":[{"content":{"parts":[{"functionCall"');
    if (badCase === "prose_around") {
      return ok({ candidates: [{ content: { parts: [{ text: prose(input) }] } }] });
    }
    if (badCase === "refusal") return ok({ candidates: [{ finishReason: "SAFETY" }] });
    return ok({
      candidates: [
        {
          finishReason: "MAX_TOKENS",
          content: { parts: [{ functionCall: { name: tool, args: {} } }] },
        },
      ],
    });
  },
  sentParameters: (body) =>
    (body as { tools: { functionDeclarations: { parameters: unknown }[] }[] }).tools[0]
      ?.functionDeclarations[0]?.parameters,
};

export const FAKE_UPSTREAMS: Record<InstantEvalJudgeBackendKind, FakeUpstream> = {
  jev,
  decisions,
  systemone: { ...jev, origin: FAKE_GATEWAY },
  anthropic_messages: anthropic,
  openai_responses: openai,
  gemini_generate_content: gemini,
};

/** What a fake saw, so a test can say a refused schema sent nothing. */
export interface UpstreamLog {
  bodies: unknown[];
}

const sentText = (body: unknown): string => (typeof body === "string" ? body : "");

/** Answers every POST to the fake's path with `reply` and records each request body. */
export function installReply({
  agent,
  fake,
  reply,
}: {
  agent: MockAgent;
  fake: FakeUpstream;
  reply: FakeReply;
}): UpstreamLog {
  const log: UpstreamLog = { bodies: [] };
  agent
    .get(fake.origin)
    .intercept({ path: fake.path, method: "POST" })
    .reply(reply.status, (options) => {
      log.bodies.push(JSON.parse(sentText(options.body)) as unknown);
      return reply.body as string | object;
    })
    .persist();
  return log;
}
