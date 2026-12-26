/**
 * How to judge, as the online evaluation editor holds it: engine, model, prompt, answers, failing
 * answers, a decision model's questions and reasons, or inline code. Pure: reads a saved evaluator,
 * writes a draft back and checks it with the evaluator contract's rules (ADR-238, 240, 242).
 */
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
  isDefaultFailOn,
  isJudgeEngine,
  judgeAnswersOf,
  judgeFailOnCheckOf,
  PII_DETECTION_EVALUATOR,
  promptVariablesOf,
  QUERY_EVALUATOR_TYPE,
  readEvaluatorEngine,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import { DEFAULT_LLM_JUDGE_MODEL } from "@langwatch/monitor-contract";

import { codeWithRename, isReservedInPython } from "./online-evaluation-code-names.ts";
import {
  DEFAULT_QUERY_JUDGE,
  queryJudgeIssuesOf,
  queryJudgeOfSettings,
  queryWriteOf,
  type QueryJudge,
} from "./online-evaluation-deterministic.ts";
import {
  DEFAULT_PII_JUDGE,
  piiJudgeIssuesOf,
  piiJudgeOfSettings,
  piiWriteOf,
  type PiiJudge,
} from "./online-evaluation-pii.ts";
import {
  missingFieldsIssueOf,
  savedRunTypeOf,
  type SavedEvaluator,
} from "./online-evaluation-saved-evaluator.ts";

/** The engines the picker offers; Specialised model runs an evaluator the project already has. */
export const WRITABLE_ENGINES = [
  "llm_judge",
  "decision",
  "code",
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
 * Every engine the picker shows, in the order the mocks draw them. Deterministic reads its result
 * in the one-minute micro-batch (ADR-247), Topic clustering groups a whole window (ADR-262), so
 * each is offered only where that runs. Specialised model picks one of the project's evaluators.
 */
export const ENGINE_CHOICES = [
  { kind: "llm_judge", label: "LLM judge", needs: null },
  { kind: "decision", label: "Decision model", needs: null },
  { kind: "code", label: "Code", needs: null },
  { kind: "query", label: "Deterministic", needs: "microbatch" },
  { kind: "pii", label: "PII detection", needs: null },
  { kind: "topics", label: "Topic clustering", needs: "batch" },
  { kind: "specialised", label: "Specialised model", needs: null },
] as const;

/** Whether an engine can be picked where the editor stands. */
export function isEngineOffered({
  needs,
  isMicrobatchEnabled,
  isBatch,
}: {
  needs: (typeof ENGINE_CHOICES)[number]["needs"];
  isMicrobatchEnabled: boolean;
  isBatch: boolean;
}): boolean {
  if (needs === "microbatch") return isMicrobatchEnabled;
  if (needs === "batch") return isBatch;
  return true;
}

/** Why Topic clustering is off away from batch level. */
export const TOPICS_NEED_BATCH = "Topic clustering runs only at batch level.";

/** What each engine is good for, as its tile says on hover. */
const ENGINE_PURPOSE: Readonly<Record<(typeof ENGINE_CHOICES)[number]["kind"], string>> = {
  llm_judge: "A model reads each trace and answers a question you write in plain words.",
  decision: "Fast, low-cost answers to simple questions, on every trace.",
  code: "Your own Python code, for exact rules such as checking a format.",
  query: "Checks facts the trace already holds, such as cost, latency or errors.",
  pii: "Finds personal data such as names, emails and card numbers.",
  topics: "Groups the traces of each batch by what they are about.",
  specialised: "Ready-made evaluators, such as RAG checks and content safety.",
};

/** What an engine's tile says on hover or focus: what it is good for, or why it is off here. */
export function engineHintOf({
  kind,
  isMicrobatchEnabled,
  isBatch = true,
}: {
  kind: (typeof ENGINE_CHOICES)[number]["kind"];
  isMicrobatchEnabled: boolean;
  isBatch?: boolean;
}): string {
  if (kind === "query" && !isMicrobatchEnabled) {
    return "Deterministic needs checks that run every minute, which this project does not have.";
  }
  if (kind === "topics" && !isBatch) return TOPICS_NEED_BATCH;
  return ENGINE_PURPOSE[kind];
}

export type JudgeCategory = Readonly<{ name: string; description: string }>;

/** A decision model's extra question as the form edits it; any other shape is kept as saved. */
export type EditableQuestion = Readonly<{ id: string; kind: "boolean"; instructions: string }>;

/** One message of a judge written as messages, as the Prompts page's messages editor writes it. */
export type JudgeMessage = Readonly<{ role: "system" | "user" | "assistant"; content: string }>;

export type JudgePromptMode = "prompt" | "messages";

/** Everything the judge reads as text: its prompt and its messages. */
type JudgeWords = Readonly<{ prompt: string; messages: readonly JudgeMessage[] }>;

export type JudgeDraft = Readonly<{
  engine: JudgeEngineKind | null;
  llmModel: string;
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
  code: string;
  /** The deterministic engine's column and how it reads. */
  query: QueryJudge;
  /** The kinds of personal data PII detection looks for, and the confidence it needs. */
  pii: PiiJudge;
  /** The project's own evaluator Specialised model runs; null until one is picked. */
  saved: SavedEvaluator | null;
  /** The words as they stood at the level left, given back when that level is picked again. */
  wordsBefore?: Readonly<{
    level: "trace" | "conversation";
    words: JudgeWords;
    became: JudgeWords;
  }>;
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

/** A prompt nobody edited follows the level: a conversation's default reads the conversation. */
export function withLevelPrompt({
  judge,
  level,
}: {
  judge: JudgeDraft;
  level: "trace" | "conversation";
}): JudgeDraft {
  if (!ALL_DEFAULT_PROMPTS.includes(judge.prompt)) return judge;
  const prompts = level === "conversation" ? CONVERSATION_DEFAULT_PROMPTS : DEFAULT_PROMPTS;
  const prompt = prompts[judge.resultType];
  return prompt === judge.prompt ? judge : withPrompt({ judge, prompt });
}

/** `{{ name }}` in a prompt, spaces allowed inside the braces. */
const placeholder = (name: string) => new RegExp(String.raw`\{\{\s*${name}\s*\}\}`, "g");

/** A prompt's trace variables read as {{conversation}}, the variable a conversation starts with. */
function promptOverConversation(prompt: string): string {
  return prompt
    .replace(
      new RegExp(
        String.raw`${placeholder("input").source}\s+and\s+${placeholder("output").source}`,
        "g",
      ),
      "{{conversation}}",
    )
    .replace(placeholder("input"), "{{conversation}}")
    .replace(placeholder("output"), "{{conversation}}")
    .replace(/\{\{conversation\}\}(\s+and\s+\{\{conversation\}\})+/g, "{{conversation}}");
}

/** The words moved to a level they have not been at: a default swapped, any other reworded. */
function wordsAtLevel({
  judge,
  to,
}: {
  judge: JudgeDraft;
  to: "trace" | "conversation";
}): JudgeWords {
  const prompts = to === "conversation" ? CONVERSATION_DEFAULT_PROMPTS : DEFAULT_PROMPTS;
  const atLevel = (text: string) => {
    if (ALL_DEFAULT_PROMPTS.includes(text)) return prompts[judge.resultType];
    return to === "conversation"
      ? promptOverConversation(text)
      : text.replace(placeholder("conversation"), "{{input}} and {{output}}");
  };
  return {
    prompt: atLevel(judge.prompt),
    messages: judge.messages.map((one) => ({ ...one, content: atLevel(one.content) })),
  };
}

/**
 * The judge after the level changed: its prompt and messages read the new level's variables, so
 * they never name one the query stopped selecting. Words nobody edited since the last change go
 * back to what they were at the level picked again, since rewording them twice would not.
 */
export function withPromptOverLevel({
  judge,
  from,
  to,
}: {
  judge: JudgeDraft;
  from: "trace" | "conversation";
  to: "trace" | "conversation";
}): JudgeDraft {
  if (from === to) return judge;
  const words: JudgeWords = { prompt: judge.prompt, messages: judge.messages };
  const before = judge.wordsBefore;
  const isUnedited =
    before?.level === to && JSON.stringify(before.became) === JSON.stringify(words);
  const became = isUnedited ? before.words : wordsAtLevel({ judge, to });
  return { ...judge, ...became, wordsBefore: { level: from, words, became } };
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
  code: DEFAULT_CODE,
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

/** Whether the judge sends its messages: an LLM judge in messages mode. */
export function isMessagesJudge(judge: JudgeDraft): boolean {
  return judge.promptMode === "messages" && judge.engine === "llm_judge";
}

/** Every text the judge reads: its messages' text, or its prompt. */
export function judgePromptText(judge: JudgeDraft): string {
  if (!isMessagesJudge(judge)) return judge.prompt;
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

/**
 * The judge with its prompt changed, and its messages with it: the system message, or one user
 * message in place of messages that have no system message.
 */
export function withPrompt({ judge, prompt }: { judge: JudgeDraft; prompt: string }): JudgeDraft {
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

/** The level's default prompts the prompt is one of, or nothing for a prompt someone wrote. */
function defaultPromptsHolding(
  prompt: string,
): Readonly<Record<EvaluatorJudgeResultType, string>> | undefined {
  if (!ALL_DEFAULT_PROMPTS.includes(prompt)) return undefined;
  return prompt.includes("{{conversation}}") ? CONVERSATION_DEFAULT_PROMPTS : DEFAULT_PROMPTS;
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
  const prompts = defaultPromptsHolding(judge.prompt);
  const prompt = prompts ? prompts[resultType] : judge.prompt;
  const marks = { ...judge.setAside?.failOn, [judge.resultType]: judge.failOn };
  const reasons = judge.resultType === "score" ? judge.setAside?.reasons : judge.reasons;
  return {
    ...(prompt === judge.prompt ? judge : withPrompt({ judge, prompt })),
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

const CODE_ENTRY_LINE = /def __call__\([\s\S]*?\)(\s*->\s*[^:\n]+)?:/;

/** The code's entry line rewritten to take the query's variables, the body kept. */
export function withCodeInputs(code: string, variables: readonly string[]): string {
  if (variables.length === 0) return code;
  return code.replace(
    CODE_ENTRY_LINE,
    (_match, returnType: string | undefined) =>
      `def __call__(self, ${variables.map((name) => `${name}: str = None`).join(", ")})${returnType ?? ""}:`,
  );
}

const STARTER_VARIABLE = /passed = len\(\((\w+) or ""\)/;

/** The variable a starter's body checks. */
function starterCheckOf(code: string): string | undefined {
  return STARTER_VARIABLE.exec(code.replace(CODE_ENTRY_LINE, ""))?.[1];
}

/** Whether the code is a starter nobody edited past its entry line, whatever it reads. */
export function isStarterCode(code: string): boolean {
  const body = code.replace(CODE_ENTRY_LINE, "");
  const variable = starterCheckOf(code);
  return variable !== undefined && `class Code:\n    ${starterBodyOf(variable)}` === body;
}

/** The variable a starter checks: the output, else the conversation, else the first one. */
function starterVariableOf(variables: readonly string[]): string | undefined {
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
  const variable = starterVariableOf(variables);
  if (!isStarterCode(code) || variable === undefined) return withCodeInputs(code, variables);
  return starterCodeOf({ inputs: variables, variable });
}

/** The code after one variable is renamed. A starter stays one, still checking what it checked. */
export function codeOverRename({
  code,
  rename,
  variables,
}: {
  code: string;
  rename: Readonly<{ from: string; to: string }>;
  /** The query's variables, the new name among them. */
  variables: readonly string[];
}): string {
  if (isReservedInPython(rename.to) || !isStarterCode(code))
    return codeWithRename({ code, rename });
  const checked = starterCheckOf(code);
  const variable = checked === rename.from ? rename.to : checked;
  if (variable === undefined || !variables.includes(variable))
    return codeForVariables({ code, variables });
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
  if (variables.length > 0) return [];
  return [{ field: "code", message: "Select at least one variable in the query for the code." }];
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
  const unknown = promptVariablesOf(text).filter((name) => !variables.includes(name));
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
    return [{ field: "answers", message: "List at least two answers." }];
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
  if (!judge.decisionModel) issues.push({ field: "model", message: "Pick a decision model." });
  const written = judge.questions.filter((question) => question.instructions.trim().length > 0);
  if (written.length < judge.questions.length) {
    issues.push({ field: "questions", message: "Write each question or remove it." });
  }
  const check = decisionAsksCheckOf({
    resultType: judge.resultType,
    questions: written,
    reasons: reasonsOf(judge),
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
    return isBatch
      ? []
      : [{ field: "engine", message: `${TOPICS_NEED_BATCH} Pick Batch in What to evaluate.` }];
  }
  if (judge.engine === "code") return codeIssuesOf(judge, variables);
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
    ...(judge.engine === "llm_judge" && !judge.llmModel
      ? [{ field: "model" as const, message: "Pick a model for the LLM judge." }]
      : []),
  ];
}

function reasonsOf(judge: JudgeDraft): DecisionReasons | undefined {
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

function numberOr(value: unknown, fallback: number): number | undefined {
  if (value === undefined || value === null) return fallback;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function categoriesOf(value: unknown): JudgeCategory[] | undefined {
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
function judgeSettingsOf(
  settings: Record<string, unknown>,
  resultType: EvaluatorJudgeResultType,
): JudgeSettings | undefined {
  const model = settings.model ?? DEFAULT_LLM_JUDGE_MODEL;
  const prompt = settings.prompt ?? DEFAULT_PROMPTS[resultType];
  const categories = categoriesOf(settings.categories);
  // A score judge saved without a range runs on 0 to 1; any other judge has no range yet.
  const [lowest, highest] =
    resultType === "score" ? [0, 1] : [DEFAULT_JUDGE.scoreMin, DEFAULT_JUDGE.scoreMax];
  const scoreMin = numberOr(settings.min, lowest);
  const scoreMax = numberOr(settings.max, highest);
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

/** A topic clustering, query or PII evaluator read into the form; undefined for any other type. */
function specialisedReadingOf({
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
  return undefined;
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
  const specialised = specialisedReadingOf({ legacyType, config });
  if (specialised) return specialised;
  const resultType = RESULT_BY_LEGACY_TYPE[legacyType];
  if (!resultType) {
    return READ_ONLY(
      `This evaluation runs ${legacyType || "an evaluator"}, which this editor does not edit yet.`,
    );
  }
  const settings = judgeSettingsOf(recordOf(config.settings), resultType);
  if (!settings) return READ_ONLY("The evaluator holds settings this editor cannot show.");
  const { model, prompt, categories, scoreMin, scoreMax } = settings;
  const reading = readEvaluatorEngine({
    type: evaluator.type,
    config: evaluator.config,
    engine: evaluator.engine,
    isDecisionModel: isDecisionModelId,
  });
  const engine: EvaluatorEngine | null = reading.kind === "engine" ? reading.engine : null;
  if (hasDescribedReasons(engine)) {
    return READ_ONLY("Its reasons on fail have descriptions this editor does not show yet.");
  }
  const isDecision = isDecisionModelId(model);
  const storedFailOn = engine && "failOn" in engine ? engine.failOn : undefined;
  const asks = decisionAsksOf(engine);
  return {
    kind: "editable",
    judge: {
      ...DEFAULT_JUDGE,
      engine: isDecision ? "decision" : "llm_judge",
      llmModel: isDecision ? "" : model,
      decisionModel: isDecision ? model : "",
      resultType,
      prompt,
      ...messagesModeOf({ isDecision, settings: config.settings }),
      categories,
      failOn: storedFailOn ?? (resultType === "pass_fail" ? ["false"] : []),
      scoreMin,
      scoreMax,
      questions: asks.questions ?? [],
      reasons: (asks.reasons?.options ?? []).map((option) => option.name),
    },
    base: { type: "evaluator", config },
  };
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
  const missing = isPrompted ? undefined : missingFieldsIssueOf({ saved: judge.saved, variables });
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
function savedInputTypeOf({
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
      type: savedInputTypeOf({ base, identifier }) ?? "str",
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
  const base = { resultType: judge.resultType, ...(failOn ? { failOn } : {}) };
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
  const questions = judge.questions.filter((question) => question.instructions.trim().length > 0);
  const reasons = reasonsOf(judge);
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
  const kind = judge.engine === "decision" ? "decision" : "llm_judge";
  const settings = judgeSettingsWriteOf({ judge, kind, baseConfig });
  const evaluatorType = LEGACY_TYPE_BY_RESULT[judge.resultType];
  const failOn = judge.resultType === "score" ? null : [...judge.failOn];
  const decisionAsks = kind === "decision" ? writtenAsksOf(judge) : null;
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

/** A judge's settings, keeping the saved ones this editor does not show. */
function judgeSettingsWriteOf({
  judge,
  kind,
  baseConfig,
}: {
  judge: JudgeDraft;
  kind: "decision" | "llm_judge";
  baseConfig: Record<string, unknown>;
}): Record<string, unknown> {
  const kept = Object.fromEntries(
    Object.entries(recordOf(baseConfig.settings)).filter(
      ([key]) => !(JUDGE_SETTING_KEYS as readonly string[]).includes(key),
    ),
  );
  return {
    ...kept,
    model: kind === "decision" ? judge.decisionModel : judge.llmModel,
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

/** A saved evaluator as a test runs it; nothing of it is ever written back. */
function savedWriteOf(saved: SavedEvaluator | null): JudgeWrite {
  const config = recordOf(saved?.config);
  const reading = saved && readEvaluatorEngine({ ...saved, isDecisionModel: isDecisionModelId });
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

/** What creating an evaluator from a draft sends; the default failing answers go unnamed. */
export function newEvaluatorOf({ type, config, failOn, decisionAsks, engine }: JudgeWrite): Pick<
  JudgeWrite,
  "type" | "config"
> & {
  failOn?: string[];
  decisionAsks?: NonNullable<JudgeWrite["decisionAsks"]>;
} {
  const isDefault = isJudgeEngine(engine) && isDefaultFailOn(engine);
  return {
    type,
    config,
    ...(failOn && !isDefault ? { failOn } : {}),
    ...(decisionAsks ? { decisionAsks } : {}),
  };
}

/** Whether two drafts would save the same evaluator, so an unchanged judge writes no version. */
export function isSameJudge(a: JudgeWrite, b: JudgeWrite): boolean {
  return (
    JSON.stringify([a.type, a.config, a.failOn, a.decisionAsks]) ===
    JSON.stringify([b.type, b.config, b.failOn, b.decisionAsks])
  );
}

/**
 * What the cost strip prices: the picked engine with its model, prompt and question count. A
 * saved evaluator this editor cannot read has no price here.
 */
export function estimateEngineOf(draft: JudgeDraft):
  | Readonly<{
      kind: Exclude<JudgeEngineKind, "topics">;
      model?: string;
      prompt?: string;
      questions?: number;
    }>
  | undefined {
  const judge = judgeRunOf(draft);
  if (!judge.engine || judge.engine === "specialised") return undefined;
  if (judge.engine === "topics") return { kind: "specialised" };
  if (judge.engine === "code" || judge.engine === "query" || judge.engine === "pii") {
    return { kind: judge.engine };
  }
  const reasons = judge.resultType !== "score" && judge.reasons.some((name) => name.trim()) ? 1 : 0;
  return judge.engine === "decision"
    ? {
        kind: "decision",
        ...(judge.decisionModel ? { model: judge.decisionModel } : {}),
        prompt: judge.prompt,
        questions: Math.min(6, 1 + judge.questions.length + reasons),
      }
    : {
        kind: "llm_judge",
        ...(judge.llmModel ? { model: judge.llmModel } : {}),
        prompt: judgePromptText(judge),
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
