/**
 * The exact checks: built-in evaluators with one right answer, each written from its settings as
 * a Python program the code engine runs (ADR-287). The program gives langevals' verdict.
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import { codeEvaluatorOutputFields, type CodeEvaluatorConfig } from "./code-evaluator.ts";
import { evaluatorsSchema } from "./evaluators.ts";
import {
  BASIC_CHECK_CODE,
  COMPETITOR_BLOCKLIST_CODE,
  EXACT_MATCH_CODE,
  VALID_FORMAT_CODE,
} from "./exact-checks.python.ts";

export const EXACT_CHECK_TYPES = [
  "langevals/exact_match",
  "langevals/basic",
  "langevals/competitor_blocklist",
  "langevals/valid_format",
] as const;

export type ExactCheckType = (typeof EXACT_CHECK_TYPES)[number];

export const isExactCheckType = (evaluatorType: string): evaluatorType is ExactCheckType =>
  (EXACT_CHECK_TYPES as readonly string[]).includes(evaluatorType);

/** The error type of a run the code engine cannot do here at all, so another service must. */
export const EXACT_CHECK_ENGINE_UNAVAILABLE = "ExactCheckEngineUnavailable";

/** The fields each check reads, as the parameters of its program. */
const INPUTS: Readonly<Record<ExactCheckType, readonly string[]>> = {
  "langevals/exact_match": ["output", "expected_output"],
  "langevals/basic": ["input", "output"],
  "langevals/competitor_blocklist": ["input", "output"],
  "langevals/valid_format": ["output"],
};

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
  const parsed = shape[evaluatorType].shape.settings.safeParse(settings);
  if (!parsed.success) return { kind: "refused" };
  const { format, json_schema: schema } = parsed.data;
  const constants = { JSON_SCHEMA: schema ? pythonLiteral(schema) : "None" };
  return withConstants(VALID_FORMAT_CODE[format], format === "json" ? constants : {});
}

function withConstants(
  program: Readonly<{ imports: string; body: string }>,
  constants: Readonly<Record<string, string>>,
): ExactCheckSource {
  const lines = Object.entries(constants).map(([name, value]) => `${name} = ${value}\n`);
  const settings = lines.length === 0 ? "" : `${lines.join("")}\n\n`;
  return { kind: "code", code: `${program.imports}\n${settings}${program.body}` };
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
  // A setting saved as null was left empty in the form, which reads as its default.
  const given = Object.fromEntries(
    Object.entries(settings ?? {}).filter(([, value]) => value !== null),
  );
  const source = sourceOf({ evaluatorType, settings: given });
  if (source.kind === "refused") return source;
  return {
    kind: "code",
    config: {
      code: source.code,
      inputs: INPUTS[evaluatorType].map((identifier) => ({ identifier, type: "str" })),
      outputs: codeEvaluatorOutputFields.map((field) => ({ ...field })),
    },
  };
}
