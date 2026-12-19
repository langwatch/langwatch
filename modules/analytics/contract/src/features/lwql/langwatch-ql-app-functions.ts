/**
 * LangWatchQL app functions: a name whose value the application computes
 * rather than the database. Only the portable half lives here.
 * @see specs/lwql/app-functions.feature
 */

/** An option literal, which must be a literal so the plan is the statement's. */
export type LangWatchQLAppFunctionOption = string | number | readonly string[];

/**
 * The parameter a text hydration binds the traces it wants to. Reserved: a
 * statement that binds it has its value overwritten by the one the hydration
 * is about.
 */
export const LWQL_HYDRATION_TRACE_IDS_PARAMETER = "lwql_hydration_trace_ids";

/** The parameter a page binds its conversations to, when given them. Reserved the same way. */
export const LWQL_HYDRATION_CONVERSATION_IDS_PARAMETER = "lwql_hydration_conversation_ids";

/** The column a page's conversations restrict: a statement given them must output it. */
export const LWQL_PASS_CONVERSATION_COLUMN = "ConversationId";

/**
 * The extraction call nested inside an eval call, the usual way to write one.
 * The identity UDFs leave the inner function's key in the column, so hydration
 * runs the extraction first and judges what it produced.
 */
export interface LangWatchQLAppFunctionSource {
  readonly function: string;
  readonly options: readonly LangWatchQLAppFunctionOption[];
}

/** One app-function call the validator read off a statement's projection. */
export interface LangWatchQLAppFunctionCall {
  /** The output column the caller aliased the call to. */
  readonly column: string;
  readonly function: string;
  /** The literal options, in the order the function declares them. */
  readonly options: readonly LangWatchQLAppFunctionOption[];
  /** The extraction call this one judges, for an eval function written over one. */
  readonly source?: LangWatchQLAppFunctionSource;
}

/**
 * Which part of a verdict an eval function's column carries. A judge answers
 * one judgement per question, and each function publishes one reading of it.
 */
export const LWQL_JUDGEMENT_READINGS = [
  "probability",
  "passed",
  "score",
  "label",
  "probabilities",
] as const;

export type LangWatchQLJudgementReading = (typeof LWQL_JUDGEMENT_READINGS)[number];

/**
 * What kind of question an eval function asks. Declared here rather than read
 * from the judging module, because the dependency runs the other way: a judge
 * reads LangWatchQL's vocabulary, never the reverse.
 */
export const LWQL_JUDGEMENT_KINDS = ["boolean", "score", "category"] as const;

export type LangWatchQLJudgementKind = (typeof LWQL_JUDGEMENT_KINDS)[number];

/** How one eval function asks its question and reads its answer. */
export interface LangWatchQLJudgement {
  readonly kind: LangWatchQLJudgementKind;
  readonly reads: LangWatchQLJudgementReading;
}

/** What one eval call asks, as the judge behind it is asked it. */
export type LangWatchQLJudgementAsked =
  | Readonly<{
      kind: "boolean";
      instructions: string;
      /** What counts as yes, then what counts as no. A boundary has two sides. */
      criteria?: readonly [string, string];
    }>
  | Readonly<{
      kind: "score";
      instructions: string;
      /** Inclusive bounds. Every whole number between them is a level. */
      range: Readonly<{ min: number; max: number }>;
    }>
  | Readonly<{
      kind: "category";
      instructions: string;
      options: readonly Readonly<{ name: string; description: string }>[];
    }>;

/** The extraction an eval call judges, named with the kind of key it reads one trace by. */
export type LangWatchQLJudgedText = Readonly<{
  /** The extraction function, e.g. `llm_readable_trace`. */
  function: string;
  keyKind: "trace" | "span";
}>;

/**
 * One judged column of a statement: the question its call asks, plus how the
 * column reads the answer. Derived from the catalogue, so a caller never has
 * to know which option of an eval function is its threshold, range or list.
 */
export type LangWatchQLJudgementCall = Readonly<{
  /** The output column the call was aliased to, which names the question. */
  column: string;
  /** The eval function that asked it. */
  function: string;
  reads: LangWatchQLJudgementReading;
  /** Where a boolean call's probability becomes a pass. */
  threshold?: number;
  /**
   * The trace's or span's extraction the call judges, which ties its verdict to that trace
   * (ADR-189). Absent for a thread's text or a literal one, which belong to no single trace.
   */
  judgedText?: LangWatchQLJudgedText;
}> &
  LangWatchQLJudgementAsked;

/** A bound parameter an admitted statement declares, e.g. `{since:DateTime}`. */
export interface LangWatchQLDeclaredParameter {
  readonly name: string;
  /** The declared ClickHouse type, as the caller wrote it. */
  readonly type: string;
}

/**
 * What the validator answers about a statement it admitted. A refusal is
 * thrown, so this is the accepted shape and there is no other.
 */
export interface LangWatchQLAcceptedStatement {
  readonly parameters: readonly LangWatchQLDeclaredParameter[];
  /** The app-function calls the projection made, in projection order. */
  readonly appFunctions: readonly LangWatchQLAppFunctionCall[];
}
