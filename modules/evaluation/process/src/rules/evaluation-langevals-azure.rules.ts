/**
 * Which checks on an Azure model langevals still answers (ADR-292): every type of its own that
 * asks a model. An LLM judge goes there only when it asks nothing langevals does not know.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import {
  type EvaluatorEngine,
  isJudgeEngine,
  isLlmJudgeEvaluator,
  judgeTextOf,
  pickJudgeOptions,
  promptVariablesOf,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import { findLlmJudgeMessages } from "./evaluation-llm-judge.rules.ts";

type Settings = Readonly<Record<string, unknown>>;

/** What decides whether langevals can answer a check. */
export type LangevalsAzureCheck = Readonly<{
  evaluatorType: string;
  settings?: Settings | null | undefined;
  engine?: EvaluatorEngine | null | undefined;
  /** The files of the trace's input and output, which its captured text leaves out. */
  traceMedia?: JudgeTraceMedia | undefined;
}>;

const COMPARISON = "langevals/select_best_compare";
/** The other types of langevals that ask the model their settings name; RAGAS ones do too. */
const ASKING_TYPES: ReadonlySet<string> = new Set([
  COMPARISON,
  "langevals/pairwise_compare",
  "langevals/competitor_llm",
  "langevals/competitor_llm_function_call",
  "langevals/llm_answer_match",
  "langevals/off_topic",
  "langevals/query_resolution",
]);
/** It also asks an embeddings model there, by default OpenAI's on the server's own key. */
const EMBEDDING_CHECK = "ragas/response_relevancy";

/** The hosts of Azure's own resources, as the gateway's azure_endpoint.go lists them. */
const AZURE_RESOURCE_HOSTS = [
  ".openai.azure.com",
  ".cognitiveservices.azure.com",
  ".services.ai.azure.com",
];

/** The fields a judge fills in its prompt and langevals does not read. */
const UNREAD_FIELDS: ReadonlySet<string> = new Set(["conversation", "expected_output"]);

/** Whether the settings hold one prompt: a single message that repeats it adds nothing. */
function isPromptOnly(settings: Settings): boolean {
  const messages = findLlmJudgeMessages(settings.messages);
  return messages.every(({ content }) => messages.length === 1 && content === settings.prompt);
}

/** Whether an LLM judge holds no example, file, message or condition: langevals knows none. */
function isPlainJudge({ settings, engine, traceMedia = {} }: LangevalsAzureCheck): boolean {
  if (engine && isJudgeEngine(engine) && engine.examples?.length) return false;
  const { input, output } = traceMedia;
  if ([input, output].some((side) => side?.files.length)) return false;
  const saved = settings ?? {};
  const prompt = judgeTextOf(saved);
  const named = promptVariablesOf(prompt);
  if (named.some((name) => UNREAD_FIELDS.has(name))) return false;
  return isPromptOnly(saved) && !prompt.includes("{%");
}

/** Whether every embeddings model langevals would ask for the check is on Azure as well. */
function hasItsEmbeddings({ evaluatorType, settings }: LangevalsAzureCheck): boolean {
  if (evaluatorType !== EMBEDDING_CHECK) return true;
  const model = settings?.embeddings_model;
  return typeof model === "string" && model.startsWith("azure/");
}

/** Whether the check's model is on Azure and langevals can answer it as it did before. */
export function isLangevalsAzureCheck(check: LangevalsAzureCheck): boolean {
  const { evaluatorType, settings } = check;
  const model = settings?.model;
  if (!settings || typeof model !== "string" || !model.startsWith("azure/")) return false;
  // langevals has no call for a decision model.
  if (isDecisionModelId(model)) return false;
  if (Object.keys(pickJudgeOptions(settings)).length > 0) return false;
  if (isLlmJudgeEvaluator(evaluatorType)) return isPlainJudge(check);
  if (!hasItsEmbeddings(check)) return false;
  return evaluatorType.startsWith("ragas/") || ASKING_TYPES.has(evaluatorType);
}

/** The resource behind an address of Azure's own that ends in the v1 route; any other as it is. */
function azureResourceOf(address: string): string {
  const url = URL.parse(address);
  if (!url || url.search) return address;
  const isResource = AZURE_RESOURCE_HOSTS.some((host) => url.hostname.endsWith(host));
  return isResource && /^\/openai(\/v1)?\/*$/.test(url.pathname) ? url.origin : address;
}

/**
 * The variables langevals is sent for an Azure model. It adds its own route to an address, so an
 * address saved with /openai or /openai/v1 is cut to its resource, as in the app. Not a gateway's.
 */
export function langevalsAzureEnvOf(env: Readonly<Record<string, string>>): Record<string, string> {
  const sent = { ...env };
  for (const prefix of ["X_LITELLM_", "X_LITELLM_EMBEDDINGS_"]) {
    const address = env[`${prefix}api_base`];
    if (!address || env[`${prefix}use_azure_gateway`]) continue;
    sent[`${prefix}api_base`] = azureResourceOf(address);
  }
  return sent;
}

/** The settings langevals is sent: it knows no messages, and only its own comparison prompt. */
export function langevalsSettingsOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Settings | undefined;
}): Record<string, unknown> {
  const { messages: _messages, prompt, ...rest } = settings ?? {};
  // The two slots of the older pairwise comparison, which this one would send unfilled.
  const isUnfilled =
    evaluatorType === COMPARISON &&
    typeof prompt === "string" &&
    prompt.includes("{candidate_a_output}") &&
    !prompt.includes("{candidates}");
  return prompt === undefined || isUnfilled ? rest : { ...rest, prompt };
}
