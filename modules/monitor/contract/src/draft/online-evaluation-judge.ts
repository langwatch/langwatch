/**
 * How to judge, as the online evaluation editor holds it: engine, model, prompt, answers, failing
 * answers, a decision model's questions and reasons, or inline code. Pure: reads a saved evaluator,
 * writes a draft back and checks it with the evaluator contract's rules (ADR-238, 240, 242).
 */
import {
  onlineEvaluationEstimateAsksOf,
  type OnlineEvaluationEstimateEngine,
} from "@langwatch/evaluation-contract";
import {
  type DecisionQuestion,
  type DecisionReasons,
  DECISION_QUESTIONS_MAX,
  codeEvaluatorOutputFields,
  decisionAsksCheckOf,
  decisionAsksOf,
  type EvaluatorEngine,
  type EvaluatorJudgeResultType,
  type EvaluatorTemplateJudge,
  judgeAnswersOf,
  type JudgeExample,
  judgeExamplesBytesOf,
  judgeExamplesOf,
  judgeFailOnCheckOf,
  keptJudgeExamplesOf,
  PII_DETECTION_EVALUATOR,
  promptConditionCheckOf,
  promptVariablesOf,
  QUERY_EVALUATOR_TYPE,
  readEvaluatorEngine,
  requiredPromptVariablesOf,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import {
  isDecisionModelId,
  isInstantEvalJudgedModelId,
  LANGWATCH_EVALS_MODEL_ID,
} from "@langwatch/model-provider-contract";

import { isReservedInPython, requiredCodeParametersOf } from "./online-evaluation-code-names.ts";
import {
  DEFAULT_QUERY_JUDGE,
  queryJudgeIssuesOf,
  queryJudgeOfSettings,
  queryWriteOf,
  type QueryJudge,
} from "./online-evaluation-deterministic.ts";
import {
  DEFAULT_EXACT_CHECKS,
  EXACT_CHECK_LABELS,
  type ExactChecks,
  type ExactCheckKind,
  exactCheckIssuesOf,
  exactCheckReadingOf,
  exactCheckWriteOf,
  isExactCheck,
  type OwnCodeOrigin,
} from "./online-evaluation-exact-checks.ts";
import {
  DEFAULT_PII_JUDGE,
  piiJudgeIssuesOf,
  piiJudgeOfSettings,
  piiWriteOf,
  type PiiJudge,
} from "./online-evaluation-pii.ts";
import {
  describeMissingFields,
  savedRunTypeOf,
  type SavedEvaluator,
} from "./online-evaluation-saved-evaluator.ts";

/** The engines the picker offers; "specialised" runs an evaluator the project already has. */
export const WRITABLE_ENGINES = [
  "llm_judge",
  "decision",
  "code",
  "exact_match",
  "text_rules",
  "query",
  "pii",
  "topics",
  "specialised",
] as const;
export type JudgeEngineKind = (typeof WRITABLE_ENGINES)[number];

/** How the plain-words sentence ends: who reads the variables, or the query column's result. */
export type SentenceReading =
  | Readonly<{ kind: "reads"; words: string }>
  | Readonly<{ kind: "query"; resultType: QueryJudge["resultType"]; column: string }>;

/** The sentence ending for the engine picked; no judge reads a deterministic query's column. */
export function sentenceReadingOf(judge: JudgeDraft): SentenceReading {
  if (judge.engine === "query") {
    return { kind: "query", resultType: judge.query.resultType, column: judge.query.column };
  }
  if (judge.engine === "topics") return { kind: "reads", words: "topic clustering reads" };
  if (judge.engine === "pii") return { kind: "reads", words: "PII detection reads" };
  if (judge.engine === "exact_match") return { kind: "reads", words: "the exact match reads" };
  if (judge.engine === "text_rules") return { kind: "reads", words: "the text rules read" };
  if (judge.engine === "specialised") {
    return judge.saved ? savedSentenceOf(judge) : { kind: "reads", words: "the evaluator reads" };
  }
  return { kind: "reads", words: judge.engine === "code" ? "the code reads" : "the judge reads" };
}

/** A saved deterministic evaluator reads its column; any other is said to read as it is. */
function savedSentenceOf(judge: JudgeDraft): SentenceReading {
  const run = judgeRunOf(judge);
  return run.engine === "query"
    ? sentenceReadingOf(run)
    : { kind: "reads", words: "the evaluator reads" };
}

/**
 * Every tile the picker shows, in the order the mocks draw them. Exact checks holds the checks in
 * {@link EXACT_CHECK_CHOICES}. Topic clustering groups a whole window (ADR-262), so it is offered
 * only at batch level. Workflow picks one of the project's workflow evaluators.
 */
export const ENGINE_CHOICES = [
  { kind: "llm_judge", label: "LLM judge", needs: null },
  { kind: "decision", label: "Decision model", needs: null },
  { kind: "code", label: "Code", needs: null },
  { kind: "exact_checks", label: "Exact checks", needs: null },
  { kind: "pii", label: "PII detection", needs: null },
  { kind: "topics", label: "Topic clustering", needs: "batch" },
  { kind: "specialised", label: "Workflow", needs: null },
] as const;

/** A tile of the picker: an engine of its own, or Exact checks, which holds three. */
export type EngineTile = (typeof ENGINE_CHOICES)[number]["kind"];

/** The checks inside Exact checks. Query result runs in the one-minute micro-batch (ADR-247). */
export const EXACT_CHECK_CHOICES = [
  { engine: "exact_match", label: EXACT_CHECK_LABELS.exact_match },
  { engine: "text_rules", label: EXACT_CHECK_LABELS.text_rules },
  { engine: "query", label: "Query result" },
] as const satisfies readonly Readonly<{ engine: ExactCheckKind | "query"; label: string }>[];

/** Why Query result is off where the project does not run the micro-batch. */
export const QUERY_RESULT_NEEDS_MICROBATCH =
  "Query result needs checks that run every minute, which this project does not have.";

/** The tile an engine is picked from. */
export function engineTileOf(engine: JudgeEngineKind): EngineTile {
  return isExactCheck(engine) || engine === "query" ? "exact_checks" : engine;
}

/** The field an engine keeps its model in; an engine that is not here has none to name. */
const MODEL_FIELD: Partial<Record<JudgeEngineKind, "llmModel" | "decisionModel">> = {
  llm_judge: "llmModel",
  decision: "decisionModel",
};

/** Whether the engine picked calls a model that is still to be named. */
export function needsModel(judge: JudgeDraft): boolean {
  const field = judge.engine && MODEL_FIELD[judge.engine];
  return field ? judge[field] === "" : false;
}

/** The judge on another model; one that has none stays as it is. */
export function withModel({ judge, model }: { judge: JudgeDraft; model: string }): JudgeDraft {
  const field = judge.engine && MODEL_FIELD[judge.engine];
  return field ? { ...judge, [field]: model } : judge;
}

/** The judge as the member left it: a model filled in for them is no change of theirs. */
export function withoutFilledModel({
  judge,
  filledModel,
}: {
  judge: JudgeDraft;
  filledModel: string | undefined;
}): JudgeDraft {
  const field = judge.engine && MODEL_FIELD[judge.engine];
  return field && judge[field] === filledModel ? { ...judge, [field]: "" } : judge;
}

/** Whether the engine runs without any model call, so it has no spend to cap. */
export function callsNoModel({ engine }: JudgeDraft): boolean {
  return engine === "query" || isExactCheck(engine);
}

/** Whether there are model calls to count; the member's own code is priced as making none. */
export function hasModelCalls(judge: JudgeDraft): boolean {
  return judge.engine !== "code" && !callsNoModel(judge);
}

/** Whether an engine can be picked where the editor stands. */
export function isEngineOffered({
  needs,
  isBatch,
}: {
  needs: (typeof ENGINE_CHOICES)[number]["needs"];
  isBatch: boolean;
}): boolean {
  return needs === "batch" ? isBatch : true;
}

/** Why Topic clustering is off away from batch level. */
export const TOPICS_NEED_BATCH = "Topic clustering runs only at batch level.";

/** What each engine is good for, as its tile says on hover. */
const ENGINE_PURPOSE: Readonly<Record<EngineTile, string>> = {
  llm_judge: "A model reads each trace and answers a question you write in plain words.",
  decision: "Fast, low-cost answers to simple questions, on every trace.",
  code: "Your own Python code, for exact rules such as checking a format.",
  exact_checks:
    "Checks with one right answer: the same text, rules on the text, or a query result.",
  pii: "Finds personal data such as names, emails and card numbers.",
  topics: "Groups the traces of each batch by what they are about.",
  specialised: "An evaluator built as a workflow in this project.",
};

/** What an engine's tile says on hover or focus: what it is good for, or why it is off here. */
export function engineHintOf({
  kind,
  isBatch = true,
}: {
  kind: EngineTile;
  isBatch?: boolean;
}): string {
  if (kind === "topics" && !isBatch) return TOPICS_NEED_BATCH;
  return ENGINE_PURPOSE[kind];
}

export type JudgeCategory = Readonly<{ name: string; description: string }>;

/** A decision model's extra question as the form edits it; any other shape is kept as saved. */
export type EditableQuestion = Readonly<{ id: string; kind: "boolean"; instructions: string }>;

/** One message of a judge written as messages, as the Prompts page's messages editor writes it. */
export type JudgeMessage = Readonly<{ role: "system" | "user" | "assistant"; content: string }>;

export type JudgePromptMode = "prompt" | "messages";

export type JudgeDraft = Readonly<{
  engine: JudgeEngineKind | null;
  llmModel: string;
  /** Saved without a model, so it asks the project's default one, which `llmModel` then shows. */
  isOnProjectModel?: boolean | undefined;
  decisionModel: string;
  resultType: EvaluatorJudgeResultType;
  prompt: string;
  /** An LLM judge's single prompt, or its messages; a decision model always reads the prompt. */
  promptMode: JudgePromptMode;
  messages: readonly JudgeMessage[];
  categories: readonly JudgeCategory[];
  /** The answers marked as failing; a score judge has none. */
  failOn: readonly string[];
  scoreMin: number;
  scoreMax: number;
  questions: readonly DecisionQuestion[];
  reasons: readonly string[];
  /** The corrected results an LLM judge or a decision model learns from (ADR-283). */
  examples: readonly JudgeExample[];
  code: string;
  /** Set once the code is an edited check, until the member goes back to the check. */
  ownCode?: OwnCodeOrigin;
  /** What Exact match overlooks and the rules Text rules holds. */
  exact: ExactChecks;
  /** The deterministic engine's column and how it reads. */
  query: QueryJudge;
  /** The kinds of personal data PII detection looks for, and the confidence it needs. */
  pii: PiiJudge;
  /** The project's own evaluator the evaluation runs as it is; null until one is picked. */
  saved: SavedEvaluator | null;
  /** The marks and reasons of the result types left, given back when one is picked again. */
  setAside?: Readonly<{
    failOn: Partial<Record<EvaluatorJudgeResultType, readonly string[]>>;
    reasons?: readonly string[] | undefined;
  }>;
}>;

/** The task first, then each variable under its own label, so the judge sees where each ends. */
export const DEFAULT_PROMPTS: Readonly<Record<EvaluatorJudgeResultType, string>> = {
  pass_fail:
    "Pass if the output answers what the input asks. Fail if it does not.\n\nInput:\n{{input}}\n\nOutput:\n{{output}}",
  score:
    "Score from 1 to 5 how well the output answers the input.\n1: it answers something else, or not at all\n2: it touches the question and misses most of it\n3: it answers part of the question\n4: it answers the question with a small gap\n5: it answers the whole question correctly\n\nInput:\n{{input}}\n\nOutput:\n{{output}}",
  category:
    "Say which one the output is: on-topic, off-topic or unsafe.\n\nInput:\n{{input}}\n\nOutput:\n{{output}}",
};

/** The default prompts at conversation level, which read the whole conversation. */
export const CONVERSATION_DEFAULT_PROMPTS: Readonly<Record<EvaluatorJudgeResultType, string>> = {
  pass_fail:
    "Pass if the agent resolved what the user asked. Fail if it did not.\n\nConversation:\n{{conversation}}",
  score:
    "Score from 1 to 5 how well the agent handled the conversation.\n1: the user left without any help\n2: little of what the user asked for was done\n3: part of what the user asked for was done\n4: all of it was done, with a mistake or a detour on the way\n5: all of it was done, clearly and correctly\n\nConversation:\n{{conversation}}",
  category:
    "Say how the conversation ended: resolved, escalated or abandoned.\n\nConversation:\n{{conversation}}",
};

/** Defaults earlier versions wrote, still recognised as a prompt nobody edited. */
const EARLIER_DEFAULT_PROMPTS: readonly string[] = [
  "Score from 1 to 5 how well the output answers the input.\n\nInput:\n{{input}}\n\nOutput:\n{{output}}",
  "Score from 1 to 5 how well the agent handled the conversation.\n\nConversation:\n{{conversation}}",
  "Read {{input}} and {{output}}.\nPass if the output answers what the input asks. Fail if it does not.",
  "Score from 1 to 5 how well {{output}} answers {{input}}.",
  "Read {{output}} and say which one it is: on-topic, off-topic or unsafe.",
  "Read {{conversation}}.\nPass if the agent resolved what the user asked. Fail if it did not.",
  "Score from 1 to 5 how well the agent handled {{conversation}}.",
  "Read {{conversation}} and say how it ended: resolved, escalated or abandoned.",
];

const ALL_DEFAULT_PROMPTS: readonly string[] = [
  ...Object.values(DEFAULT_PROMPTS),
  ...Object.values(CONVERSATION_DEFAULT_PROMPTS),
  ...EARLIER_DEFAULT_PROMPTS,
];

/** The default prompts of a level. */
export function defaultPromptsOf(
  level: "trace" | "conversation",
): Readonly<Record<EvaluatorJudgeResultType, string>> {
  return level === "conversation" ? CONVERSATION_DEFAULT_PROMPTS : DEFAULT_PROMPTS;
}

/** A starter's body: it passes when `variable` holds any text. */
function starterBodyOf(variable: string): string {
  return `
        # Return any subset of: passed, score, label, details.
        passed = len((${variable} or "").strip()) > 0
        return {"passed": passed, "details": "The ${variable} is empty" if not passed else ""}
`;
}

/** The starter code reading `variable`, taking `inputs`. */
function starterCodeOf({ inputs, variable }: { inputs: readonly string[]; variable: string }) {
  const parameters = inputs.map((name) => `${name}: str = None`).join(", ");
  return `class Code:\n    def __call__(self, ${parameters}):${starterBodyOf(variable)}`;
}

export const DEFAULT_CODE = starterCodeOf({ inputs: ["input", "output"], variable: "output" });

/** The code a conversation-level evaluation starts from: it reads the whole conversation. */
export const DEFAULT_CONVERSATION_CODE = starterCodeOf({
  inputs: ["conversation"],
  variable: "conversation",
});

export const DEFAULT_JUDGE: JudgeDraft = {
  engine: null,
  llmModel: "",
  decisionModel: "",
  resultType: "pass_fail",
  prompt: DEFAULT_PROMPTS.pass_fail,
  promptMode: "prompt",
  messages: [],
  categories: [],
  failOn: ["false"],
  scoreMin: 1,
  scoreMax: 5,
  questions: [],
  reasons: [],
  examples: [],
  code: DEFAULT_CODE,
  exact: DEFAULT_EXACT_CHECKS,
  query: DEFAULT_QUERY_JUDGE,
  pii: DEFAULT_PII_JUDGE,
  saved: null,
};

const LEGACY_TYPE_BY_RESULT: Readonly<Record<EvaluatorJudgeResultType, string>> = {
  pass_fail: "langevals/llm_boolean",
  score: "langevals/llm_score",
  category: "langevals/llm_category",
};
const RESULT_BY_LEGACY_TYPE: Readonly<Record<string, EvaluatorJudgeResultType>> = {
  "langevals/llm_boolean": "pass_fail",
  "langevals/llm_score": "score",
  "langevals/llm_category": "category",
};

/** The settings keys the form writes; every other key a saved evaluator holds is kept. */
const JUDGE_SETTING_KEYS = ["model", "prompt", "messages", "categories", "min", "max"] as const;

/** Whether an LLM judge runs on LangWatch's own model, which reads one prompt and no messages. */
export function isOwnModelJudge({ engine, llmModel }: JudgeDraft): boolean {
  return engine === "llm_judge" && isInstantEvalJudgedModelId(llmModel);
}

/** Whether the judge sends its messages: an LLM judge in messages mode. */
export function isMessagesJudge(judge: JudgeDraft): boolean {
  return judge.promptMode === "messages" && judge.engine === "llm_judge" && !isOwnModelJudge(judge);
}

/** Whether the judge's messages are read as one prompt: LangWatch's own model takes no messages. */
function readsMessagesAsPrompt(judge: JudgeDraft): boolean {
  return judge.promptMode === "messages" && judge.messages.length > 0 && isOwnModelJudge(judge);
}

/** Every text the judge reads: its messages' text, or its prompt. */
export function judgePromptText(judge: JudgeDraft): string {
  if (!isMessagesJudge(judge) && !readsMessagesAsPrompt(judge)) return judge.prompt;
  return judge.messages.map((message) => message.content).join("\n\n");
}

/** The single prompt messages read as: the system message, or every message where there is none. */
function promptOfMessages(messages: readonly JudgeMessage[]): string {
  const system = messages.find((message) => message.role === "system");
  return system ? system.content : messages.map((message) => message.content).join("\n\n");
}
/** The judge in a mode, its prompt and messages holding the same words. */
export function withPromptMode({
  judge,
  mode,
}: {
  judge: JudgeDraft;
  mode: JudgePromptMode;
}): JudgeDraft {
  if (mode === "prompt" || judge.messages.length > 0) return { ...judge, promptMode: mode };
  return { ...judge, promptMode: mode, messages: [{ role: "system", content: judge.prompt }] };
}

/** The judge with its prompt changed; messages read as one prompt become one message. */
export function withPrompt({ judge, prompt }: { judge: JudgeDraft; prompt: string }): JudgeDraft {
  if (!readsMessagesAsPrompt(judge)) return withSystemPrompt({ judge, prompt });
  return { ...judge, prompt, messages: [{ role: "system", content: prompt }] };
}

/**
 * The judge with its prompt changed, and its messages with it: the system message, or one user
 * message in place of messages that have no system message.
 */
function withSystemPrompt({ judge, prompt }: { judge: JudgeDraft; prompt: string }): JudgeDraft {
  const { messages } = judge;
  const system = messages.find((message) => message.role === "system");
  if (messages.length === 0) return { ...judge, prompt };
  if (!system) return { ...judge, prompt, messages: [{ role: "user", content: prompt }] };
  return {
    ...judge,
    prompt,
    messages: messages.map((one) => (one === system ? { ...one, content: prompt } : one)),
  };
}

/** An LLM judge on a model a member picked, which it keeps when the project's default changes. */
export function withLlmModel({ judge, model }: { judge: JudgeDraft; model: string }): JudgeDraft {
  return { ...judge, llmModel: model, isOnProjectModel: false };
}

/** The judge with its messages edited; the prompt follows them. */
export function withMessages({
  judge,
  messages,
}: {
  judge: JudgeDraft;
  messages: readonly JudgeMessage[];
}): JudgeDraft {
  return {
    ...judge,
    messages,
    prompt: messages.length > 0 ? promptOfMessages(messages) : judge.prompt,
  };
}

/** An LLM judge saved with messages opens in messages mode; a decision model never does. */
function messagesModeOf({
  isDecision,
  settings,
}: {
  isDecision: boolean;
  settings: unknown;
}): Partial<Pick<JudgeDraft, "promptMode" | "messages" | "prompt">> {
  const messages = isDecision ? [] : findSavedMessages(recordOf(settings).messages);
  if (messages.length === 0) return {};
  return { promptMode: "messages", messages, prompt: promptOfMessages(messages) };
}

/** Saved messages with known roles; none, and the judge opens on its prompt. */
function findSavedMessages(value: unknown): JudgeMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): JudgeMessage[] => {
    const { role, content } = recordOf(item);
    if (typeof content !== "string") return [];
    if (role !== "system" && role !== "user" && role !== "assistant") return [];
    return [{ role, content }];
  });
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The answers the judge can give, which the failing marks pick from. */
export function answersOf(judge: JudgeDraft): string[] {
  return judgeAnswersOf({
    resultType: judge.resultType,
    settings: { categories: judge.categories },
  });
}

/**
 * The query's variables a prompt judge is given and never reads; empty for the engines that take
 * no prompt.
 */
export function unreadVariablesOf({
  judge,
  variables,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
}): string[] {
  const run = judgeRunOf(judge);
  if (run.engine !== "llm_judge" && run.engine !== "decision") return [];
  const read = promptVariablesOf(judgePromptText(run));
  return variables.filter((name) => !read.includes(name));
}

/** The variable under its own label, as the default prompts write theirs. */
function labelledVariableOf(name: string): string {
  const words = name.replace(/[._]+/g, " ").trim();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}:\n{{${name}}}`;
}

/** The judge reading one more variable: at the end of its prompt, or of its last user message. */
export function withVariableRead({ judge, name }: { judge: JudgeDraft; name: string }): JudgeDraft {
  const added = (text: string) => [text.trimEnd(), labelledVariableOf(name)].filter(Boolean);
  if (!isMessagesJudge(judge)) {
    return withPrompt({ judge, prompt: added(judgePromptText(judge)).join("\n\n") });
  }
  const { messages } = judge;
  const at = Math.max(
    messages.findLastIndex(({ role }) => role === "user"),
    0,
  );
  return withMessages({
    judge,
    messages: messages.map((message, index) =>
      index === at ? { ...message, content: added(message.content).join("\n\n") } : message,
    ),
  });
}

/** The level's default prompts the prompt is one of, or nothing for a prompt someone wrote. */
export function detectDefaultPrompts(
  prompt: string,
): Readonly<Record<EvaluatorJudgeResultType, string>> | undefined {
  if (!ALL_DEFAULT_PROMPTS.includes(prompt)) return undefined;
  return defaultPromptsOf(prompt.includes("{{conversation}}") ? "conversation" : "trace");
}

/**
 * The result type moved, with its default prompt and the marks and reasons it had when it was
 * last picked. A score has neither, so what the type left held is set aside.
 */
export function withResultType(
  judge: JudgeDraft,
  resultType: EvaluatorJudgeResultType,
): JudgeDraft {
  if (resultType === judge.resultType) return judge;
  const prompts = detectDefaultPrompts(judge.prompt);
  const prompt = prompts ? prompts[resultType] : judge.prompt;
  const marks = { ...judge.setAside?.failOn, [judge.resultType]: judge.failOn };
  const reasons = judge.resultType === "score" ? judge.setAside?.reasons : judge.reasons;
  return {
    ...(prompt === judge.prompt ? judge : withSystemPrompt({ judge, prompt })),
    resultType,
    failOn: marks[resultType] ?? (resultType === "pass_fail" ? ["false"] : []),
    reasons: resultType === "score" ? [] : (reasons ?? judge.reasons),
    setAside: { failOn: marks, reasons },
  };
}

/** One answer marked or unmarked as failing. */
export function withFailOnToggled(judge: JudgeDraft, answer: string): JudgeDraft {
  const failOn = judge.failOn.includes(answer)
    ? judge.failOn.filter((name) => name !== answer)
    : [...judge.failOn, answer];
  return { ...judge, failOn };
}

/** The category answers replaced, keeping the marks on the names that stay. */
export function withCategories(judge: JudgeDraft, names: readonly string[]): JudgeDraft {
  const kept = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  const descriptions = new Map(judge.categories.map((category) => [category.name, category]));
  return {
    ...judge,
    categories: kept.map((name) => descriptions.get(name) ?? { name, description: "" }),
    failOn: judge.failOn.filter((answer) => kept.includes(answer)),
  };
}

/** The question ids a decision model judge holds, so a new one takes the next free id. */
export function nextQuestionId(questions: readonly DecisionQuestion[]): string {
  const taken = new Set(questions.map((question) => question.id));
  for (let index = 1; index <= DECISION_QUESTIONS_MAX + taken.size; index++) {
    const id = `question_${index}`;
    if (!taken.has(id)) return id;
  }
  return `question_${taken.size + 1}`;
}

/** Whether the form edits this question; any other shape is shown as saved and kept. */
export function isEditableQuestion(question: DecisionQuestion): question is EditableQuestion {
  return question.kind === "boolean";
}

const CODE_ENTRY = "def __call__(";
/** The entry as code: first on its line, so one named in a comment is not taken for it. */
const CODE_ENTRY_START = /^[ \t\f]*(?:async[ \t]+)?def __call__\(/m;

/** The code's entry line: where it is and the return type it names, with its arrow. */
type CodeEntryLine = Readonly<{ start: number; end: number; returnType: string }>;

/** The first `def __call__(...)` up to its colon; none when the code has no such line. */
function findCodeEntryLines(code: string): CodeEntryLine[] {
  const opens = CODE_ENTRY_START.exec(code);
  if (!opens) return [];
  const start = opens.index + opens[0].length - CODE_ENTRY.length;
  const closes = /\)(\s*->\s*)?/g;
  closes.lastIndex = start + CODE_ENTRY.length;
  const typeEnds = /[:\n]/g;
  let typeEnd = -1;
  for (let close = closes.exec(code); close !== null; close = closes.exec(code)) {
    const after = closes.lastIndex;
    if (close[1] === undefined) {
      if (code[after] === ":") return [{ start, end: after + 1, returnType: "" }];
      continue;
    }
    if (typeEnd < after) {
      typeEnds.lastIndex = after;
      typeEnd = typeEnds.exec(code)?.index ?? code.length;
    }
    const isNamed = typeEnd > after || /[^\S\n]/.test(code.charAt(after - 1));
    if (isNamed && code[typeEnd] === ":") {
      return [{ start, end: typeEnd + 1, returnType: code.slice(close.index + 1, typeEnd) }];
    }
  }
  return [];
}

/** The code's entry line rewritten to take the query's variables, the body kept. */
export function withCodeInputs(code: string, variables: readonly string[]): string {
  if (variables.length === 0) return code;
  const [line] = findCodeEntryLines(code);
  if (!line) return code;
  const parameters = variables.map((name) => `${name}: str = None`).join(", ");
  const entry = `def __call__(self, ${parameters})${line.returnType}:`;
  return code.slice(0, line.start) + entry + code.slice(line.end);
}

const STARTER_VARIABLE = /passed = len\(\((\w+) or ""\)/;

/** Whether the code is a starter nobody edited past its entry line, whatever it reads. */
export function isStarterCode(code: string): boolean {
  const [line] = findCodeEntryLines(code);
  const body = line ? code.slice(0, line.start) + code.slice(line.end) : code;
  const variable = STARTER_VARIABLE.exec(body)?.[1];
  return variable !== undefined && `class Code:\n    ${starterBodyOf(variable)}` === body;
}

/** The variable a starter checks: the output, else the conversation, else the first one. */
function pickStarterVariable(variables: readonly string[]): string | undefined {
  return ["output", "conversation"].find((name) => variables.includes(name)) ?? variables[0];
}

/**
 * The code taking the query's variables. A starter nobody edited is swapped for one whose body
 * reads one of them, so it never names a variable the query does not give.
 */
export function codeForVariables({
  code,
  variables,
}: {
  code: string;
  variables: readonly string[];
}): string {
  const variable = pickStarterVariable(variables);
  if (!isStarterCode(code) || variable === undefined) return withCodeInputs(code, variables);
  return starterCodeOf({ inputs: variables, variable });
}

/** Something that stops a save, on the part of How to judge it is about. */
export type JudgeIssue = Readonly<{
  field:
    | "engine"
    | "model"
    | "prompt"
    | "answers"
    | "score"
    | "questions"
    | "reasons"
    | "code"
    | "column"
    | "exact"
    | "pii"
    | "saved";
  message: string;
}>;

function codeIssuesOf(judge: JudgeDraft, variables: readonly string[]): JudgeIssue[] {
  if (judge.code.trim().length === 0) return [{ field: "code", message: "Write the code." }];
  const reserved = variables.filter(isReservedInPython).join(", ");
  if (reserved) {
    return [
      { field: "code", message: `Rename the query variable ${reserved}; Python code reserves it.` },
    ];
  }
  if (variables.length === 0) {
    return [{ field: "code", message: "Select at least one variable in the query for the code." }];
  }
  return judge.ownCode ? ownCodeMissingOf({ code: judge.code, variables }) : [];
}

/** What code edited from an exact check has to be given and the query does not select. */
function ownCodeMissingOf({
  code,
  variables,
}: {
  code: string;
  variables: readonly string[];
}): JudgeIssue[] {
  const missing = requiredCodeParametersOf(code).filter((name) => !variables.includes(name));
  if (missing.length === 0) return [];
  const them = missing.length > 1 ? "them" : "it";
  return [
    {
      field: "code",
      message: `The code takes ${missing.join(" and ")}, which the query does not select. Add ${them}, or take ${them} out of the code.`,
    },
  ];
}

function promptIssuesOf(judge: JudgeDraft, variables: readonly string[]): JudgeIssue[] {
  const hasEmptyMessage = judge.messages.some((message) => !message.content.trim());
  if (isMessagesJudge(judge) && hasEmptyMessage) {
    return [{ field: "prompt", message: "Write each message, or remove the empty one." }];
  }
  const text = judgePromptText(judge);
  if (text.trim().length === 0) {
    return [{ field: "prompt", message: "Write the prompt the judge reads." }];
  }
  const texts = isMessagesJudge(judge) ? judge.messages.map(({ content }) => content) : [text];
  for (const one of texts) {
    const check = promptConditionCheckOf(one);
    if (check.kind === "unclosed") return [{ field: "prompt", message: check.message }];
  }
  const isGiven = (name: string) => variables.includes(name);
  const read = requiredPromptVariablesOf({ prompt: text, isGiven });
  const unknown = read.filter((name) => !isGiven(name));
  if (unknown.length === 0) return [];
  const names = unknown.map((name) => `{{${name}}}`).join(", ");
  return [
    { field: "prompt", message: `The prompt reads ${names}, which the query does not select.` },
  ];
}

function resultIssuesOf(judge: JudgeDraft): JudgeIssue[] {
  if (judge.resultType === "score") {
    return judge.scoreMax > judge.scoreMin
      ? []
      : [{ field: "score", message: "The highest score is above the lowest." }];
  }
  if (judge.resultType === "category" && judge.categories.length < 2) {
    return [{ field: "answers", message: "List at least two options." }];
  }
  const check = judgeFailOnCheckOf({
    resultType: judge.resultType,
    settings: { categories: judge.categories },
    failOn: judge.failOn,
  });
  return check.kind === "refused" ? [{ field: "answers", message: check.message }] : [];
}

function decisionIssuesOf(judge: JudgeDraft): JudgeIssue[] {
  const issues: JudgeIssue[] = [];
  if (!judge.decisionModel) issues.push({ field: "model", message: "Choose a model." });
  const written = judge.questions.filter((question) => question.instructions.trim().length > 0);
  if (written.length < judge.questions.length) {
    issues.push({ field: "questions", message: "Write each question or remove it." });
  }
  const check = decisionAsksCheckOf({
    resultType: judge.resultType,
    questions: written,
    reasons: buildReasons(judge),
  });
  if (check.kind === "refused") issues.push({ field: "reasons", message: check.message });
  return issues;
}

type JudgeIssuesInput = Readonly<{
  judge: JudgeDraft;
  /** Whether the evaluation runs at batch level, the only one Topic clustering runs at. */
  isBatch?: boolean;
  variables: readonly string[];
  /** What the query's parse refuses for a deterministic check, such as no TraceId output. */
  deterministicIssues?: readonly string[];
  /** What each selected column reads, by name, where the query is held in words. */
  expressions?: Readonly<Record<string, string>>;
  /** Why the PII model cannot run for this project, when it cannot. */
  piiUnavailableReason?: string | undefined;
}>;

/** What stops the judge from saving; an empty list saves. Uses the evaluator contract's checks. */
export function judgeIssuesOf(input: JudgeIssuesInput): JudgeIssue[] {
  const { judge, variables, deterministicIssues = [], expressions } = input;
  const { piiUnavailableReason, isBatch = true } = input;
  if (!judge.engine) return [{ field: "engine", message: "Pick how to judge." }];
  if (judge.engine === "specialised") return savedIssuesOf(input);
  if (judge.engine === "pii") {
    return piiJudgeIssuesOf({
      pii: judge.pii,
      variables,
      unavailableReason: piiUnavailableReason,
    }).map((message) => ({ field: "pii" as const, message }));
  }
  if (judge.engine === "topics") {
    return isBatch ? [] : [{ field: "engine", message: TOPICS_NEED_BATCH }];
  }
  if (judge.engine === "code") return codeIssuesOf(judge, variables);
  if (isExactCheck(judge.engine)) {
    return exactCheckIssuesOf({ check: judge.engine, checks: judge.exact, variables }).map(
      (message) => ({ field: "exact" as const, message }),
    );
  }
  if (judge.engine === "query") {
    return queryJudgeIssuesOf({
      judge: judge.query,
      variables,
      deterministicIssues,
      expressions,
    }).map((message) => ({
      field: "column" as const,
      message,
    }));
  }
  return [
    ...promptIssuesOf(judge, variables),
    ...resultIssuesOf(judge),
    ...(judge.engine === "decision" ? decisionIssuesOf(judge) : []),
    ...(judge.engine === "llm_judge" && !judge.llmModel && !judge.isOnProjectModel
      ? [{ field: "model" as const, message: "Pick a model for the LLM judge." }]
      : []),
  ];
}

function buildReasons(judge: JudgeDraft): DecisionReasons | undefined {
  const names = judge.reasons.map((name) => name.trim()).filter(Boolean);
  if (names.length === 0 || judge.resultType === "score") return undefined;
  return { options: names.map((name) => ({ name, description: "" })), askWhen: "fail" };
}

/** Where a saved evaluator came from, so a save keeps what the form does not show. */
export type JudgeBase = Readonly<{
  type: string;
  config: Record<string, unknown>;
}>;

/** A saved evaluator as the editor reads it: a draft, or why the form cannot write it back. */
export type JudgeReading =
  | Readonly<{ kind: "editable"; judge: JudgeDraft; base: JudgeBase }>
  | Readonly<{ kind: "read_only"; reason: string }>;

const READ_ONLY = (reason: string): JudgeReading => ({ kind: "read_only", reason });

function parseNumberOr(value: unknown, fallback: number): number | undefined {
  if (value === undefined || value === null) return fallback;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseCategories(value: unknown): JudgeCategory[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const categories: JudgeCategory[] = [];
  for (const item of value) {
    const record = recordOf(item);
    if (typeof record.name !== "string") return undefined;
    const description = record.description ?? "";
    if (typeof description !== "string") return undefined;
    categories.push({ name: record.name, description });
  }
  return categories;
}

type JudgeSettings = Readonly<{
  model: string;
  prompt: string;
  categories: JudgeCategory[];
  scoreMin: number;
  scoreMax: number;
}>;

/** A judge's saved settings in the form's shape; undefined when one of them is not. */
function parseJudgeSettings(
  settings: Record<string, unknown>,
  resultType: EvaluatorJudgeResultType,
): JudgeSettings | undefined {
  const model = settings.model ?? "";
  const prompt = settings.prompt ?? DEFAULT_PROMPTS[resultType];
  const categories = parseCategories(settings.categories);
  // A score judge saved without a range runs on 0 to 1; any other judge has no range yet.
  const [lowest, highest] =
    resultType === "score" ? [0, 1] : [DEFAULT_JUDGE.scoreMin, DEFAULT_JUDGE.scoreMax];
  const scoreMin = parseNumberOr(settings.min, lowest);
  const scoreMax = parseNumberOr(settings.max, highest);
  if (typeof model !== "string" || typeof prompt !== "string" || !categories) return undefined;
  if (scoreMin === undefined || scoreMax === undefined) return undefined;
  return { model, prompt, categories, scoreMin, scoreMax };
}

function codeReadingOf(config: Record<string, unknown>): JudgeReading {
  if (typeof config.code !== "string") return READ_ONLY("The evaluator's code could not be read.");
  return {
    kind: "editable",
    judge: { ...DEFAULT_JUDGE, engine: "code", code: config.code },
    base: { type: "code", config },
  };
}

/** A topic clustering, exact or PII evaluator read into the form; undefined for any other type. */
function parseSpecialisedReading({
  legacyType,
  config,
}: {
  legacyType: string;
  config: Record<string, unknown>;
}): JudgeReading | undefined {
  const base = { type: "evaluator" as const, config };
  if (legacyType === TOPIC_CLUSTERING_EVALUATOR_TYPE) {
    return { kind: "editable", judge: { ...DEFAULT_JUDGE, engine: "topics" }, base };
  }
  if (legacyType === QUERY_EVALUATOR_TYPE) {
    const query = queryJudgeOfSettings(config.settings);
    return { kind: "editable", judge: { ...DEFAULT_JUDGE, engine: "query", query }, base };
  }
  if (legacyType === PII_DETECTION_EVALUATOR) {
    const pii = piiJudgeOfSettings(config.settings);
    return { kind: "editable", judge: { ...DEFAULT_JUDGE, engine: "pii", pii }, base };
  }
  const exact = exactCheckReadingOf({ evaluatorType: legacyType, settings: config.settings });
  if (exact.kind === "unreadable") {
    return READ_ONLY("The evaluator holds settings this editor cannot show.");
  }
  if (exact.kind === "another") return undefined;
  const { check, checks } = exact;
  return { kind: "editable", judge: { ...DEFAULT_JUDGE, engine: check, exact: checks }, base };
}

/** A saved evaluator read into the form, or a reason it is shown read-only. */
export function judgeOfEvaluator(evaluator: {
  id: string;
  type: string;
  config: unknown;
  engine?: unknown;
  workflowId?: string | null;
}): JudgeReading {
  const config = recordOf(evaluator.config);
  if (evaluator.type === "code") return codeReadingOf(config);
  if (evaluator.type !== "evaluator") {
    return READ_ONLY("This evaluation runs a workflow evaluator. Edit it in its workflow.");
  }
  const legacyType = typeof config.evaluatorType === "string" ? config.evaluatorType : "";
  const specialised = parseSpecialisedReading({ legacyType, config });
  if (specialised) return specialised;
  const resultType = RESULT_BY_LEGACY_TYPE[legacyType];
  if (!resultType) {
    return READ_ONLY(
      `This evaluation runs ${legacyType || "an evaluator"}, which this editor does not edit yet.`,
    );
  }
  const settings = parseJudgeSettings(recordOf(config.settings), resultType);
  if (!settings) return READ_ONLY("The evaluator holds settings this editor cannot show.");
  const { model, prompt, categories, scoreMin, scoreMax } = settings;
  const reading = readEvaluatorEngine({
    type: evaluator.type,
    config: evaluator.config,
    engine: evaluator.engine,
    isDecisionModel: isInstantEvalJudgedModelId,
  });
  const engine: EvaluatorEngine | null = reading.kind === "engine" ? reading.engine : null;
  if (hasDescribedReasons(engine)) {
    return READ_ONLY("Its reasons on fail have descriptions this editor does not show yet.");
  }
  const storedFailOn = engine && "failOn" in engine ? engine.failOn : undefined;
  const asks = decisionAsksOf(engine);
  return {
    kind: "editable",
    judge: {
      ...DEFAULT_JUDGE,
      ...pickedModelOf({ model, engine }),
      resultType,
      prompt,
      ...messagesModeOf({
        isDecision: isInstantEvalJudgedModelId(model),
        settings: config.settings,
      }),
      categories,
      failOn: storedFailOn ?? (resultType === "pass_fail" ? ["false"] : []),
      scoreMin,
      scoreMax,
      questions: asks.questions ?? [],
      reasons: (asks.reasons?.options ?? []).map((option) => option.name),
      examples: judgeExamplesOf(engine),
    },
    base: { type: "evaluator", config },
  };
}

/** The tile a saved judge opens on, and its model; one saved without asks the project's default. */
function pickedModelOf({
  model,
  engine,
}: {
  model: string;
  engine: EvaluatorEngine | null;
}): Pick<JudgeDraft, "engine" | "llmModel" | "decisionModel" | "isOnProjectModel"> {
  const asks = decisionAsksOf(engine);
  const hasAsks = !!asks.questions?.length || !!asks.reasons;
  // LangWatch Evals is picked as an LLM judge, whose form shows no questions of its own.
  const isDecision = isDecisionModelId(model) && (model !== LANGWATCH_EVALS_MODEL_ID || hasAsks);
  if (isDecision) return { engine: "decision", llmModel: "", decisionModel: model };
  const isOnProjectModel = model === "" ? { isOnProjectModel: true } : {};
  return { engine: "llm_judge", llmModel: model, decisionModel: "", ...isOnProjectModel };
}

/** Reasons with descriptions the editor does not show, which a save here would drop. */
function hasDescribedReasons(engine: EvaluatorEngine | null): boolean {
  return (decisionAsksOf(engine).reasons?.options ?? []).some((option) => option.description);
}

/**
 * The judge a draft runs: a saved evaluator this editor can read is that evaluator's own judge,
 * so its price, prompt and verdicts show as they would on its own; any other draft is itself.
 */
export function judgeRunOf(judge: JudgeDraft): JudgeDraft {
  if (judge.engine !== "specialised" || !judge.saved) return judge;
  const reading = judgeOfEvaluator(judge.saved);
  return reading.kind === "editable" ? reading.judge : judge;
}

/** What stops a saved evaluator from judging: none picked, or something it reads is missing. */
function savedIssuesOf(input: JudgeIssuesInput): JudgeIssue[] {
  const { judge, variables } = input;
  if (!judge.saved) return [{ field: "saved", message: "Pick an evaluator." }];
  // The evaluator an evaluation already runs reads as it was saved, so nothing holds its save.
  if (!judge.saved.fields) return [];
  const run = judgeRunOf(judge);
  const own = run.engine === "specialised" ? [] : judgeIssuesOf({ ...input, judge: run });
  const isPrompted = run.engine === "llm_judge" || run.engine === "decision";
  const missing = isPrompted ? undefined : describeMissingFields({ saved: judge.saved, variables });
  const messages = missing ? [missing] : own.map((issue) => issue.message);
  return messages.map((message) => ({ field: "saved" as const, message }));
}

/** The evaluator fields a draft saves as: type, config, failing answers and decision asks. */
export type JudgeWrite = Readonly<{
  type: "evaluator" | "code";
  config: Record<string, unknown>;
  failOn: string[] | null;
  decisionAsks: { questions?: DecisionQuestion[]; reasons?: DecisionReasons } | null;
  /** The legacy type a test run and the monitor's check type name. */
  evaluatorType: string;
  settings: Record<string, unknown>;
  engine: EvaluatorEngine;
}>;

/** The type a saved code evaluator declared for an input, kept when the code is edited. */
function pickSavedInputType({
  base,
  identifier,
}: {
  base: JudgeBase | undefined;
  identifier: string;
}): string | undefined {
  if (base?.type !== "code" || !Array.isArray(base.config.inputs)) return undefined;
  for (const input of base.config.inputs) {
    const record = recordOf(input);
    if (record.identifier === identifier && typeof record.type === "string") return record.type;
  }
  return undefined;
}

/**
 * The variables in the order the saved code evaluator lists its inputs, new ones after in query
 * order. Code reads them by name, so reordering the query alone writes no version.
 */
function inSavedInputOrder({
  base,
  variables,
}: {
  base: JudgeBase | undefined;
  variables: readonly string[];
}): string[] {
  const saved = codeInputsOf(base);
  const rank = (name: string) => {
    const at = saved.indexOf(name);
    return at === -1 ? saved.length : at;
  };
  return variables.toSorted((left, right) => rank(left) - rank(right));
}

/** The inputs a saved code evaluator declares; empty for any other evaluator. */
export function codeInputsOf(base: JudgeBase | undefined): string[] {
  if (base?.type !== "code" || !Array.isArray(base.config.inputs)) return [];
  return base.config.inputs.flatMap((input: unknown) => {
    const { identifier } = recordOf(input);
    return typeof identifier === "string" ? [identifier] : [];
  });
}

/**
 * The inputs a save writes. Code nobody changed keeps the ones it declares while the query gives
 * them all: others may run the same evaluator, and would fail over an input they do not send.
 */
function writtenInputsOf({
  judge,
  variables,
  base,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
  base: JudgeBase | undefined;
}): readonly string[] {
  const declared = codeInputsOf(base);
  const isUnchanged = declared.length > 0 && judge.code === base?.config.code;
  return isUnchanged && declared.every((name) => variables.includes(name)) ? declared : variables;
}

function codeWriteOf({
  judge,
  variables,
  base,
  evaluatorId,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
  base: JudgeBase | undefined;
  evaluatorId: string | undefined;
}): JudgeWrite {
  const config = {
    ...(base?.type === "code" ? base.config : {}),
    code: judge.code,
    inputs: inSavedInputOrder({
      base,
      variables: writtenInputsOf({ judge, variables, base }),
    }).map((identifier) => ({
      identifier,
      type: pickSavedInputType({ base, identifier }) ?? "str",
    })),
    outputs: codeEvaluatorOutputFields.map((field) => ({ ...field })),
  };
  return {
    type: "code",
    config,
    failOn: null,
    decisionAsks: null,
    evaluatorType: `code/${evaluatorId ?? ""}`,
    settings: {},
    engine: { kind: "code", source: "inline" },
  };
}

type DecisionAsksWrite = { questions?: DecisionQuestion[]; reasons?: DecisionReasons };

/** The examples whose answer a draft can give; the others are not used, and a save drops them. */
export function answerableExamplesOf({
  judge: { resultType, categories, scoreMin: min, scoreMax: max },
  examples,
}: {
  judge: JudgeDraft;
  examples: readonly JudgeExample[];
}): JudgeExample[] {
  const settings = { categories, min, max };
  return keptJudgeExamplesOf({ examples, resultType, settings }).examples ?? [];
}

/** The engine an LLM judge or a decision model judge is handed, as the evaluator stores it. */
function judgeEngineOf({
  kind,
  judge,
  failOn,
  decisionAsks,
}: {
  kind: "llm_judge" | "decision";
  judge: JudgeDraft;
  failOn: string[] | null;
  decisionAsks: DecisionAsksWrite | null;
}): EvaluatorEngine {
  const { resultType } = judge;
  const examples = answerableExamplesOf({ judge, examples: judge.examples });
  const base = {
    resultType,
    ...(failOn ? { failOn } : {}),
    ...(examples.length > 0 ? { examples } : {}),
  };
  if (kind === "llm_judge") return { kind, ...base };
  return { kind, ...base, ...decisionAsks };
}

/** A PII draft's evaluator fields, keeping the saved PII settings it does not show. */
function piiEvaluatorWriteOf({
  judge,
  baseConfig,
}: {
  judge: JudgeDraft;
  baseConfig: Record<string, unknown>;
}): JudgeWrite {
  const { evaluatorType, settings, engine } = piiWriteOf({
    pii: judge.pii,
    savedSettings:
      baseConfig.evaluatorType === PII_DETECTION_EVALUATOR ? baseConfig.settings : undefined,
  });
  return {
    type: "evaluator",
    config: { ...baseConfig, evaluatorType, settings },
    failOn: null,
    decisionAsks: null,
    evaluatorType,
    settings,
    engine,
  };
}

/** A decision model judge's written questions and reasons, each only when it has one. */
function writtenAsksOf(judge: JudgeDraft): DecisionAsksWrite {
  const questions = writtenQuestionsOf(judge);
  const reasons = buildReasons(judge);
  return { ...(questions.length ? { questions } : {}), ...(reasons ? { reasons } : {}) };
}

/** The evaluator fields a draft writes, keeping every key of `base` the form does not show. */
export function judgeWriteOf({
  judge,
  variables,
  base,
  evaluatorId,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
  base?: JudgeBase | undefined;
  evaluatorId?: string | undefined;
}): JudgeWrite {
  if (judge.engine === "specialised") return savedWriteOf(judge.saved);
  if (judge.engine === "code") return codeWriteOf({ judge, variables, base, evaluatorId });
  const baseConfig = base?.type === "evaluator" ? base.config : {};
  if (judge.engine === "topics") return topicsWriteOf(baseConfig);
  if (judge.engine === "query") return queryEvaluatorWriteOf({ judge, baseConfig });
  if (judge.engine === "pii") return piiEvaluatorWriteOf({ judge, baseConfig });
  if (isExactCheck(judge.engine)) {
    return exactEvaluatorWriteOf({ check: judge.engine, checks: judge.exact, baseConfig });
  }
  const kind = judgeKindOf(judge);
  const settings = judgeSettingsWriteOf({ judge, baseConfig });
  const evaluatorType = LEGACY_TYPE_BY_RESULT[judge.resultType];
  const failOn = judge.resultType === "score" ? null : [...judge.failOn];
  const decisionAsks = judge.engine === "decision" ? writtenAsksOf(judge) : null;
  const engine = judgeEngineOf({ kind, judge, failOn, decisionAsks });
  return {
    type: "evaluator",
    config: { ...baseConfig, evaluatorType, settings },
    failOn,
    decisionAsks: decisionAsks && Object.keys(decisionAsks).length > 0 ? decisionAsks : null,
    evaluatorType,
    settings,
    engine,
  };
}

/** The engine a judge is stored and priced as: LangWatch's own models answer as decision models. */
function judgeKindOf(judge: JudgeDraft): "decision" | "llm_judge" {
  return judge.engine === "decision" || isOwnModelJudge(judge) ? "decision" : "llm_judge";
}

/** The model a judge is saved with; none while it goes on asking the project's default one. */
function judgeModelWriteOf(judge: JudgeDraft): { model?: string } {
  if (judge.engine === "decision") return { model: judge.decisionModel };
  return judge.isOnProjectModel ? {} : { model: judge.llmModel };
}

/** A judge's settings, keeping the saved ones this editor does not show. */
function judgeSettingsWriteOf({
  judge,
  baseConfig,
}: {
  judge: JudgeDraft;
  baseConfig: Record<string, unknown>;
}): Record<string, unknown> {
  const kept = Object.fromEntries(
    Object.entries(recordOf(baseConfig.settings)).filter(
      ([key]) => !(JUDGE_SETTING_KEYS as readonly string[]).includes(key),
    ),
  );
  return {
    ...kept,
    ...judgeModelWriteOf(judge),
    prompt: judgePromptText(judge),
    ...(isMessagesJudge(judge) ? { messages: judge.messages } : {}),
    ...(judge.resultType === "category" ? { categories: judge.categories } : {}),
    ...(judge.resultType === "score" ? { min: judge.scoreMin, max: judge.scoreMax } : {}),
  };
}

function queryEvaluatorWriteOf({
  judge,
  baseConfig,
}: {
  judge: JudgeDraft;
  baseConfig: Record<string, unknown>;
}): JudgeWrite {
  const { evaluatorType, settings, engine } = queryWriteOf(judge.query);
  return {
    type: "evaluator",
    config: { ...baseConfig, evaluatorType, settings },
    failOn: null,
    decisionAsks: null,
    evaluatorType,
    settings,
    engine,
  };
}

function exactEvaluatorWriteOf(
  input: Readonly<{
    check: ExactCheckKind;
    checks: ExactChecks;
    baseConfig: Record<string, unknown>;
  }>,
): JudgeWrite {
  const { evaluatorType, settings, engine } = exactCheckWriteOf(input);
  return {
    type: "evaluator",
    config: { ...input.baseConfig, evaluatorType, settings },
    failOn: null,
    decisionAsks: null,
    evaluatorType,
    settings,
    engine,
  };
}

/** A saved evaluator as a test runs it; nothing of it is ever written back. */
function savedWriteOf(saved: SavedEvaluator | null): JudgeWrite {
  const config = recordOf(saved?.config);
  const reading =
    saved && readEvaluatorEngine({ ...saved, isDecisionModel: isInstantEvalJudgedModelId });
  const evaluatorType = saved ? savedRunTypeOf(saved) : "";
  return {
    type: saved?.type === "code" ? "code" : "evaluator",
    config,
    failOn: null,
    decisionAsks: null,
    evaluatorType,
    settings: recordOf(config.settings),
    engine:
      reading?.kind === "engine" ? reading.engine : { kind: "specialised" as const, evaluatorType },
  };
}

/** Topic clustering picks no model: it uses the project's topic clustering models (ADR-262). */
function topicsWriteOf(baseConfig: Record<string, unknown>): JudgeWrite {
  const evaluatorType = TOPIC_CLUSTERING_EVALUATOR_TYPE;
  const settings = recordOf(baseConfig.settings);
  return {
    type: "evaluator",
    config: { ...baseConfig, evaluatorType, settings },
    failOn: null,
    decisionAsks: null,
    evaluatorType,
    settings,
    engine: { kind: "specialised", evaluatorType },
  };
}

/** Whether two drafts would save the same evaluator, so an unchanged judge writes no version. */
export function isSameJudge(a: JudgeWrite, b: JudgeWrite): boolean {
  return (
    JSON.stringify([a.type, a.config, a.failOn, a.decisionAsks, judgeExamplesOf(a.engine)]) ===
    JSON.stringify([b.type, b.config, b.failOn, b.decisionAsks, judgeExamplesOf(b.engine)])
  );
}

/** The extra questions a save keeps: those with text. */
function writtenQuestionsOf(judge: JudgeDraft): DecisionQuestion[] {
  return judge.questions.filter((question) => question.instructions.trim().length > 0);
}

/** The engine a draft is priced as; this editor writes none that runs an agent. */
export type EstimatedEngine = Readonly<
  Omit<OnlineEvaluationEstimateEngine, "kind"> & {
    kind: Exclude<OnlineEvaluationEstimateEngine["kind"], "agent">;
  }
>;

/**
 * What the cost strip prices: the picked engine with its model, its prompt, the questions a save
 * keeps and the size of its examples. A saved evaluator this editor cannot read has no price here.
 */
export function deriveEstimateEngine(draft: JudgeDraft): EstimatedEngine | undefined {
  const judge = judgeRunOf(draft);
  if (!judge.engine || judge.engine === "specialised") return undefined;
  if (judge.engine === "topics") return { kind: "specialised" };
  if (isExactCheck(judge.engine)) return { kind: "code" };
  if (judge.engine === "code" || judge.engine === "query" || judge.engine === "pii") {
    return { kind: judge.engine };
  }
  const examples = judgeExamplesBytesOf(answerableExamplesOf({ judge, examples: judge.examples }));
  const examplesBytes = examples > 0 ? { examplesBytes: examples } : {};
  const model = judge.engine === "decision" ? judge.decisionModel : judge.llmModel;
  const asks = judge.engine === "decision" ? writtenAsksOf(judge) : {};
  return judgeKindOf(judge) === "decision"
    ? {
        kind: "decision",
        ...(model ? { model } : {}),
        prompt: judgePromptText(judge),
        ...onlineEvaluationEstimateAsksOf({
          engine: { resultType: judge.resultType, ...asks },
          settings: { min: judge.scoreMin, max: judge.scoreMax, categories: judge.categories },
        }),
        ...examplesBytes,
      }
    : {
        kind: "llm_judge",
        ...(model ? { model } : {}),
        prompt: judgePromptText(judge),
        ...examplesBytes,
      };
}

/**
 * How to judge as a template starts it: an LLM judge on the project's default model, a decision
 * model question on the model given, its code, or a column of its query (ADR-265).
 */
export function judgeDraftOfTemplate({
  judge,
  decisionModel,
}: {
  judge: EvaluatorTemplateJudge;
  decisionModel: string;
}): JudgeDraft {
  if (judge.engine === "code") return { ...DEFAULT_JUDGE, engine: "code", code: judge.code };
  if (judge.engine === "query") {
    const { resultType, column, failOnMatch } = judge;
    return { ...DEFAULT_JUDGE, engine: "query", query: { resultType, column, failOnMatch } };
  }
  return {
    ...DEFAULT_JUDGE,
    engine: judge.engine,
    decisionModel: judge.engine === "decision" ? decisionModel : "",
    resultType: judge.resultType,
    prompt: judge.prompt,
    categories: judge.categories ?? [],
    failOn: judge.resultType === "score" ? [] : (judge.failOn ?? ["false"]),
  };
}
