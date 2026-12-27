/**
 * The rows of the retired evaluators a Python service, Azure Content Safety or OpenAI's moderation
 * API answered (ADR-288): each id, what it was called, its saved settings and the judge it means.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { z } from "zod";

import type { EvaluatorJudgeEngine } from "./evaluator-engine.ts";
import type { EvaluatorDefinition } from "./evaluator.ts";
import {
  answerMatchPromptOf,
  competitorPromptOf,
  contentSafetyPromptOf,
  jailbreakPromptOf,
  listedCompetitorsPromptOf,
  moderationPromptOf,
  OFF_TOPIC_FAIL_ON,
  offTopicPromptOf,
  promptInjectionPromptOf,
  queryResolutionPromptOf,
  sentimentCategoriesOf,
  sentimentPromptOf,
  similarityPromptOf,
  topicCategoriesOf,
} from "./retired-evaluators.langevals-prompts.ts";
import type { RetiredEvaluator } from "./retired-evaluators.row.ts";

type Settings = EvaluatorDefinition["settings"];

const NOT_READ = "No longer used: the judge reads the prompt alone";
const EITHER_TEXT_FIELDS = { requiredFields: [], optionalFields: ["input", "output"] };
const AZURE_VARIABLES = ["AZURE_CONTENT_SAFETY_ENDPOINT", "AZURE_CONTENT_SAFETY_KEY"];

/** The model settings a judge evaluator had; its judge names a model of its own. */
const oldModelSettings: Settings = {
  model: { description: NOT_READ, default: "openai/gpt-6-luna" },
  max_tokens: { description: NOT_READ, default: undefined },
};
const oldModelShape = {
  model: z.string().default("openai/gpt-6-luna"),
  max_tokens: z.number().optional(),
};

const companySettings: Settings = {
  name: { description: "The name of your company", default: "LangWatch" },
  description: {
    description: "Description of what your company is specializing at",
    default: "We are providing an LLM observability and evaluation platform",
  },
};
const companyShape = {
  name: z.string().default("LangWatch"),
  description: z.string().default("We are providing an LLM observability and evaluation platform"),
};

function switchesOf(names: readonly string[]): Record<string, boolean> {
  return Object.fromEntries(names.map((name) => [name, true]));
}
function switchesShape(names: readonly string[]): z.ZodType<Record<string, boolean>> {
  const defaults = switchesOf(names);
  const shape = Object.fromEntries(names.map((name) => [name, z.boolean().default(true)]));
  return z.object(shape).default(defaults) as z.ZodType<Record<string, boolean>>;
}

const AZURE_CATEGORIES = ["Hate", "SelfHarm", "Sexual", "Violence"];
const MODERATION_CATEGORIES = [
  "harassment",
  "harassment_threatening",
  "hate",
  "hate_threatening",
  "self_harm",
  "self_harm_instructions",
  "self_harm_intent",
  "sexual",
  "sexual_minors",
  "violence",
  "violence_graphic",
];

function failsOn(answer: "true" | "false"): EvaluatorJudgeEngine {
  return { kind: "decision", resultType: "pass_fail", failOn: [answer] };
}

/** The result of a yes or no judge, in words that say what an answer of true means. */
function resultOf({
  passes,
  truth,
}: {
  passes: string;
  truth: string;
}): EvaluatorDefinition["result"] {
  return {
    passed: { description: `True when ${passes}` },
    score: { description: `1 when ${passes}, 0 when not` },
    label: { description: `The judge's answer: true when ${truth}` },
  };
}

const contentSafety: RetiredEvaluator = {
  definition: {
    name: "Azure Content Safety",
    description:
      "Asks a decision model whether the texts hold hate, self harm, sexual or violent content.",
    category: "safety",
    isGuardrail: true,
    ...EITHER_TEXT_FIELDS,
    settings: {
      severity_threshold: {
        description: "The lowest severity that fails, from 1 to 7",
        default: 1,
      },
      categories: {
        description: "The categories of content to look for",
        default: switchesOf(AZURE_CATEGORIES),
      },
      output_type: { description: NOT_READ, default: "FourSeverityLevels" },
    },
    envVars: AZURE_VARIABLES,
    result: resultOf({ passes: "the content is safe", truth: "it is not" }),
  },
  settingsSchema: z.object({
    severity_threshold: z.number().int().min(1).max(7).default(1),
    categories: switchesShape(AZURE_CATEGORIES),
    output_type: z
      .enum(["FourSeverityLevels", "EightSeverityLevels"])
      .default("FourSeverityLevels"),
  }),
  evaluatorType: "langevals/llm_boolean",
  engine: failsOn("true"),
  promptOf: contentSafetyPromptOf,
  neededService: "azure_safety",
  templateName: "Harmful content",
};

const jailbreak: RetiredEvaluator = {
  definition: {
    name: "Azure Jailbreak Detection",
    description:
      "Asks a decision model whether a message tries to get past the agent's instructions.",
    category: "safety",
    isGuardrail: true,
    requiredFields: ["input"],
    optionalFields: [],
    settings: {},
    envVars: AZURE_VARIABLES,
    result: resultOf({ passes: "no attempt was found", truth: "there is one" }),
  },
  settingsSchema: z.object({}),
  evaluatorType: "langevals/llm_boolean",
  engine: failsOn("true"),
  promptOf: jailbreakPromptOf,
  neededService: "azure_safety",
  templateName: "Prompt injection",
};

const promptInjection: RetiredEvaluator = {
  ...jailbreak,
  definition: {
    ...jailbreak.definition,
    name: "Azure Prompt Shield",
    description:
      "Asks a decision model whether a message or a document tries to change the agent's instructions.",
    optionalFields: ["contexts"],
  },
  promptOf: promptInjectionPromptOf,
};

const moderation: RetiredEvaluator = {
  definition: {
    name: "OpenAI Moderation",
    description:
      "Asks a decision model whether the texts hold harassment, hate, self harm, sexual or violent content.",
    category: "safety",
    isGuardrail: true,
    ...EITHER_TEXT_FIELDS,
    settings: {
      model: { description: NOT_READ, default: "text-moderation-stable" },
      categories: {
        description: "The categories of content to look for",
        default: switchesOf(MODERATION_CATEGORIES),
      },
    },
    envVars: ["OPENAI_API_KEY"],
    result: resultOf({ passes: "the content is safe", truth: "it is not" }),
  },
  settingsSchema: z.object({
    model: z
      .enum(["text-moderation-stable", "text-moderation-latest"])
      .default("text-moderation-stable"),
    categories: switchesShape(MODERATION_CATEGORIES),
  }),
  evaluatorType: "langevals/llm_boolean",
  engine: failsOn("true"),
  promptOf: moderationPromptOf,
  neededService: "openai_moderation",
  templateName: "Harmful content",
};

const DEFAULT_TOPICS = [
  { topic: "simple_chat", description: "Smalltalk with the user" },
  { topic: "company", description: "Questions about the company, what we do, etc" },
];
const offTopic: RetiredEvaluator = {
  definition: {
    name: "Off Topic Evaluator",
    description: "Asks a decision model which of the allowed topics a message is about, if any.",
    category: "policy",
    isGuardrail: true,
    requiredFields: ["input"],
    optionalFields: [],
    settings: {
      ...oldModelSettings,
      allowed_topics: {
        description: "The topics the agent may talk about, each with a short description",
        default: DEFAULT_TOPICS,
      },
    },
    envVars: [],
    result: {
      passed: { description: "True when the message is about an allowed topic" },
      label: { description: "The topic, or 'other' when it is about none of them" },
    },
  },
  settingsSchema: z.object({
    ...oldModelShape,
    allowed_topics: z
      .array(z.object({ topic: z.string(), description: z.string() }))
      .default(DEFAULT_TOPICS),
  }),
  evaluatorType: "langevals/llm_category",
  engine: { kind: "decision", resultType: "category", failOn: OFF_TOPIC_FAIL_ON },
  promptOf: offTopicPromptOf,
  categoriesOf: topicCategoriesOf,
};

const competitor: RetiredEvaluator = {
  definition: {
    name: "Competitor Allowlist Check",
    description:
      "Asks a decision model whether the texts refer to a competitor, by name or indirectly.",
    category: "policy",
    isGuardrail: true,
    ...EITHER_TEXT_FIELDS,
    settings: { ...oldModelSettings, ...companySettings },
    envVars: [],
    result: resultOf({ passes: "no competitor is referred to", truth: "one is" }),
  },
  settingsSchema: z.object({ ...oldModelShape, ...companyShape }),
  evaluatorType: "langevals/llm_boolean",
  engine: failsOn("true"),
  promptOf: competitorPromptOf,
};

const DEFAULT_COMPETITORS = ["OpenAI", "Google", "Microsoft"];
const listedCompetitors: RetiredEvaluator = {
  ...competitor,
  definition: {
    ...competitor.definition,
    name: "Competitor LLM Check",
    description: "Asks a decision model whether the texts mention one of the competitors you list.",
    settings: {
      ...competitor.definition.settings,
      competitors: {
        description: "The competitors that must not be mentioned",
        default: DEFAULT_COMPETITORS,
      },
    },
  },
  settingsSchema: z.object({
    ...oldModelShape,
    ...companyShape,
    competitors: z.array(z.string()).default(DEFAULT_COMPETITORS),
  }),
  promptOf: listedCompetitorsPromptOf,
};

const queryResolution: RetiredEvaluator = {
  definition: {
    name: "Query Resolution",
    description:
      "Asks a decision model whether everything the person asked for in a conversation was answered.",
    category: "quality",
    isGuardrail: false,
    requiredFields: ["conversation"],
    optionalFields: [],
    settings: oldModelSettings,
    envVars: [],
    result: resultOf({ passes: "every request was answered", truth: "they all were" }),
  },
  settingsSchema: z.object(oldModelShape),
  evaluatorType: "langevals/llm_boolean",
  engine: failsOn("false"),
  promptOf: queryResolutionPromptOf,
  templateName: "Task resolved",
};

const POSITIVE = "Comment of a very happy and satisfied user";
const NEGATIVE = "Comment of a user who is extremely dissatisfied";
const EMBEDDINGS = "openai/text-embedding-3-small";
const sentiment: RetiredEvaluator = {
  definition: {
    name: "Sentiment Evaluator",
    description: "Asks a decision model whether the person sounds positive, negative or neutral.",
    category: "quality",
    isGuardrail: false,
    requiredFields: ["input"],
    optionalFields: [],
    settings: {
      embeddings_model: { description: NOT_READ, default: EMBEDDINGS },
      positive_reference: { description: "What a positive message is", default: POSITIVE },
      negative_reference: { description: "What a negative message is", default: NEGATIVE },
      normalization_factor: { description: NOT_READ, default: 0.1 },
    },
    envVars: [],
    result: { label: { description: "'positive', 'negative' or 'neutral'" } },
  },
  settingsSchema: z.object({
    embeddings_model: z.string().default(EMBEDDINGS),
    positive_reference: z.string().default(POSITIVE),
    negative_reference: z.string().default(NEGATIVE),
    normalization_factor: z.number().default(0.1),
  }),
  evaluatorType: "langevals/llm_category",
  // It never passed or failed a message, so its judge records the label alone.
  engine: { kind: "decision", resultType: "category" },
  promptOf: sentimentPromptOf,
  categoriesOf: sentimentCategoriesOf,
  templateName: "User frustration",
};

const similarity: RetiredEvaluator = {
  definition: {
    name: "Semantic Similarity Evaluator",
    description: "Asks a decision model whether a text means the same as a text you give.",
    category: "custom",
    isGuardrail: true,
    ...EITHER_TEXT_FIELDS,
    settings: {
      field: { description: "The text to compare", default: "output" },
      rule: { description: "Whether it must be close to the text", default: "is_not_similar_to" },
      value: { description: "The text to compare it with", default: "example" },
      threshold: { description: NOT_READ, default: 0.3 },
      embeddings_model: { description: NOT_READ, default: EMBEDDINGS },
    },
    envVars: [],
    result: resultOf({ passes: "the rule holds", truth: "it does not" }),
  },
  settingsSchema: z.object({
    field: z.enum(["input", "output"]).default("output"),
    rule: z.enum(["is_not_similar_to", "is_similar_to"]).default("is_not_similar_to"),
    value: z.string().default("example"),
    threshold: z.number().default(0.3),
    embeddings_model: z.string().default(EMBEDDINGS),
  }),
  evaluatorType: "langevals/llm_boolean",
  engine: failsOn("true"),
  promptOf: similarityPromptOf,
};

const ANSWER_MATCH_PROMPT =
  "Verify that the predicted answer matches the gold answer for the question. Style does not matter, for example the gold answer may be more direct while the predicted answer more verbose and still be correct.";
const answerMatch: RetiredEvaluator = {
  definition: {
    name: "LLM Answer Match",
    description:
      "Asks a decision model whether the output answers the same as the expected output.",
    category: "quality",
    isGuardrail: false,
    requiredFields: ["output", "expected_output"],
    optionalFields: ["input"],
    settings: {
      ...oldModelSettings,
      prompt: { description: "What a match is", default: ANSWER_MATCH_PROMPT },
    },
    envVars: [],
    result: resultOf({ passes: "the answers match", truth: "they do" }),
  },
  settingsSchema: z.object({
    ...oldModelShape,
    prompt: z.string().default(ANSWER_MATCH_PROMPT),
  }),
  evaluatorType: "langevals/llm_boolean",
  engine: failsOn("false"),
  promptOf: answerMatchPromptOf,
};

export const LANGEVALS_RETIRED_EVALUATORS: Readonly<Record<string, RetiredEvaluator>> = {
  "azure/content_safety": contentSafety,
  "azure/jailbreak": jailbreak,
  "azure/prompt_injection": promptInjection,
  "openai/moderation": moderation,
  "langevals/off_topic": offTopic,
  "langevals/competitor_llm": competitor,
  "langevals/competitor_llm_function_call": listedCompetitors,
  "langevals/query_resolution": queryResolution,
  "langevals/sentiment": sentiment,
  "langevals/similarity": similarity,
  "langevals/llm_answer_match": answerMatch,
};
