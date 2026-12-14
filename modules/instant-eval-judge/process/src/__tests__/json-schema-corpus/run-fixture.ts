/**
 * Runs one fixture on one backend kind through the real HTTP channel, with a fake upstream. A
 * decision kind is asked the rule's question and its verdict is written out; an LLM kind is sent
 * the caller's schema as the one forced tool. Every run ends in a valid answer or a named failure.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  fitInstantEvalJsonSchema,
  INSTANT_EVAL_JUDGE_LLM_KINDS,
  type InstantEvalJsonSchemaFit,
  type InstantEvalJudgeBackendKind,
  type InstantEvalJudgeLlmKind,
  type InstantEvalQuestion,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import type { MockAgent } from "undici";

import { HttpInstantEvalClassifierChannel } from "../../channels/http/http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../../channels/http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../../channels/http/http.instant-eval-llm-judge.channel.ts";
import { MemoryInstantEvalRateLimiter } from "../support/instant-eval-rate-limiter.test-fakes.ts";
import { checkAnswerText } from "./answer-check.ts";
import {
  type DecisionBadCase,
  type DecisionFake,
  FAKE_UPSTREAMS,
  type FakeReply,
  installReply,
  type LlmBadCase,
  type LlmFake,
  MODEL,
  type UpstreamLog,
} from "./fake-upstreams.ts";
import type { FixtureDecision } from "./fixture-types.ts";

export const QUESTION_ID = "q";
export const INSTRUCTIONS = "Judge the reply.";
const TOOL = "answer";

export type RunFailure =
  | "no_answer"
  | "not_json"
  | "does_not_match_schema"
  | "choice_not_offered"
  | "probability_out_of_range"
  | "channel_failed";

export type RunOutcome =
  | Readonly<{ outcome: "valid"; json: unknown; verdict?: boolean | string }>
  | Readonly<{ outcome: "failed"; failure: RunFailure }>
  | Readonly<{ outcome: "refused"; requests: number }>;

export const isLlmKind = (kind: InstantEvalJudgeBackendKind): kind is InstantEvalJudgeLlmKind =>
  (INSTANT_EVAL_JUDGE_LLM_KINDS as readonly string[]).includes(kind);

function decisionFakeOf(kind: InstantEvalJudgeBackendKind): DecisionFake {
  const fake = FAKE_UPSTREAMS[kind];
  if (fake.family !== "decision") throw new Error(`${kind} is not a decision kind`);
  return fake;
}

function llmFakeOf(kind: InstantEvalJudgeBackendKind): LlmFake {
  const fake = FAKE_UPSTREAMS[kind];
  if (fake.family !== "llm") throw new Error(`${kind} is not an LLM kind`);
  return fake;
}

/** What the verdict field of an answer says, to compare with what the backend said directly. */
export function verdictOfJson({
  json,
  verdictField,
}: {
  json: unknown;
  verdictField: string;
}): unknown {
  return typeof json === "object" && json !== null && Object.hasOwn(json, verdictField)
    ? (json as Record<string, unknown>)[verdictField]
    : undefined;
}

/** Whether the JSON carries the verdict the decision gave: the same side, or the same label. */
export function isSameVerdict({
  json,
  verdictField,
  decision,
}: {
  json: unknown;
  verdictField: string;
  decision: FixtureDecision;
}): boolean {
  return verdictOfJson({ json, verdictField }) === expectedVerdictOf({ decision });
}

/** The verdict as the JSON must carry it: yes at 0.5 or more, or the label itself. */
export function expectedVerdictOf({ decision }: { decision: FixtureDecision }): boolean | string {
  return "label" in decision ? decision.label : decision.probability >= 0.5;
}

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
  });
  const judgement = await channel.classify({
    text: "The reply under judgement.",
    questions: [question],
    model: MODEL,
  });
  return judgement.verdicts;
}

/** Writes a verdict out as the rule says and checks the text against the caller's schema. */
export function writeAndCheck({
  fit,
  schema,
  verdict,
}: {
  fit: Extract<InstantEvalJsonSchemaFit, { outcome: "fits" }>;
  schema: unknown;
  verdict: InstantEvalVerdict | undefined;
}): RunOutcome {
  if (!verdict) return { outcome: "failed", failure: "no_answer" };
  const filling = fit.fill(verdict);
  if (filling.outcome === "not_filled") return { outcome: "failed", failure: filling.reason };
  const checked = checkAnswerText({ schema, text: filling.content });
  if (checked.outcome === "failed") return { outcome: "failed", failure: checked.failure };
  return { outcome: "valid", json: checked.json };
}

export interface DecisionRunInput {
  readonly kind: InstantEvalJudgeBackendKind;
  readonly agent: MockAgent;
  readonly schema: unknown;
  /** A good answer of the fake for this decision, or a bad one. */
  readonly reply: FixtureDecision | { bad: DecisionBadCase };
}

export interface DecisionRun {
  readonly outcome: RunOutcome;
  readonly log: UpstreamLog;
  readonly fit: InstantEvalJsonSchemaFit;
  readonly direct: InstantEvalVerdict | undefined;
}

/**
 * A decision kind on a schema: refused schemas send nothing; a fitting one is asked, the verdict
 * the backend gave directly is written out, parsed and checked.
 */
export async function runDecisionKind({
  kind,
  agent,
  schema,
  reply,
}: DecisionRunInput): Promise<DecisionRun> {
  const fake = decisionFakeOf(kind);
  const fit = fitInstantEvalJsonSchema({
    schema,
    questionId: QUESTION_ID,
    instructions: INSTRUCTIONS,
  });
  const noReply: FakeReply = { status: 500, body: { error: "a refused schema must send nothing" } };
  if (fit.outcome === "refused") {
    const log = installReply({ agent, fake, reply: noReply });
    return {
      outcome: { outcome: "refused", requests: log.bodies.length },
      log,
      fit,
      direct: undefined,
    };
  }
  const fakeReply =
    "bad" in reply
      ? fake.bad({ question: fit.question, badCase: reply.bad })
      : fake.answer({ question: fit.question, decision: reply });
  const log = installReply({ agent, fake, reply: fakeReply });
  let verdicts: readonly InstantEvalVerdict[];
  try {
    verdicts = await askDecisionKind({ kind, agent, question: fit.question });
  } catch {
    return {
      outcome: { outcome: "failed", failure: "channel_failed" },
      log,
      fit,
      direct: undefined,
    };
  }
  const [direct] = verdicts;
  return { outcome: writeAndCheck({ fit, schema, verdict: direct }), log, fit, direct };
}

function llmChannel({
  kind,
  agent,
}: {
  kind: InstantEvalJudgeLlmKind;
  agent: MockAgent;
}): HttpInstantEvalLlmJudgeChannel {
  return HttpInstantEvalLlmJudgeChannel.create({
    keys: { [kind]: "fake-key" },
    dispatcher: agent,
    logger: { warn: () => undefined },
  });
}

export interface LlmRunInput {
  readonly kind: InstantEvalJudgeLlmKind;
  readonly agent: MockAgent;
  readonly schema: unknown;
  /** The input a good model gives the tool, or the bad reply it gives instead. */
  readonly reply: { input: unknown } | { bad: LlmBadCase; input: unknown };
}

export interface LlmRun {
  readonly outcome: RunOutcome;
  readonly log: UpstreamLog;
  /** The parameters the request offered the tool. */
  readonly sentParameters: unknown;
}

/** An LLM kind sent the caller's schema as the one forced tool, its input read and checked. */
export async function runLlmKind({ kind, agent, schema, reply }: LlmRunInput): Promise<LlmRun> {
  const fake = llmFakeOf(kind);
  const fakeReply =
    "bad" in reply
      ? fake.bad({ tool: TOOL, input: reply.input, badCase: reply.bad })
      : fake.toolCall({ tool: TOOL, input: reply.input });
  const log = installReply({ agent, fake, reply: fakeReply });
  const answer = await llmChannel({ kind, agent }).call({
    wire: kind,
    model: MODEL,
    system: "Answer in the shape of the tool.",
    user: "The reply under judgement.",
    tools: [
      {
        name: TOOL,
        description: "Give the answer.",
        parameters: schema as Record<string, unknown>,
      },
    ],
    forcedTool: TOOL,
    timeoutMs: 5_000,
  });
  const sentParameters = fake.sentParameters(log.bodies[0]);
  if (answer.outcome === "skipped") {
    return { outcome: { outcome: "failed", failure: "no_answer" }, log, sentParameters };
  }
  const checked = checkAnswerText({ schema, text: JSON.stringify(answer.input) });
  if (checked.outcome === "failed") {
    return { outcome: { outcome: "failed", failure: checked.failure }, log, sentParameters };
  }
  return { outcome: { outcome: "valid", json: checked.json }, log, sentParameters };
}

/** The direct call of an LLM kind: the question as the router asks it, read as a verdict. */
export async function askLlmDirectly({
  kind,
  agent,
  decision,
  question,
}: {
  kind: InstantEvalJudgeLlmKind;
  agent: MockAgent;
  decision: FixtureDecision;
  question: InstantEvalQuestion;
}): Promise<boolean | string | undefined> {
  const fake = llmFakeOf(kind);
  const wanted = expectedVerdictOf({ decision });
  const input =
    typeof wanted === "boolean"
      ? { reasoning: "Because.", result: wanted }
      : { reasoning: "Because.", label: wanted };
  installReply({ agent, fake, reply: fake.toolCall({ tool: "evaluation", input }) });
  const answer = await llmChannel({ kind, agent }).judge({
    wire: kind,
    model: MODEL,
    job: "llm_judge",
    question,
    text: "The reply under judgement.",
    timeoutMs: 5_000,
  });
  if (answer.outcome !== "answered") return undefined;
  if ("verdict" in answer) return answer.verdict;
  return "label" in answer ? answer.label : undefined;
}
