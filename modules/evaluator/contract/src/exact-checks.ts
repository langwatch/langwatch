/**
 * The exact checks: built-in evaluators with one right answer, each written from its settings as
 * a Python program with langevals' verdict (ADR-287). The evaluator module answers some itself.
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  codeEvaluatorOutputFields,
  type CodeEvaluatorConfig,
  type ExactCheckType,
} from "./code-evaluator.ts";
import { evaluatorsSchema } from "./evaluators.ts";
import {
  type ContextDistance,
  contextF1Code,
  contextPrecisionCode,
  contextRecallCode,
} from "./exact-checks.contexts.python.ts";
import { withoutNulls } from "./exact-checks.direct.ts";
import {
  BASIC_CHECK_CODE,
  COMPETITOR_BLOCKLIST_CODE,
  EXACT_MATCH_CODE,
  type ExactCheckPython,
  VALID_FORMAT_CODE,
} from "./exact-checks.python.ts";

export type { ContextDistance };
export {
  areComparableNames,
  type BasicRule,
  basicRuleWordsOf,
  isPlainBasicRule,
  judgesStreamedChunks,
  MAX_BASIC_RULES,
  MAX_SEARCH_COST,
  searchCostPerCharacterOf,
} from "./exact-checks.direct.ts";

const text = (identifier: string) => ({ identifier, type: "str" });
const CONTEXTS = ["contexts", "expected_contexts"].map((identifier) => ({
  identifier,
  type: "list[str]",
}));

/** The fields each check reads, as the parameters of its program. */
const INPUTS: Readonly<Record<ExactCheckType, CodeEvaluatorConfig["inputs"]>> = {
  "langevals/exact_match": [text("output"), text("expected_output")],
  "langevals/basic": [text("input"), text("output")],
  "langevals/competitor_blocklist": [text("input"), text("output")],
  "langevals/valid_format": [text("output")],
  "ragas/context_precision": CONTEXTS,
  "ragas/context_recall": CONTEXTS,
  "ragas/context_f1": CONTEXTS,
};

const CONTEXT_CODE = {
  "ragas/context_precision": contextPrecisionCode,
  "ragas/context_recall": contextRecallCode,
  "ragas/context_f1": contextF1Code,
} as const;
const isContextCheck = (type: ExactCheckType): type is keyof typeof CONTEXT_CODE =>
  Object.hasOwn(CONTEXT_CODE, type);

const pythonBool = (value: boolean): string => (value ? "True" : "False");
/** JSON text of a string, or of a list or object that holds only strings, is a Python literal. */
const pythonLiteral = (value: string | readonly unknown[]): string => JSON.stringify(value);

/** One element per line, so a person can read and edit the list. */
function pythonList(items: readonly unknown[]): string {
  if (items.length === 0) return "[]";
  return `[\n${items.map((item) => `    ${JSON.stringify(item)},\n`).join("")}]`;
}

type ExactCheckSource = Readonly<{ kind: "code"; code: string }> | Readonly<{ kind: "refused" }>;

/** The constants a check's settings become, above the program that reads them. */
function sourceOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: ExactCheckType;
  settings: Record<string, unknown>;
}): ExactCheckSource {
  const { shape } = evaluatorsSchema;
  if (evaluatorType === "langevals/exact_match") {
    const parsed = shape[evaluatorType].shape.settings.safeParse(settings);
    if (!parsed.success) return { kind: "refused" };
    return withConstants(EXACT_MATCH_CODE, {
      CASE_SENSITIVE: pythonBool(parsed.data.case_sensitive),
      TRIM_WHITESPACE: pythonBool(parsed.data.trim_whitespace),
      REMOVE_PUNCTUATION: pythonBool(parsed.data.remove_punctuation),
    });
  }
  if (evaluatorType === "langevals/basic") {
    const parsed = shape[evaluatorType].shape.settings.safeParse(settings);
    if (!parsed.success) return { kind: "refused" };
    return withConstants(BASIC_CHECK_CODE, { RULES: pythonList(parsed.data.rules) });
  }
  if (evaluatorType === "langevals/competitor_blocklist") {
    const parsed = shape[evaluatorType].shape.settings.safeParse(settings);
    if (!parsed.success) return { kind: "refused" };
    return withConstants(COMPETITOR_BLOCKLIST_CODE, {
      COMPETITORS: pythonList(parsed.data.competitors),
    });
  }
  if (isContextCheck(evaluatorType)) {
    const parsed = shape[evaluatorType].shape.settings.safeParse(settings);
    if (!parsed.success) return { kind: "refused" };
    return withConstants(CONTEXT_CODE[evaluatorType](parsed.data.distance_measure), {});
  }
  const parsed = shape[evaluatorType].shape.settings.safeParse(settings);
  if (!parsed.success) return { kind: "refused" };
  const { format, json_schema: schema } = parsed.data;
  const constants = { JSON_SCHEMA: schema ? pythonLiteral(schema) : "None" };
  return withConstants(VALID_FORMAT_CODE[format], format === "json" ? constants : {});
}

function withConstants(
  program: ExactCheckPython,
  constants: Readonly<Record<string, string>>,
): ExactCheckSource {
  const lines = Object.entries(constants).map(([name, value]) => `${name} = ${value}\n`);
  const settings = lines.length === 0 ? "" : `${lines.join("")}\n\n`;
  const imports = program.imports === "" ? "" : `${program.imports}\n`;
  return { kind: "code", code: `${imports}${settings}${program.body}` };
}

/** What an exact check runs as: its code, or why its settings have none. */
export type ExactCheckProgram =
  | Readonly<{ kind: "code"; config: CodeEvaluatorConfig }>
  /** The settings are ones the catalogue entry does not accept. */
  | Readonly<{ kind: "refused" }>;

/** The one place that turns an exact check and its settings into a code evaluator's config. */
export function exactCheckProgramOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: ExactCheckType;
  settings: Record<string, unknown> | null | undefined;
}): ExactCheckProgram {
  const source = sourceOf({ evaluatorType, settings: withoutNulls(settings) });
  if (source.kind === "refused") return source;
  return {
    kind: "code",
    config: {
      code: source.code,
      inputs: INPUTS[evaluatorType].map((field) => ({ ...field })),
      outputs: codeEvaluatorOutputFields.map((field) => ({ ...field })),
    },
  };
}
