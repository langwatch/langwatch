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
import { exactMatchAnswerOf } from "./evaluator-exact-match.rules.ts";

type Texts = Readonly<Record<string, string>>;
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
  judge: (input: { settings: Record<string, unknown>; texts: Texts }) => DirectAnswer;
}>;

/** Longer code goes to the sandbox unread: finding out whether it is a program takes time too. */
const MAX_CODE_CHARACTERS = 100_000;

const SWITCH = /^([A-Z_]+) = (True|False)$/gm;
const NAME_LINE = /^ {4}("[^\n]*"),$/gm;
const RULE_LINE = /^ {4}(\{[^\n]*\}),$/gm;
const { shape } = evaluatorsSchema;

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
];

const namesOf = ({ inputs }: CodeEvaluatorConfig): string =>
  inputs
    .map(({ identifier }) => identifier)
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
      namesOf(program.config) === namesOf(config);
    return isTheProgram ? [settings] : [];
  } catch {
    // Code that only looks like the program, with a line that is no rule.
    return [];
  }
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
  const texts: Record<string, string> = {};
  let characters = 0;
  for (const { identifier } of config.inputs) {
    const value = data[identifier];
    if (typeof value !== "string") return LEFT_TO_PROGRAM;
    texts[identifier] = value;
    characters += value.length;
  }
  for (const check of DIRECT_CHECKS) {
    if (characters > check.maxCharacters) continue;
    const [settings] = findSettings({ check, config });
    if (settings) return check.judge({ settings, texts });
  }
  return LEFT_TO_PROGRAM;
}
