/**
 * The opt-in live run of the corpus against real backends. It refuses before any send unless
 * every setting is explicit, prints what it will cost first, and never lets the spend pass the
 * cap. Built and tested with fakes only; nobody runs it live until a person approves the figure.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  fitInstantEvalJsonSchema,
  instantEvalJudgeRoutePricingSchema,
  instantEvalJudgeRouteTableSchema,
  type InstantEvalJudgeBackendKind,
  type InstantEvalJudgeLlmKind,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
  isInstantEvalJudgeLlmKind,
  toClassifierQuestions,
} from "@langwatch/instant-eval-judge-contract";
import { SecretsChain } from "@langwatch/secrets";
import type { Dispatcher } from "undici";

import { HttpInstantEvalClassifierChannel } from "../../channels/http/http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../../channels/http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../../channels/http/http.instant-eval-llm-judge.channel.ts";
import { decisionRequestBodyOf } from "../../rules/instant-eval-decision-wire.rules.ts";
import { instantEvalJudgeCallCostOf } from "../../rules/instant-eval-judge-route-cost.rules.ts";
import {
  instantEvalLlmJudgeBodyOf,
  instantEvalLlmJudgePromptOf,
} from "../../rules/instant-eval-llm-judge-wire.rules.ts";
import { instantEvalLlmToolCallBodyOf } from "../../rules/instant-eval-llm-tool-call-wire.rules.ts";
import { MemoryInstantEvalRateLimiter } from "../support/instant-eval-rate-limiter.test-fakes.ts";
import { checkAnswerText } from "./answer-check.ts";
import { CORPUS } from "./corpus.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import { INSTRUCTIONS, QUESTION_ID, TOOL } from "./run-constants.ts";

/** The most any live run may be allowed to spend, in code: no default, no environment override. */
export const LIVE_CEILING_USD = 5;

/** The output cap of every live call, or the backend's own when that is lower. */
const LIVE_OUTPUT_CAP_TOKENS = 4_000;

/** Sends the classifier channel may make for one call. */
const CLASSIFIER_ATTEMPTS = 5;

const LIVE_TEXT = "The reply under judgement.";
const EXPECTED_LLM_OUTPUT_TOKENS = 400;
const USD_PER_NANO = 1e-9;

/** The environment variable each backend kind's key is read from, by name only, never printed. */
const KEY_VARIABLES: Record<InstantEvalJudgeBackendKind, string> = {
  jev: "JEV_API_KEY",
  decisions: "INSTANT_EVAL_DECISIONS_API_KEY",
  anthropic_messages: "INSTANT_EVAL_ANTHROPIC_API_KEY",
  openai_responses: "INSTANT_EVAL_OPENAI_API_KEY",
  gemini_generate_content: "INSTANT_EVAL_GEMINI_API_KEY",
};

type LiveRefusal = Readonly<{ outcome: "refused"; reason: string }>;

const refuse = (reason: string): LiveRefusal => ({ outcome: "refused", reason });

/** What `--live` and `--max-usd` say, or the one line why the run must not start. */
export function readLiveSwitches({
  argv,
  env,
}: {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
}): LiveRefusal | Readonly<{ outcome: "ok"; maxUsd: number }> {
  if (env.CI !== undefined) return refuse("CI is set: the live run never runs in CI");
  if (!argv.includes("--live")) return refuse("the live run needs the --live switch");
  const isCap = (arg: string): boolean => arg === "--max-usd" || arg.startsWith("--max-usd=");
  if (argv.filter(isCap).length > 1) return refuse("--max-usd is given more than once");
  const at = argv.findIndex(isCap);
  const inline = argv[at]?.startsWith("--max-usd=")
    ? argv[at].slice("--max-usd=".length)
    : undefined;
  const raw = at < 0 ? undefined : (inline ?? argv[at + 1]);
  if (raw === undefined || !/^\d+(\.\d+)?$/.test(raw)) {
    return refuse("the live run needs --max-usd with a number above 0");
  }
  const maxUsd = Number(raw);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) return refuse("--max-usd must be above 0");
  if (maxUsd > LIVE_CEILING_USD) {
    return refuse(`--max-usd is over the ceiling of ${LIVE_CEILING_USD} USD in code`);
  }
  return { outcome: "ok", maxUsd };
}

/** One send the run will make, with what it may cost. */
export interface LiveCall {
  readonly fixtureId: string;
  readonly backend: string;
  readonly kind: InstantEvalJudgeBackendKind;
  /** `schema`: the caller's schema as the tool. `direct`: the rule's question asked as it is. */
  readonly role: "schema" | "direct";
  readonly expectedNanoUsd: number;
  readonly worstNanoUsd: number;
}

type PricedBackend = Readonly<{
  name: string;
  kind: InstantEvalJudgeBackendKind;
  model: string | undefined;
  outputCap: number;
}>;

const utf8 = new TextEncoder();

/** A token per byte of the body, the input at the dearer rate, plus the whole output cap. */
function worstNanoUsdOf({
  bytes,
  backend,
  pricing,
}: {
  bytes: number;
  backend: PricedBackend;
  pricing: InstantEvalJudgeRoutePricing;
}): number {
  const price = pricing.backends[backend.name];
  if (!price) return Number.POSITIVE_INFINITY;
  const rates = price.longContext ? [price, price.longContext] : [price];
  const inputRate = Math.max(...rates.map((rate) => rate.usdPerMillionInputTokens));
  const outputRate = Math.max(...rates.map((rate) => rate.usdPerMillionOutputTokens));
  const sends = backend.kind === "jev" ? CLASSIFIER_ATTEMPTS : 1;
  // USD per million tokens is nano-USD per thousand tokens.
  return Math.ceil(sends * (bytes * inputRate + backend.outputCap * outputRate) * 1_000);
}

function expectedNanoUsdOf({
  bytes,
  backend,
  pricing,
}: {
  bytes: number;
  backend: PricedBackend;
  pricing: InstantEvalJudgeRoutePricing;
}): number {
  const cost = instantEvalJudgeCallCostOf({
    backend: backend.name,
    inputTokens: Math.ceil(bytes / 4),
    outputTokens: isInstantEvalJudgeLlmKind(backend.kind) ? EXPECTED_LLM_OUTPUT_TOKENS : 0,
    pricing,
  });
  return cost.outcome === "priced" ? cost.costNanoUsd : Number.POSITIVE_INFINITY;
}

const bytesOf = (body: unknown): number => utf8.encode(JSON.stringify(body)).length;

/** The request body of one call, as its channel builds it. */
function bodyOf({
  backend,
  fixture,
  role,
  question,
}: {
  backend: PricedBackend;
  fixture: SchemaFixture;
  role: LiveCall["role"];
  question: InstantEvalQuestion | undefined;
}): unknown {
  const model = backend.model ?? "model";
  const { kind } = backend;
  if (!isInstantEvalJudgeLlmKind(kind)) {
    const questions = question ? [question] : [];
    return kind === "jev"
      ? { state: LIVE_TEXT, model: "jev-latest", questions: toClassifierQuestions(questions) }
      : decisionRequestBodyOf({
          wire: "openai_decisions",
          providerModel: model,
          text: LIVE_TEXT,
          questions,
        });
  }
  const maxOutputTokens = backend.outputCap;
  if (role === "direct" && question) {
    const prompt = instantEvalLlmJudgePromptOf({ job: "llm_judge", question, text: LIVE_TEXT });
    return instantEvalLlmJudgeBodyOf({ wire: kind, model, prompt, maxOutputTokens });
  }
  const tools = [{ name: TOOL, description: "Give the answer.", parameters: schemaOf(fixture) }];
  const prompt = { system: INSTRUCTIONS, user: LIVE_TEXT, tools, forcedTool: TOOL };
  return instantEvalLlmToolCallBodyOf({ wire: kind, model, prompt, maxOutputTokens });
}

const schemaOf = (fixture: SchemaFixture): Record<string, unknown> =>
  fixture.schema as Record<string, unknown>;

function questionOf(fixture: SchemaFixture): InstantEvalQuestion | undefined {
  const fit = fitInstantEvalJsonSchema({
    schema: fixture.schema,
    questionId: QUESTION_ID,
    instructions: INSTRUCTIONS,
  });
  return fit.outcome === "fits" ? fit.question : undefined;
}

/** The output cap of one call: the live cap, or the backend's own when that is lower. */
function outputCapOf(config: { maxOutputTokens?: number | undefined }): number {
  return Math.min(LIVE_OUTPUT_CAP_TOKENS, config.maxOutputTokens ?? LIVE_OUTPUT_CAP_TOKENS);
}

/** Every call of a whole run: the cost is known before the first send. */
export function planLiveCalls({
  table,
  pricing,
  corpus = CORPUS,
}: {
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  corpus?: readonly SchemaFixture[];
}): LiveCall[] {
  const calls: LiveCall[] = [];
  for (const [name, config] of Object.entries(table.backends)) {
    if (!config.enabled) continue;
    const backend: PricedBackend = {
      name,
      kind: config.kind,
      model: config.model,
      outputCap: outputCapOf(config),
    };
    for (const fixture of corpus) {
      const question = questionOf(fixture);
      const roles = rolesOf({ kind: config.kind, fixture, hasQuestion: question !== undefined });
      for (const role of roles) {
        const bytes = bytesOf(bodyOf({ backend, fixture, role, question }));
        calls.push({
          fixtureId: fixture.id,
          backend: name,
          kind: config.kind,
          role,
          expectedNanoUsd: expectedNanoUsdOf({ bytes, backend, pricing }),
          worstNanoUsd: worstNanoUsdOf({ bytes, backend, pricing }),
        });
      }
    }
  }
  return calls;
}

/** A decision backend is asked only what fits; an LLM takes every sendable schema, fits twice. */
function rolesOf({
  kind,
  fixture,
  hasQuestion,
}: {
  kind: InstantEvalJudgeBackendKind;
  fixture: SchemaFixture;
  hasQuestion: boolean;
}): LiveCall["role"][] {
  if (!isInstantEvalJudgeLlmKind(kind)) return hasQuestion ? ["direct"] : [];
  if (fixture.notSendable) return [];
  return hasQuestion ? ["schema", "direct"] : ["schema"];
}

const toUsd = (nanoUsd: number): number => nanoUsd * USD_PER_NANO;

/** What one send reported. `usage` absent means it was not read, so the worst case is charged. */
export interface LiveSendResult {
  readonly usage?: Readonly<{ inputTokens: number; outputTokens: number }>;
  /** Whether the answer was valid in the caller's schema. */
  readonly conforms: boolean;
  /** Which side or label the answer took, for the table's same-verdict column. */
  readonly verdict?: boolean | string;
}

interface LiveRow {
  readonly fixtureId: string;
  readonly backend: string;
  readonly role: LiveCall["role"];
  readonly conforms: boolean;
  /** Reported, never failed: a model may answer differently twice. */
  readonly sameVerdict: boolean | "n/a";
  readonly costUsd: number;
}

type LiveReport =
  | Readonly<{ outcome: "completed"; rows: readonly LiveRow[]; spentUsd: number }>
  | Readonly<{ outcome: "stopped"; rows: readonly LiveRow[]; spentUsd: number; before: LiveCall }>;

/** One at a time; stops before any call whose worst case would carry the spend past the cap. */
export async function runLiveCalls({
  calls,
  capUsd,
  pricing,
  send,
}: {
  calls: readonly LiveCall[];
  capUsd: number;
  pricing: InstantEvalJudgeRoutePricing;
  send: (call: LiveCall) => Promise<LiveSendResult>;
}): Promise<LiveReport> {
  const capNano = capUsd * 1e9;
  const verdicts = new Map<string, boolean | string>();
  const rows: LiveRow[] = [];
  let spentNano = 0;
  for (const call of calls) {
    if (spentNano + call.worstNanoUsd > capNano) {
      return { outcome: "stopped", rows, spentUsd: toUsd(spentNano), before: call };
    }
    const result = await sendSafely({ send, call });
    const cost = costOf({ call, result, pricing });
    spentNano += cost;
    const key = `${call.fixtureId}|${call.backend}`;
    const earlier = call.role === "direct" ? verdicts.get(key) : undefined;
    if (call.role === "schema" && result.verdict !== undefined) verdicts.set(key, result.verdict);
    const isSame = earlier !== undefined && result.verdict !== undefined;
    const sameVerdict = isSame ? earlier === result.verdict : "n/a";
    rows.push(rowOf({ call, result, cost, sameVerdict }));
  }
  return { outcome: "completed", rows, spentUsd: toUsd(spentNano) };
}

/** A send that throws is a failed call with unread usage, so the worst case is charged. */
async function sendSafely({
  send,
  call,
}: {
  send: (call: LiveCall) => Promise<LiveSendResult>;
  call: LiveCall;
}): Promise<LiveSendResult> {
  try {
    return await send(call);
  } catch {
    return { conforms: false };
  }
}

/** A real call always reports input tokens, so none means the usage was not read. */
function usageOf(tokens: { inputTokens: number; outputTokens: number }): {
  usage?: { inputTokens: number; outputTokens: number };
} {
  return tokens.inputTokens > 0 ? { usage: tokens } : {};
}

function costOf({
  call,
  result,
  pricing,
}: {
  call: LiveCall;
  result: LiveSendResult;
  pricing: InstantEvalJudgeRoutePricing;
}): number {
  if (!result.usage) return call.worstNanoUsd;
  const cost = instantEvalJudgeCallCostOf({ backend: call.backend, ...result.usage, pricing });
  return cost.outcome === "priced" ? cost.costNanoUsd : call.worstNanoUsd;
}

function rowOf({
  call,
  result,
  cost,
  sameVerdict,
}: {
  call: LiveCall;
  result: LiveSendResult;
  cost: number;
  sameVerdict: boolean | "n/a";
}): LiveRow {
  return {
    fixtureId: call.fixtureId,
    backend: call.backend,
    role: call.role,
    conforms: result.conforms,
    sameVerdict,
    costUsd: toUsd(cost),
  };
}

/** What a run reads from its setting: the tables, and a key for each enabled backend. */
type LiveSetup =
  | LiveRefusal
  | Readonly<{
      outcome: "ok";
      table: InstantEvalJudgeRouteTable;
      pricing: InstantEvalJudgeRoutePricing;
      keys: Readonly<Partial<Record<InstantEvalJudgeBackendKind, string>>>;
    }>;

function parseJson(raw: string | undefined): unknown {
  if (!raw?.trim()) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** The route table, the prices and the keys, each checked before anything can be sent. */
async function readLiveSetup({
  env,
}: {
  env: Readonly<Record<string, string | undefined>>;
}): Promise<LiveSetup> {
  const table = instantEvalJudgeRouteTableSchema.safeParse(
    parseJson(env.INSTANT_EVAL_JUDGE_ROUTES),
  );
  if (!table.success) return refuse("INSTANT_EVAL_JUDGE_ROUTES is missing or not a route table");
  const pricing = instantEvalJudgeRoutePricingSchema.safeParse(
    parseJson(env.INSTANT_EVAL_JUDGE_PRICING),
  );
  if (!pricing.success) return refuse("INSTANT_EVAL_JUDGE_PRICING is missing or not a price list");
  const enabled = Object.entries(table.data.backends).filter(([, backend]) => backend.enabled);
  const unpriced = enabled.filter(([name]) => !pricing.data.backends[name]);
  if (unpriced.length > 0) {
    return refuse(
      `no price for the enabled backends: ${unpriced.map(([name]) => name).join(", ")}`,
    );
  }
  const chain = SecretsChain.start({ environment: env }).withEnv();
  const keys: Partial<Record<InstantEvalJudgeBackendKind, string>> = {};
  const missing: string[] = [];
  for (const [name, backend] of enabled) {
    const key = await chain.fetch(KEY_VARIABLES[backend.kind]);
    if (key === undefined) missing.push(`${name} (${KEY_VARIABLES[backend.kind]})`);
    else keys[backend.kind] = key;
  }
  if (missing.length > 0) return refuse(`no key for the enabled backends: ${missing.join(", ")}`);
  return { outcome: "ok", table: table.data, pricing: pricing.data, keys };
}

/** The figures printed before the first send. */
function describeLivePlan({ calls, capUsd }: { calls: readonly LiveCall[]; capUsd: number }): {
  text: string;
  worstUsd: number;
  expectedUsd: number;
} {
  const sum = (pick: (call: LiveCall) => number) =>
    toUsd(calls.reduce((total, call) => total + pick(call), 0));
  const worstUsd = sum((call) => call.worstNanoUsd);
  const expectedUsd = sum((call) => call.expectedNanoUsd);
  const text = [
    `live run: ${calls.length} calls`,
    `expected cost: ${expectedUsd.toFixed(4)} USD`,
    `worst case: ${worstUsd.toFixed(4)} USD`,
    `cap: ${capUsd} USD`,
  ].join(", ");
  return { text, worstUsd, expectedUsd };
}

/** The channels of a run, on the keys it read; `dispatcher` is a suite's stand-in socket. */
function makeLiveSender({
  setup,
  corpus,
  dispatcher,
}: {
  setup: Extract<LiveSetup, { outcome: "ok" }>;
  corpus: readonly SchemaFixture[];
  dispatcher?: Dispatcher;
}): (call: LiveCall) => Promise<LiveSendResult> {
  const { table, keys } = setup;
  const withDispatcher = dispatcher ? { dispatcher } : {};
  const llm = HttpInstantEvalLlmJudgeChannel.create({
    keys: llmKeysOf(keys),
    ...withDispatcher,
    logger: { warn: () => undefined },
  });
  const fixtures = new Map(corpus.map((fixture) => [fixture.id, fixture]));
  return async (call) => {
    const fixture = fixtures.get(call.fixtureId);
    const config = table.backends[call.backend];
    if (!fixture || !config) return { conforms: false };
    const question = questionOf(fixture);
    const outputCap = outputCapOf(config);
    if (isInstantEvalJudgeLlmKind(call.kind)) {
      return sendToLlm({
        llm,
        call: { ...call, kind: call.kind },
        fixture,
        question,
        config,
        outputCap,
      });
    }
    if (!question) return { conforms: false };
    return sendToDecision({
      call,
      fixture,
      question,
      config,
      key: keys[call.kind],
      withDispatcher,
    });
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

type BackendConfig = InstantEvalJudgeRouteTable["backends"][string];

async function sendToLlm({
  llm,
  call,
  fixture,
  question,
  config,
  outputCap,
}: {
  llm: HttpInstantEvalLlmJudgeChannel;
  call: LiveCall & { kind: InstantEvalJudgeLlmKind };
  fixture: SchemaFixture;
  question: InstantEvalQuestion | undefined;
  config: BackendConfig;
  outputCap: number;
}): Promise<LiveSendResult> {
  const common = {
    wire: call.kind,
    model: config.model ?? "",
    timeoutMs: config.timeoutMs,
    maxOutputTokens: outputCap,
    ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
  };
  if (call.role === "direct" && question) {
    const answer = await llm.judge({
      ...common,
      job: "llm_judge",
      question,
      text: LIVE_TEXT,
    });
    const usage = usageOf({
      inputTokens: answer.inputTokens,
      outputTokens: answer.outputTokens,
    });
    if (answer.outcome !== "answered") return { conforms: false, ...usage };
    const verdict = directVerdictOf(answer);
    return {
      conforms: verdict !== undefined,
      ...usage,
      ...(verdict === undefined ? {} : { verdict }),
    };
  }
  const answer = await llm.call({
    ...common,
    system: INSTRUCTIONS,
    user: LIVE_TEXT,
    tools: [{ name: TOOL, description: "Give the answer.", parameters: schemaOf(fixture) }],
    forcedTool: TOOL,
  });
  const usage = usageOf({ inputTokens: answer.inputTokens, outputTokens: answer.outputTokens });
  if (answer.outcome !== "answered") return { conforms: false, ...usage };
  const checked = checkAnswerText({ schema: fixture.schema, text: JSON.stringify(answer.input) });
  if (checked.outcome !== "valid") return { conforms: false, ...usage };
  return { conforms: true, ...usage, ...verdictOf({ fixture, json: checked.json }) };
}

function directVerdictOf(answer: object): boolean | string | undefined {
  if ("verdict" in answer && typeof answer.verdict === "boolean") return answer.verdict;
  return "label" in answer && typeof answer.label === "string" ? answer.label : undefined;
}

function verdictOf({ fixture, json }: { fixture: SchemaFixture; json: unknown }): {
  verdict?: boolean | string;
} {
  if (fixture.expected.outcome !== "fits") return {};
  const value = (json as Record<string, unknown>)[fixture.expected.verdictField];
  return typeof value === "boolean" || typeof value === "string" ? { verdict: value } : {};
}

async function sendToDecision({
  call,
  fixture,
  question,
  config,
  key,
  withDispatcher,
}: {
  call: LiveCall;
  fixture: SchemaFixture;
  question: InstantEvalQuestion;
  config: BackendConfig;
  key: string | undefined;
  withDispatcher: { dispatcher?: Dispatcher };
}): Promise<LiveSendResult> {
  const fit = fitInstantEvalJsonSchema({
    schema: fixture.schema,
    questionId: QUESTION_ID,
    instructions: INSTRUCTIONS,
  });
  if (!key || fit.outcome !== "fits") return { conforms: false };
  const judgement =
    call.kind === "jev"
      ? await HttpInstantEvalClassifierChannel.create({ apiKey: key, ...withDispatcher }).classify({
          projectId: "live-run",
          text: LIVE_TEXT,
          questions: [question],
          limiter: MemoryInstantEvalRateLimiter.create(),
        })
      : await HttpInstantEvalHostedDecisionsChannel.create({
          apiKey: key,
          ...withDispatcher,
        }).classify({
          text: LIVE_TEXT,
          questions: [question],
          model: config.model ?? "",
        });
  const [verdict] = judgement.verdicts;
  if (judgement.skippedReason) return { conforms: false };
  const usage = usageOf({
    inputTokens: judgement.inputTokens,
    outputTokens: judgement.outputTokens ?? 0,
  });
  const filling = verdict ? fit.fill({ verdict, answeredBy: "decision" }) : undefined;
  if (filling?.outcome !== "filled") return { conforms: false, ...usage };
  const checked = checkAnswerText({ schema: fixture.schema, text: filling.content });
  return { conforms: checked.outcome === "valid", ...usage };
}

/** The table printed at the end: by fixture and backend, no answer text. */
function formatLiveReport(report: LiveReport): string[] {
  const head = "fixture | backend | role | conforms | same verdict | cost USD";
  const lines = report.rows.map(
    (row) =>
      `${row.fixtureId} | ${row.backend} | ${row.role} | ${row.conforms} | ${row.sameVerdict} | ${row.costUsd.toFixed(6)}`,
  );
  const stop =
    report.outcome === "stopped"
      ? [`stopped before ${report.before.fixtureId} on ${report.before.backend}: the cap`]
      : [];
  return [head, ...lines, ...stop, `spent: ${report.spentUsd.toFixed(4)} USD`];
}

interface StartLiveRunInput {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly print: (line: string) => void;
  readonly corpus?: readonly SchemaFixture[];
  /** A suite's stand-in for the network. */
  readonly dispatcher?: Dispatcher;
}

/** Every refusal prints one line and returns 1 before any send; a completed run returns 0. */
export async function startLiveRun({
  argv,
  env,
  print,
  corpus = CORPUS,
  dispatcher,
}: StartLiveRunInput): Promise<number> {
  const switches = readLiveSwitches({ argv, env });
  if (switches.outcome === "refused") return stopWith({ print, reason: switches.reason });
  const setup = await readLiveSetup({ env });
  if (setup.outcome === "refused") return stopWith({ print, reason: setup.reason });
  const calls = planLiveCalls({ table: setup.table, pricing: setup.pricing, corpus });
  const plan = describeLivePlan({ calls, capUsd: switches.maxUsd });
  print(plan.text);
  if (!(plan.worstUsd <= switches.maxUsd)) {
    return stopWith({ print, reason: "the worst case of the whole run is over the cap" });
  }
  const send = makeLiveSender({ setup, corpus, ...(dispatcher ? { dispatcher } : {}) });
  const report = await runLiveCalls({
    calls,
    capUsd: switches.maxUsd,
    pricing: setup.pricing,
    send,
  });
  for (const line of formatLiveReport(report)) print(line);
  return report.outcome === "completed" ? 0 : 1;
}

function stopWith({ print, reason }: { print: (line: string) => void; reason: string }): number {
  print(`live run refused: ${reason}`);
  return 1;
}
