/**
 * Which langevals-run evaluators the upgrade moves onto a LangWatch engine, and what it writes
 * for language detection: a yes/no question for a decision model (ADR-234 move amendment).
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import {
  AVAILABLE_EVALUATORS,
  isNativeEvaluatorType,
  type EvaluatorConfig,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
  type Evaluators,
} from "@langwatch/evaluator-contract";

export const LINGUA_EVALUATOR_TYPE = "lingua/language_detection";
export const PII_EVALUATOR_TYPE = "presidio/pii_detection";
const JUDGE_EVALUATOR_TYPES: ReadonlySet<string> = new Set([
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
]);
/** A parser or a string check: a model question in its place would judge differently. */
const NO_EXACT_ENGINE_TYPES: ReadonlySet<string> = new Set([
  "langevals/exact_match",
  "langevals/basic",
  "langevals/valid_format",
  "ragas/bleu_score",
  "ragas/rouge_score",
]);

/** What the move does with one evaluator type. */
type EngineMoveAction =
  | Readonly<{ kind: "judge" }>
  | Readonly<{ kind: "pii" }>
  | Readonly<{ kind: "lingua" }>
  | Readonly<{ kind: "left"; reason: EvaluatorEngineMoveLeftReason }>;

/** The move's plan for one evaluator: an action on the type its config names, or none. */
export type EngineMovePlan =
  | (EngineMoveAction & Readonly<{ evaluatorType: string }>)
  /** Not run by langevals (native, code, workflow, query, topic clustering, unknown). */
  | Readonly<{ kind: "not_candidate" }>;

const left = (reason: EvaluatorEngineMoveLeftReason): EngineMoveAction => ({
  kind: "left",
  reason,
});

/** Whether langevals runs this type today: a generated catalogue entry, never a native one. */
function isLangevalsType(evaluatorType: string): boolean {
  return (
    Object.hasOwn(AVAILABLE_EVALUATORS, evaluatorType) && !isNativeEvaluatorType(evaluatorType)
  );
}

function actionOf(evaluatorType: string): EngineMoveAction {
  if (JUDGE_EVALUATOR_TYPES.has(evaluatorType)) return { kind: "judge" };
  if (evaluatorType === PII_EVALUATOR_TYPE) return { kind: "pii" };
  if (evaluatorType === LINGUA_EVALUATOR_TYPE) return { kind: "lingua" };
  if (NO_EXACT_ENGINE_TYPES.has(evaluatorType)) return left("no_exact_engine");
  if (evaluatorType.startsWith("ragas/")) return left("ragas_port_pending");
  if (evaluatorType.startsWith("azure/") || evaluatorType === "openai/moderation") {
    return left("billing_would_change");
  }
  return left("no_move_defined");
}

export function engineMovePlanOf({
  type,
  config,
}: {
  type: string;
  config: unknown;
}): EngineMovePlan {
  const evaluatorType = recordOf(config).evaluatorType;
  if (type !== "evaluator" || typeof evaluatorType !== "string") return { kind: "not_candidate" };
  if (!isLangevalsType(evaluatorType)) return { kind: "not_candidate" };
  return { ...actionOf(evaluatorType), evaluatorType };
}

type LinguaSettings = Evaluators[typeof LINGUA_EVALUATOR_TYPE]["settings"];
export type LinguaLanguageCode = NonNullable<LinguaSettings["expected_language"]>;

/** The English name of every language the lingua catalogue lets a person expect. */
export const LINGUA_LANGUAGE_NAMES: Readonly<Record<LinguaLanguageCode, string>> = {
  AF: "Afrikaans",
  AR: "Arabic",
  AZ: "Azerbaijani",
  BE: "Belarusian",
  BG: "Bulgarian",
  BN: "Bengali",
  BS: "Bosnian",
  CA: "Catalan",
  CS: "Czech",
  CY: "Welsh",
  DA: "Danish",
  DE: "German",
  EL: "Greek",
  EN: "English",
  EO: "Esperanto",
  ES: "Spanish",
  ET: "Estonian",
  EU: "Basque",
  FA: "Persian",
  FI: "Finnish",
  FR: "French",
  GA: "Irish",
  GU: "Gujarati",
  HE: "Hebrew",
  HI: "Hindi",
  HR: "Croatian",
  HU: "Hungarian",
  HY: "Armenian",
  ID: "Indonesian",
  IS: "Icelandic",
  IT: "Italian",
  JA: "Japanese",
  KA: "Georgian",
  KK: "Kazakh",
  KO: "Korean",
  LA: "Latin",
  LG: "Ganda",
  LT: "Lithuanian",
  LV: "Latvian",
  MI: "Maori",
  MK: "Macedonian",
  MN: "Mongolian",
  MR: "Marathi",
  MS: "Malay",
  NB: "Norwegian Bokmål",
  NL: "Dutch",
  NN: "Norwegian Nynorsk",
  PA: "Punjabi",
  PL: "Polish",
  PT: "Portuguese",
  RO: "Romanian",
  RU: "Russian",
  SK: "Slovak",
  SL: "Slovenian",
  SN: "Shona",
  SO: "Somali",
  SQ: "Albanian",
  SR: "Serbian",
  ST: "Sotho",
  SV: "Swedish",
  SW: "Swahili",
  TA: "Tamil",
  TE: "Telugu",
  TH: "Thai",
  TL: "Tagalog",
  TN: "Tswana",
  TR: "Turkish",
  TS: "Tsonga",
  UK: "Ukrainian",
  UR: "Urdu",
  VI: "Vietnamese",
  XH: "Xhosa",
  YO: "Yoruba",
  ZH: "Chinese",
  ZU: "Zulu",
};

export const SAME_LANGUAGE_QUESTION = "Is the output written in the same language as the input?";

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The question a lingua check asks, or none when it expects a language the catalogue lacks. */
export type LinguaQuestion =
  | Readonly<{ kind: "question"; prompt: string }>
  | Readonly<{ kind: "no_question" }>;

/** The settings a lingua config runs: nested settings win, else its top-level fields. */
export function linguaQuestionOf(config: unknown): LinguaQuestion {
  const fields = recordOf(config);
  const nested = recordOf(fields.settings);
  const settings = Object.keys(nested).length > 0 ? nested : fields;
  if ((settings.check_for ?? "input_matches_output") === "input_matches_output") {
    return { kind: "question", prompt: SAME_LANGUAGE_QUESTION };
  }
  if (settings.check_for !== "output_matches_language") return { kind: "no_question" };
  const code = settings.expected_language;
  if (typeof code !== "string" || !Object.hasOwn(LINGUA_LANGUAGE_NAMES, code)) {
    return { kind: "no_question" };
  }
  const name = LINGUA_LANGUAGE_NAMES[code as LinguaLanguageCode];
  return { kind: "question", prompt: `Is the output written in ${name}?` };
}

/** The config a moved lingua check saves: a pass/fail judge on the decision model. */
export function linguaMovedConfigOf({
  model,
  prompt,
}: {
  model: string;
  prompt: string;
}): EvaluatorConfig {
  return { evaluatorType: "langevals/llm_boolean", settings: { model, prompt } };
}

export const LINGUA_MOVED_ENGINE: EvaluatorEngine = { kind: "decision", resultType: "pass_fail" };

/**
 * The first release that reads `langwatch/instant-preview` (langwatch/langwatch#9782): 3.22 to
 * 3.28 read only `langwatch/instant-evals`, older ones no decision model. Self-hosted may roll
 * back to the release it upgraded from, so it moves language detection only when that is newer.
 */
export const LINGUA_MOVED_MODEL_FIRST_READER_RELEASE = "3.29.0";

/** Whether language detection may move: never while the rollback target cannot read it. */
export function linguaMoveAllowedOf({
  isSaas,
  rollbackRelease,
}: {
  isSaas: boolean;
  rollbackRelease: string;
}): boolean {
  if (isSaas) return true;
  return compareReleases(rollbackRelease, LINGUA_MOVED_MODEL_FIRST_READER_RELEASE) >= 0;
}

/** The release an install would roll back to, or that its ledger recorded no run to say. */
export type RollbackRelease = { kind: "recorded"; release: string } | { kind: "no_runs" };

/**
 * The release this install would roll back to: the newest one the ledger recorded below the
 * installed one (its newest succeeded run), never the installed one. With none below, `no_runs`,
 * and the caller falls back to the oldest supported release.
 */
export function rollbackReleaseOf(succeededNewestFirst: readonly string[]): RollbackRelease {
  const installed = succeededNewestFirst[0];
  if (installed === undefined) return { kind: "no_runs" };
  const [previous] = succeededNewestFirst
    .filter((release) => compareReleases(release, installed) < 0)
    .toSorted((a, b) => compareReleases(b, a));
  return previous === undefined ? { kind: "no_runs" } : { kind: "recorded", release: previous };
}

/** Orders two `major.minor.patch` releases; a missing or non-numeric part reads as 0. */
export function compareReleases(a: string, b: string): number {
  const parts = (release: string) => release.split(".").map((part) => Number(part) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The history line a moved version carries. */
export function engineMoveCommitMessageOf(
  move:
    | { kind: "judge"; engine: EvaluatorEngine }
    | { kind: "pii" }
    | { kind: "lingua"; onLangWatch: boolean; prompt: string },
): string {
  if (move.kind === "pii") return "Moved to the LangWatch PII model by the upgrade";
  if (move.kind === "lingua") {
    const to = move.onLangWatch ? "LangWatch Instant" : "the project's own decision model";
    return `Moved to ${to} by the upgrade: asks '${move.prompt}'`;
  }
  return move.engine.kind === "decision"
    ? "Moved to the decision model judge by the upgrade"
    : "Moved to LangWatch's LLM judge by the upgrade";
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** Whether two stored engines say the same, key order aside. */
export function sameStoredEngine(
  a: EvaluatorEngine | null | undefined,
  b: EvaluatorEngine | null | undefined,
): boolean {
  return JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));
}
