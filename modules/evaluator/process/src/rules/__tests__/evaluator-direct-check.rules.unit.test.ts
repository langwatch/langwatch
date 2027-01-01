/**
 * @vitest-environment node
 * The checks this process answers itself, against the Python program each one stands for.
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import type { CodeEvaluatorConfig, ExactCheckType } from "@langwatch/evaluator-contract";
import {
  exactCheckProgramOf,
  judgesStreamedChunks,
} from "@langwatch/evaluator-contract/exact-checks";
import { describe, expect, it } from "vitest";

import { directAnswerOf } from "../evaluator-direct-check.rules.ts";

const DEFAULTS = { case_sensitive: false, trim_whitespace: true, remove_punctuation: true };
const EITHER = [true, false];
const EVERY_SETTING = EITHER.flatMap((case_sensitive) =>
  EITHER.flatMap((trim_whitespace) =>
    EITHER.map((remove_punctuation) => ({ case_sensitive, trim_whitespace, remove_punctuation })),
  ),
);

/** Texts where Python and JavaScript read numbers, JSON, white space or letters differently. */
const TEXTS = [
  ..."1|1.0|01|1_000|1000|1e3|-0|0|+5|.5|5.|inf|-inf|nan|NaN|true|false|null|1e999|0x10|1__0".split(
    "|",
  ),
  ...'"42"|42|\u0664\u0662|\uff14\uff12|"1_0"|10|9007199254740993|9007199254740992|9007199254740992.0'.split(
    "|",
  ),
  ...'[1, 2]|[1,2]|[2,1]|{"a":1}|{ "a" : 1.0 }|{"a":true}|{"a":1,"b":2}|{"b":2,"a":1}|["A!"]|["a "]'.split(
    "|",
  ),
  ..."[12345678901234567890]|[12345678901234567891]|[12345678901234567890.0]|[NaN]|[1e400]|[1,]".split(
    "|",
  ),
  ...'{"__proto__":1}|{"__proto__":2}|{}|[]|[null]|[0]|[false]'.split("|"),
  ..."hello|Hello!|he-llo|Stra\u00dfe|STRASSE|\u0391\u03a3|\u03b1\u03c2|\u0130|i\u0307|\u00b2|\u00bd|".split(
    "|",
  ),
  "\u001chello",
  "\u0085hello",
  "\ufeffhello",
  "hello\u00a0",
  "\u001c1",
  "\u00851",
  " ",
  "\n1\t",
];

const RUNNER = `
import json, sys

asked = json.load(sys.stdin)
answers = []
for program in asked["programs"]:
    scope = {}
    exec(program, scope)
    check = scope["Code"]()
    answers.append([check(**texts) for texts in asked["texts"]])
print(json.dumps(answers))
`;

function configOf({
  evaluatorType = "langevals/exact_match",
  settings = DEFAULTS,
}: {
  evaluatorType?: ExactCheckType;
  settings?: Record<string, unknown>;
} = {}): CodeEvaluatorConfig {
  const program = exactCheckProgramOf({ evaluatorType, settings });
  if (program.kind !== "code") throw new Error("the settings were refused");
  return program.config;
}

const DATA = { input: "", output: "Paris", expected_output: "paris" };
const LEFT = { kind: "left_to_program" };

/** Every answer of ours that is not the program's own, over every program and every texts. */
function differencesFromPython({
  configs,
  texts,
}: {
  configs: CodeEvaluatorConfig[];
  texts: Record<string, string>[];
}): unknown[] {
  const { stdout, stderr } = spawnSync("python3", ["-c", RUNNER], {
    input: JSON.stringify({ programs: configs.map(({ code }) => code), texts }),
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
  });
  if (stderr) throw new Error(stderr);
  const fromPython: unknown[][] = JSON.parse(stdout);
  return configs.flatMap((config, program) =>
    texts.flatMap((data, at) => {
      const here = directAnswerOf({ config, data });
      const there = { kind: "answered", answer: fromPython[program]?.[at] };
      return isDeepStrictEqual(here, there) ? [] : [{ data, here, there }];
    }),
  );
}

describe("given the exact match program", () => {
  describe("when this process judges the same pairs as Python", () => {
    /** @scenario "An exact match answered in our process has the program's own verdict" */
    it("gives the same verdict, score and details for every setting", { timeout: 60_000 }, () => {
      const texts = TEXTS.flatMap((output) =>
        TEXTS.map((expected) => ({ output, expected_output: expected })),
      );
      const configs = EVERY_SETTING.map((settings) => configOf({ settings }));

      expect(differencesFromPython({ configs, texts })).toEqual([]);
    });
  });

  describe("when a pair is one Python refuses to read, or is very long", () => {
    /** @scenario "A pair our process cannot judge as Python does runs in the sandbox" */
    it.each([
      ["a whole number too large for a float", "1".repeat(400)],
      ["JSON nested very deep", "[".repeat(1_000) + "]".repeat(1_000)],
      ["a very long text", "a".repeat(30_001)],
    ])("leaves %s to the program", (_name, output) => {
      expect(directAnswerOf({ config: configOf(), data: { ...DATA, output } })).toEqual(LEFT);
    });
  });
});

const rulesOf = (...rules: { field?: string; rule: string; value: string }[]) =>
  configOf({
    evaluatorType: "langevals/basic",
    settings: { rules: rules.map((rule) => ({ field: "output", ...rule })) },
  });

const shortRules = (count: number) =>
  Array.from({ length: count }, (_, at) => ({ rule: "not_contains", value: `b${at}` }));

const shortRulesOnOutput = (count: number) =>
  shortRules(count).map((rule) => ({ field: "output", ...rule }));

describe("given the program of basic rules", () => {
  /** @scenario "Basic rules answered in our process have the program's own verdict" */
  it("gives the same verdict, score and details for every plain rule", () => {
    const values = ["refund", "Refund", "", "#", "~", "a|b", "|", "caf\u00e9", '"', "\n", "\u2028"];
    const texts = [
      "",
      "a refund",
      "no\n",
      'say "#1"',
      "cafe\u0301 caf\u00e9",
      "\ud83d\ude00~",
      "\u2028|",
    ];
    const kinds = ["contains", "not_contains", "matches_regex", "not_matches_regex"];
    const singles = kinds.flatMap((rule) => values.map((value) => rulesOf({ rule, value })));
    const both = rulesOf(
      { field: "input", rule: "not_contains", value: "refund" },
      { rule: "contains", value: "caf\u00e9" },
    );

    expect(
      differencesFromPython({
        configs: [...singles, both, rulesOf()],
        texts: texts.flatMap((input) => texts.map((output) => ({ input, output }))),
      }),
    ).toEqual([]);
  });

  /** @scenario "A pattern a member wrote runs in the sandbox" */
  it.each(["(?i)refund", "ref.nd", "^Paris$", "(a+)+$", "\\d"])(
    "leaves %s to the program",
    (value) => {
      const config = rulesOf({ rule: "matches_regex", value });

      expect(directAnswerOf({ config, data: DATA })).toEqual(LEFT);
    },
  );

  /** @scenario "A pattern a member wrote runs in the sandbox" */
  it("answers when a plain rule fails before the pattern is reached", () => {
    const config = rulesOf(
      { rule: "contains", value: "refund" },
      { rule: "matches_regex", value: "^Paris$" },
    );

    expect(directAnswerOf({ config, data: DATA })).toMatchObject({ answer: { passed: false } });
  });

  /** @scenario "A pair our process cannot judge as Python does runs in the sandbox" */
  it.each([
    ["a search that could take long", "a".repeat(1_000), "a".repeat(100_000)],
    ["half of a character", "\ud83d", "\ud83d\ude00"],
    ["a very long text", "a", "a".repeat(250_001)],
    ["a very long rule", "b".repeat(100_000), "a"],
  ])("leaves %s to the program", (_name, value, output) => {
    const config = rulesOf({ rule: "contains", value });

    expect(directAnswerOf({ config, data: { ...DATA, output } })).toEqual(LEFT);
  });

  /** @scenario "A check with very many rules, or a slow search, runs in the sandbox" */
  it.each([
    ["1,000 short rules", shortRules(1_000), "a"],
    ["short rules on a long text", shortRules(100), "a".repeat(250_000)],
    [
      "a pattern of many words on a long text",
      [{ rule: "not_matches_regex", value: "b|".repeat(100) + "b" }],
      "a".repeat(250_000),
    ],
  ])("leaves %s to the program", (_name, rules, output) => {
    expect(directAnswerOf({ config: rulesOf(...rules), data: { ...DATA, output } })).toEqual(LEFT);
  });

  /** @scenario "A check with very many rules, or a slow search, runs in the sandbox" */
  it("answers many short rules on a text of usual length", () => {
    const config = rulesOf(...shortRules(200));

    expect(directAnswerOf({ config, data: { ...DATA, output: "a".repeat(5_000) } })).toEqual({
      kind: "answered",
      answer: { passed: true, score: 1 },
    });
  });
});

const blocklistOf = (...competitors: string[]) =>
  configOf({ evaluatorType: "langevals/competitor_blocklist", settings: { competitors } });

describe("given the program of a competitor blocklist", () => {
  /** @scenario "A competitor blocklist answered in our process has the program's own verdict" */
  it("gives the same verdict, score and details for every list of names", () => {
    const names = ["Acme", "Acme Cloud", "C++", "A.B (EU)", "café", "Åbo", "a|b", " ", '"', "\\d"];
    const texts = [
      "",
      "acme ACME cloud",
      "c++ or a.b (eu)?",
      "AxB",
      "CAFÉ café åbo",
      "a a|B",
      'say "5"\n\\D',
      "😀 acmе",
    ];
    const lists = [...names.map((name) => [name]), names, names.toReversed()];

    expect(
      differencesFromPython({
        configs: lists.map((list) => blocklistOf(...list)),
        texts: texts.flatMap((input) => texts.map((output) => ({ input, output }))),
      }),
    ).toEqual([]);
  });

  /** @scenario "A competitor blocklist answered in our process has the program's own verdict" */
  it("finds each letter in every character Python reads as its other case", () => {
    const letters = Array.from({ length: 256 }, (_, code) => String.fromCodePoint(code)).filter(
      (letter) => /[\x20-\x7e\xa0-\xb4\xb6-\xff]/.test(letter),
    );
    const everyCharacter = Array.from({ length: 0xd800 }, (_, code) => String.fromCodePoint(code));

    expect(
      differencesFromPython({
        configs: [...letters.map((letter) => blocklistOf(letter)), blocklistOf("Kiwi", "Straße")],
        texts: [{ input: "Kıwİ ſtraẞe", output: everyCharacter.join("") }],
      }),
    ).toEqual([]);
  });

  /** @scenario "A competitor blocklist our process cannot judge as Python does runs in the sandbox" */
  it.each([
    ["a name in another alphabet", ["Ακμή"], "Paris"],
    ["an empty name", ["Acme", ""], "Paris"],
    ["no names", [], "Paris"],
    ["a name of tens of thousands of letters", ["a".repeat(40_000)], "Paris"],
    [
      "a very long search",
      Array.from({ length: 100 }, (_, at) => `name ${at}`),
      "a".repeat(20_001),
    ],
    ["one long name on a long text", ["a".repeat(9_999)], "a".repeat(249_000)],
  ])("leaves %s to the program", (_name, names, output) => {
    const config = blocklistOf(...names);

    expect(directAnswerOf({ config, data: { ...DATA, output } })).toEqual(LEFT);
  });
});

const CONTEXT_CHECKS = [
  "ragas/context_precision",
  "ragas/context_recall",
  "ragas/context_f1",
] as const;
type RecordedVerdict = {
  name: string;
  evaluatorType: ExactCheckType;
  settings: Record<string, unknown>;
  data: { contexts: string[]; expected_contexts: string[] };
  langevals: Record<string, unknown>;
};
const recordedVerdicts: RecordedVerdict[] = JSON.parse(
  readFileSync(
    new URL(
      "../../../../contract/src/__tests__/fixtures/context-check-verdicts.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

describe("given the program of a context check", () => {
  /** @scenario "A context check answered in our process has the recorded verdict" */
  it("gives the score and details langevals gave on every recorded case", () => {
    const differences = recordedVerdicts.flatMap(
      ({ name, evaluatorType, settings, data, langevals }) => {
        const here = directAnswerOf({ config: configOf({ evaluatorType, settings }), data });
        const { status: _status, ...answer } = langevals;
        const there = { kind: "answered", answer };
        return isDeepStrictEqual(here, there) ? [] : [{ name, here, there }];
      },
    );

    expect(recordedVerdicts.length).toBeGreaterThan(100);
    expect(differences).toEqual([]);
  });

  /** @scenario "Contexts that take long to compare run in the sandbox" */
  it.each([
    ["long contexts", Array.from({ length: 5 }, () => "a".repeat(4_000))],
    ["very many contexts", Array.from({ length: 400 }, () => "a")],
    ["contexts with half of a character", ["\ud83d"]],
  ])("leaves %s to the program", (_name, texts) => {
    for (const evaluatorType of CONTEXT_CHECKS) {
      const config = configOf({ evaluatorType, settings: {} });
      const data = { contexts: texts, expected_contexts: texts };

      expect(directAnswerOf({ config, data })).toEqual(LEFT);
    }
  });

  const manyCharacters = (from: number) =>
    Array.from({ length: 40_000 }, (_, at) => String.fromCodePoint(from + at)).join("");

  /** @scenario "A context check too large for our process is left at once" */
  it.each([
    ["30,000 contexts of one character", Array.from({ length: 30_000 }, () => "a")],
    ["30,000 empty contexts", Array.from({ length: 30_000 }, () => "")],
    ["5,000,000 empty contexts", Array.from({ length: 5_000_000 }, () => "")],
    ["a text of 40,000 different characters", [manyCharacters(0x20000)]],
  ])("leaves %s to the program in under a second", (_name, texts) => {
    const config = configOf({ evaluatorType: "ragas/context_f1", settings: {} });
    const start = performance.now();
    const answer = directAnswerOf({ config, data: { contexts: texts, expected_contexts: texts } });

    expect(answer).toEqual(LEFT);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  /** @scenario "A context check too large for our process is left at once" */
  it("answers a text of many different characters against a short one", () => {
    const config = configOf({ evaluatorType: "ragas/context_recall", settings: {} });
    const data = { contexts: [manyCharacters(0x20000)], expected_contexts: ["x"] };

    expect(directAnswerOf({ config, data })).toEqual({ kind: "answered", answer: { score: 0 } });
  });

  /** @scenario "A context check answered in our process has the recorded verdict" */
  it("writes a very small precision as Python does", () => {
    const config = configOf({ evaluatorType: "ragas/context_f1", settings: {} });
    const contexts = [...Array.from({ length: 9_999 }, () => "b"), "a"];

    expect(directAnswerOf({ config, data: { contexts, expected_contexts: ["a"] } })).toMatchObject({
      answer: { details: "Precision: 9.999999999e-05, Recall: 1.0" },
    });
  });

  /** @scenario "A context check answered in our process has the recorded verdict" */
  it("answers five retrieved contexts of usual length", () => {
    const texts = Array.from({ length: 5 }, (_, at) => String(at).repeat(1_500));
    const config = configOf({ evaluatorType: "ragas/context_f1", settings: {} });

    expect(
      directAnswerOf({ config, data: { contexts: texts, expected_contexts: texts } }),
    ).toMatchObject({ kind: "answered" });
  });
});

describe("given a blocklist of usual length", () => {
  /** @scenario "A competitor blocklist answered in our process has the program's own verdict" */
  it("answers 100 names on a text of 10,000 characters", () => {
    const config = blocklistOf(...Array.from({ length: 100 }, (_, at) => `name ${at}`));

    expect(directAnswerOf({ config, data: { ...DATA, output: "a".repeat(10_000) } })).toEqual({
      kind: "answered",
      answer: { passed: true, score: 0 },
    });
  });
});

describe("given code that is not a fixed program this process knows", () => {
  /** @scenario "A check with changed code runs in the sandbox" */
  it.each([
    ["exact match", configOf()],
    ["basic rules", rulesOf({ rule: "contains", value: "Paris" })],
    ["competitor blocklist", blocklistOf("Acme")],
  ])("leaves an edited %s to the sandbox, and answers it again once undone", (_name, config) => {
    const edited = { ...config, code: `${config.code}\n# mine\n` };

    expect(directAnswerOf({ config: edited, data: DATA })).toEqual(LEFT);
    expect(directAnswerOf({ config, data: DATA })).toMatchObject({ kind: "answered" });
  });

  /** @scenario "A check with changed code runs in the sandbox" */
  it("leaves the program to the sandbox when it is given other inputs", () => {
    const config = configOf();
    const inputs = [...config.inputs, { identifier: "input", type: "str" }];

    expect(directAnswerOf({ config: { ...config, inputs }, data: DATA })).toEqual(LEFT);
  });

  /** @scenario "A check with changed code runs in the sandbox" */
  it.each(CONTEXT_CHECKS)("leaves %s to the sandbox when its lists became texts", (type) => {
    const config = configOf({ evaluatorType: type, settings: {} });
    const inputs = config.inputs.map(({ identifier }) => ({ identifier, type: "str" }));
    const data = { contexts: "a", expected_contexts: "b" };

    expect(directAnswerOf({ config: { ...config, inputs }, data })).toEqual(LEFT);
  });

  /** @scenario "The other exact checks run in the sandbox" */
  it("leaves a format check to the sandbox", () => {
    const config = configOf({ evaluatorType: "langevals/valid_format", settings: {} });

    expect(directAnswerOf({ config, data: DATA })).toEqual(LEFT);
  });
});

const basicOn = (rule: string, value: string) => ({
  evaluatorType: "langevals/basic" as const,
  settings: { rules: [{ field: "output", rule, value }] },
});
const blocklistOn = (competitors: string[]) => ({
  evaluatorType: "langevals/competitor_blocklist" as const,
  settings: { competitors },
});

const namesOfEight = (count: number) =>
  Array.from({ length: count }, (_, index) => `brand${String(index).padStart(3, "0")}`);

describe("given an exact check on a streamed answer", () => {
  /** @scenario "The type and the settings of an exact check decide whether it judges chunks" */
  it.each([
    ["a text rule", basicOn("not_contains", "refund")],
    ["a pattern of words", basicOn("not_matches_regex", "refund|voucher")],
    [
      "200 text rules",
      { evaluatorType: "langevals/basic" as const, settings: { rules: shortRulesOnOutput(200) } },
    ],
    ["a competitor blocklist", blocklistOn(["Acme", "Caf\u00e9 (EU)"])],
    ["120 competitor names", blocklistOn(namesOfEight(120))],
    ["no rules", { evaluatorType: "langevals/basic" as const, settings: { rules: [] } }],
  ])("judges each chunk with %s, whatever the chunk says", (_name, check) => {
    const config = configOf(check);

    expect(judgesStreamedChunks(check)).toBe(true);
    for (const output of ["", "a", "\u212a\u0130 \ud83d", "9".repeat(5_000)]) {
      expect(directAnswerOf({ config, data: { input: "", output } }).kind).toBe("answered");
      expect(directAnswerOf({ config, data: { input: output, output } }).kind).toBe("answered");
    }
  });

  /** @scenario "The type and the settings of an exact check decide whether it judges chunks" */
  it.each([
    ["a pattern", basicOn("not_matches_regex", "ref.nd")],
    ["half of a character", basicOn("contains", "\ud83d")],
    [
      "201 text rules",
      { evaluatorType: "langevals/basic" as const, settings: { rules: shortRulesOnOutput(201) } },
    ],
    ["one very long text rule", basicOn("contains", "a".repeat(4_000))],
    ["a name in another alphabet", blocklistOn(["\u0391\u03ba\u03bc\u03ae"])],
    ["no names", blocklistOn([])],
    ["names that take long to look for", blocklistOn(["a".repeat(4_000)])],
    ["names that take long to look for in both texts", blocklistOn(namesOfEight(130))],
    ["settings it does not accept", { evaluatorType: "langevals/basic", settings: { rules: 1 } }],
    ["a format", { evaluatorType: "langevals/valid_format", settings: { format: "json" } }],
    ["contexts", { evaluatorType: "ragas/context_f1", settings: {} }],
    ["a check that is not exact", { evaluatorType: "presidio/pii_detection", settings: {} }],
  ])("judges the whole answer with %s", (_name, check) => {
    expect(judgesStreamedChunks(check)).toBe(false);
  });
});
