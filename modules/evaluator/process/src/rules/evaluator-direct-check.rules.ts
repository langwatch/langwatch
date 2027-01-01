/**
 * The fixed programs this process answers itself, with no sandbox (ADR-287), found by their code:
 * a program someone changed is not one of them, so it runs as code. To add a check, add an entry.
 * An entry never runs a pattern a member wrote, and leaves a pair it cannot judge to the sandbox.
 */
import {
  type CodeEvaluatorConfig,
  evaluatorsSchema,
  type ExactCheckType,
} from "@langwatch/evaluator-contract";
import { exactCheckProgramOf } from "@langwatch/evaluator-contract/exact-checks";

import { basicCheckAnswerOf } from "./evaluator-basic-check.rules.ts";
import { competitorNamesAnswerOf } from "./evaluator-competitor-names.rules.ts";
import { contextCheckAnswerOf, type ContextCheckType } from "./evaluator-context-check.rules.ts";
import { exactMatchAnswerOf } from "./evaluator-exact-match.rules.ts";

type Texts = Readonly<Record<string, string>>;
type Lists = Readonly<Record<string, readonly string[]>>;
/** The answer of a program this process knows, or that the sandbox has to run the code. */
export type DirectAnswer =
  | Readonly<{ kind: "answered"; answer: Readonly<Record<string, unknown>> }>
  | Readonly<{ kind: "left_to_program" }>;
const LEFT_TO_PROGRAM: DirectAnswer = { kind: "left_to_program" };

type DirectCheck = Readonly<{
  evaluatorType: ExactCheckType;
  /** Longer texts go to the sandbox, so one check never holds the process for long. */
  maxCharacters: number;
  /** The settings written at the top of the program; the program they write has to be the code. */
  settingsOf: (code: string) => Record<string, unknown>;
  judge: (input: { settings: Record<string, unknown>; texts: Texts; lists: Lists }) => DirectAnswer;
}>;

/** Longer code goes to the sandbox unread: finding out whether it is a program takes time too. */
const MAX_CODE_CHARACTERS = 100_000;
/** What a text of a list counts for besides its characters, so many empty ones are not free. */
const SIZE_OF_A_TEXT = 10;

const SWITCH = /^([A-Z_]+) = (True|False)$/gm;
const NAME_LINE = /^ {4}("[^\n]*"),$/gm;
const RULE_LINE = /^ {4}(\{[^\n]*\}),$/gm;
const DISTANCE = /^from rapidfuzz\.distance import ([A-Za-z]+)$/m;
/** The setting each measure's import stands for. */
const DISTANCE_SETTING: Readonly<Record<string, string>> = {
  Levenshtein: "levenshtein",
  Hamming: "hamming",
  Jaro: "jaro",
  JaroWinkler: "jaro_winkler",
};
const { shape } = evaluatorsSchema;

const contextCheckOf = (evaluatorType: ContextCheckType): DirectCheck => ({
  evaluatorType,
  maxCharacters: 1_000_000,
  settingsOf: (code) => ({
    distance_measure: DISTANCE_SETTING[DISTANCE.exec(code)?.[1] ?? ""],
  }),
  judge: ({ settings, lists: { contexts, expected_contexts: expected } }) =>
    contexts && expected
      ? contextCheckAnswerOf({
          evaluatorType,
          distance: shape[evaluatorType].shape.settings.parse(settings).distance_measure,
          contexts,
          expected,
        })
      : LEFT_TO_PROGRAM,
});

const DIRECT_CHECKS: readonly DirectCheck[] = [
  {
    evaluatorType: "langevals/exact_match",
    maxCharacters: 30_000,
    settingsOf: (code) =>
      Object.fromEntries(
        [...code.matchAll(SWITCH)].map(([, name = "", value]) => [
          name.toLowerCase(),
          value === "True",
        ]),
      ),
    judge: ({ settings, texts: { output = "", expected_output: expected = "" } }) =>
      exactMatchAnswerOf({
        settings: shape["langevals/exact_match"].shape.settings.parse(settings),
        output,
        expected,
      }),
  },
  {
    evaluatorType: "langevals/basic",
    maxCharacters: 250_000,
    settingsOf: (code) => ({
      rules: [...code.matchAll(RULE_LINE)].map(([, rule = ""]): unknown => JSON.parse(rule)),
    }),
    judge: ({ settings, texts: { input = "", output = "" } }) =>
      basicCheckAnswerOf({
        ...shape["langevals/basic"].shape.settings.parse(settings),
        texts: { input, output },
      }),
  },
  {
    evaluatorType: "langevals/competitor_blocklist",
    maxCharacters: 250_000,
    settingsOf: (code) => ({
      competitors: [...code.matchAll(NAME_LINE)].map(([, name = ""]): unknown => JSON.parse(name)),
    }),
    judge: ({ settings, texts: { input = "", output = "" } }) =>
      competitorNamesAnswerOf({
        names: shape["langevals/competitor_blocklist"].shape.settings.parse(settings).competitors,
        input,
        output,
      }),
  },
  contextCheckOf("ragas/context_precision"),
  contextCheckOf("ragas/context_recall"),
  contextCheckOf("ragas/context_f1"),
];

const MAX_CHARACTERS = Math.max(...DIRECT_CHECKS.map(({ maxCharacters }) => maxCharacters));

const inputsOf = ({ inputs }: CodeEvaluatorConfig): string =>
  inputs
    .map(({ identifier, type }) => `${identifier}: ${type}`)
    .toSorted()
    .join();

/** The settings the check would have written this very program from, when it did. */
function findSettings({
  check: { evaluatorType, settingsOf },
  config,
}: {
  check: DirectCheck;
  config: CodeEvaluatorConfig;
}): Record<string, unknown>[] {
  try {
    const settings = settingsOf(config.code);
    const program = exactCheckProgramOf({ evaluatorType, settings });
    const isTheProgram =
      program.kind === "code" &&
      program.config.code === config.code &&
      inputsOf(program.config) === inputsOf(config);
    return isTheProgram ? [settings] : [];
  } catch {
    // Code that only looks like the program, with a line that is no rule.
    return [];
  }
}

/** Whole characters only: the two languages count half of one differently. */
const isListOfTexts = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((text) => typeof text === "string" && !/\p{Surrogate}/u.test(text));

/** The characters of a value, counted before anything reads them. */
function sizeOf(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (!Array.isArray(value)) return 0;
  const size = value.length * SIZE_OF_A_TEXT;
  if (size > MAX_CHARACTERS) return size;
  return value.reduce<number>((sum, text) => sum + sizeOf(text), size);
}

/** What a fixed program answers on these texts, when this process knows the program. */
export function directAnswerOf({
  config,
  data,
}: {
  config: CodeEvaluatorConfig;
  data: Readonly<Record<string, unknown>>;
}): DirectAnswer {
  if (config.code.length > MAX_CODE_CHARACTERS) return LEFT_TO_PROGRAM;
  const characters = config.inputs.reduce(
    (sum, { identifier }) => sum + sizeOf(data[identifier]),
    0,
  );
  if (characters > MAX_CHARACTERS) return LEFT_TO_PROGRAM;
  const texts: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  for (const { identifier, type } of config.inputs) {
    const value = data[identifier];
    if (type === "list[str]" && isListOfTexts(value)) {
      lists[identifier] = value;
      continue;
    }
    if (type === "list[str]" || typeof value !== "string") return LEFT_TO_PROGRAM;
    texts[identifier] = value;
  }
  for (const check of DIRECT_CHECKS) {
    if (characters > check.maxCharacters) continue;
    const [settings] = findSettings({ check, config });
    if (settings) return check.judge({ settings, texts, lists });
  }
  return LEFT_TO_PROGRAM;
}
