/**
 * Exact match and Text rules as the online evaluation editor holds them: their settings in plain
 * choices, the program the settings become, and the member's own code once that program is edited.
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import { AVAILABLE_EVALUATORS, type EvaluatorEngine } from "@langwatch/evaluator-contract";
import { exactCheckProgramOf } from "@langwatch/evaluator-contract/exact-checks";

/** The checks the editor writes from plain choices, as its engines name them. */
export type ExactCheckKind = "exact_match" | "text_rules";

const EVALUATOR_TYPES = {
  exact_match: "langevals/exact_match",
  text_rules: "langevals/basic",
} as const satisfies Record<ExactCheckKind, string>;

export const EXACT_CHECK_LABELS: Readonly<Record<ExactCheckKind, string>> = {
  exact_match: "Exact match",
  text_rules: "Text rules",
};

/** What Exact match overlooks when it compares the two texts. */
export type ExactMatchJudge = Readonly<{
  ignoresCase: boolean;
  ignoresOuterSpaces: boolean;
  ignoresPunctuation: boolean;
}>;

export const EXACT_MATCH_CHOICES = [
  { key: "ignoresCase", label: "Ignore upper and lower case" },
  { key: "ignoresOuterSpaces", label: "Ignore spaces at the start and end" },
  { key: "ignoresPunctuation", label: "Ignore punctuation" },
] as const satisfies readonly Readonly<{ key: keyof ExactMatchJudge; label: string }>[];

export const TEXT_RULE_FIELDS = [
  { value: "output", label: "Output" },
  { value: "input", label: "Input" },
] as const;

export const TEXT_RULE_KINDS = [
  { value: "contains", label: "contains" },
  { value: "not_contains", label: "does not contain" },
  { value: "matches_regex", label: "matches pattern" },
  { value: "not_matches_regex", label: "does not match pattern" },
] as const;

export type TextRule = Readonly<{
  field: (typeof TEXT_RULE_FIELDS)[number]["value"];
  rule: (typeof TEXT_RULE_KINDS)[number]["value"];
  value: string;
}>;

/** The settings of both checks, so switching between them loses neither. */
export type ExactChecks = Readonly<{ match: ExactMatchJudge; rules: readonly TextRule[] }>;

/** The check a member's own code was edited from, and the code the edit took the place of. */
export type OwnCodeOrigin = Readonly<{ check: ExactCheckKind; replacedCode: string }>;

export const NEW_TEXT_RULE: TextRule = { field: "output", rule: "contains", value: "" };

export const DEFAULT_EXACT_CHECKS: ExactChecks = {
  match: { ignoresCase: true, ignoresOuterSpaces: true, ignoresPunctuation: true },
  rules: [NEW_TEXT_RULE],
};

/** The variables each check reads, as the parameters of its program. */
export const EXACT_CHECK_VARIABLES: Readonly<Record<ExactCheckKind, readonly string[]>> = {
  exact_match: ["output", "expected_output"],
  text_rules: ["input", "output"],
};

export function isExactCheck(engine: string | null): engine is ExactCheckKind {
  return engine === "exact_match" || engine === "text_rules";
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The rules a saved evaluator runs: its own, or the catalogue's where it names none. A rule that
 * names no field reads the output, and keeps every other key it holds.
 */
function savedRulesOf(settings: Record<string, unknown>): readonly TextRule[] {
  const rules =
    settings.rules ??
    recordOf(recordOf(AVAILABLE_EVALUATORS[EVALUATOR_TYPES.text_rules]?.settings).rules).default;
  return (rules as TextRule[]).map((rule) => ({ ...rule, field: rule.field ?? "output" }));
}

/** A saved evaluator as one of the two checks, or why it is neither. */
export type ExactCheckReading =
  | Readonly<{ kind: "check"; check: ExactCheckKind; checks: ExactChecks }>
  | Readonly<{ kind: "unreadable" }>
  | Readonly<{ kind: "another" }>;

/** Reads a saved evaluator's settings into the form's choices. */
export function exactCheckReadingOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: unknown;
}): ExactCheckReading {
  const saved = recordOf(settings);
  const kinds = Object.keys(EVALUATOR_TYPES) as ExactCheckKind[];
  const check = kinds.find((kind) => EVALUATOR_TYPES[kind] === evaluatorType);
  if (!check) return { kind: "another" };
  const program = exactCheckProgramOf({ evaluatorType: EVALUATOR_TYPES[check], settings: saved });
  if (program.kind === "refused") return { kind: "unreadable" };
  if (check === "text_rules") {
    return {
      kind: "check",
      check,
      checks: { ...DEFAULT_EXACT_CHECKS, rules: savedRulesOf(saved) },
    };
  }
  const match = {
    ignoresCase: saved.case_sensitive !== true,
    ignoresOuterSpaces: saved.trim_whitespace !== false,
    ignoresPunctuation: saved.remove_punctuation !== false,
  };
  return { kind: "check", check, checks: { ...DEFAULT_EXACT_CHECKS, match } };
}

/** The settings and engine a check saves, keeping every other key the saved settings hold. */
export function exactCheckWriteOf({
  check,
  checks,
  baseConfig = {},
}: {
  check: ExactCheckKind;
  checks: ExactChecks;
  /** The saved evaluator's config, whose settings are kept when it is the same check. */
  baseConfig?: Record<string, unknown>;
}): {
  evaluatorType: (typeof EVALUATOR_TYPES)[ExactCheckKind];
  settings: Record<string, unknown>;
  engine: EvaluatorEngine;
} {
  const evaluatorType = EVALUATOR_TYPES[check];
  const kept = baseConfig.evaluatorType === evaluatorType ? recordOf(baseConfig.settings) : {};
  const { match, rules } = checks;
  const own =
    check === "exact_match"
      ? {
          case_sensitive: !match.ignoresCase,
          trim_whitespace: match.ignoresOuterSpaces,
          remove_punctuation: match.ignoresPunctuation,
        }
      : { rules: rules.map((rule) => ({ ...rule })) };
  return {
    evaluatorType,
    settings: { ...kept, ...own },
    engine: { kind: "specialised", evaluatorType },
  };
}

/** The whole program a check runs, as "Show code" shows it. */
export function exactCheckCodeOf({
  check,
  checks,
}: {
  check: ExactCheckKind;
  checks: ExactChecks;
}): string {
  const program = exactCheckProgramOf(exactCheckWriteOf({ check, checks }));
  return program.kind === "code" ? program.config.code : "";
}

/** The variables the rules read; a rule set reads only the ones its rules name. */
export function exactCheckReadsOf({
  check,
  checks,
}: {
  check: ExactCheckKind;
  checks: ExactChecks;
}): readonly string[] {
  if (check === "exact_match") return EXACT_CHECK_VARIABLES.exact_match;
  return EXACT_CHECK_VARIABLES.text_rules.filter((name) =>
    checks.rules.some(({ field }) => field === name),
  );
}

/** What the check reads and the query does not select, in words. Empty when it has all of it. */
export function exactCheckMissingOf({
  check,
  checks,
  variables,
}: {
  check: ExactCheckKind;
  checks: ExactChecks;
  variables: readonly string[];
}): string[] {
  const missing = exactCheckReadsOf({ check, checks }).filter((name) => !variables.includes(name));
  if (missing.length === 0) return [];
  const verb = check === "exact_match" ? "compares" : "read";
  const them = missing.length > 1 ? "them" : "it";
  return [
    `${EXACT_CHECK_LABELS[check]} ${verb} ${missing.join(" and ")}, which the query does not select. Add ${them} in What to evaluate.`,
  ];
}

/** What stops a check from saving; an empty list saves. */
export function exactCheckIssuesOf({
  check,
  checks,
  variables,
}: {
  check: ExactCheckKind;
  checks: ExactChecks;
  variables: readonly string[];
}): string[] {
  const issues: string[] = [];
  if (check === "text_rules" && checks.rules.length === 0) issues.push("Add at least one rule.");
  if (check === "text_rules" && checks.rules.some(({ value }) => value === "")) {
    issues.push("Write the text of each rule, or remove the empty one.");
  }
  return [...issues, ...exactCheckMissingOf({ check, checks, variables })];
}
