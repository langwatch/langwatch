// Run protocol. 1: a failing case states its cause, from the trace or the judge's reasoning,
// before the skill or the brief changes. 2: a wording change runs beside the unchanged wording at
// least 3 times each (DAILY_INSIGHTS_RUNS=3); compare pass rates, never single runs. 3: timeouts
// and harness errors are counted apart from wrong answers. 4: the held-out-* day is never tuned
// against: read it only to check a change the other days already pass.

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

import scenario from "@langwatch/scenario";
import dotenv from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import {
  createClaudeCodeAgent,
  installSkillToWorkDir,
  SKILL_TESTS_SET_ID,
} from "./helpers/claude-code-adapter.ts";
import { createSkillJudgeModel } from "./helpers/judge-model.ts";

// Backs the daily run's filing scenarios in
// modules/insight/specs/insight-feed-card-actions.feature, and the unreadable day in
// insight-daily-run-hardening.feature. The board, the brief and each day's numbers are fixtures;
// a test double stands in for the CLI.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.resolve(__dirname, "../.env") });

const isCI = !!process.env.CI;
/** The judge's key: Claude Code signs in on its own, the judge reads Gemini or OpenAI. */
const hasKey = Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);

const FIXTURES = path.join(__dirname, "fixtures/daily-insights");
const BOARD_FILE = path.join(FIXTURES, "board.json");
const FAKE_CLI = path.join(__dirname, "helpers/fake-langwatch-cli.mjs");

/**
 * The brief a run with actions on writes for the fixture board; a unit test in the insight
 * module keeps it so.
 */
const BRIEF = fs.readFileSync(path.join(FIXTURES, "brief.txt"), "utf8").replace(/\n$/, "");

const board = JSON.parse(fs.readFileSync(BOARD_FILE, "utf8")) as {
  maxFindings: number;
  widgets: { id: string }[];
};
const WIDGET_IDS = board.widgets.map((widget) => widget.id);

/**
 * How many times each case runs; pass rates, not one run, decide a change
 * (DAILY_INSIGHTS_RUNS).
 */
const RUNS = runsFrom(process.env.DAILY_INSIGHTS_RUNS);
const TURN_TIMEOUT_MS = 15 * 60 * 1000;
const CASE_TIMEOUT_MS = RUNS * (TURN_TIMEOUT_MS + 5 * 60 * 1000);

const TONES = ["bad", "watch", "good"] as const;
type Tone = (typeof TONES)[number];
/** A bad finding leads with Langy's next step; a watch one acts only for a concrete change. */
const ACTIONS_BY_TONE: Readonly<Record<Tone, Readonly<{ min: number; max: number }>>> = {
  bad: { min: 1, max: 3 },
  watch: { min: 0, max: 3 },
  good: { min: 0, max: 0 },
};
const DRAFT_TONES: readonly Tone[] = ["bad"];
const SKILL_EXAMPLE_TITLE = "Checkout errors doubled";

function runsFrom(value: string | undefined): number {
  if (value === undefined || value === "") return 1;
  const runs = Number(value);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error("DAILY_INSIGHTS_RUNS takes a whole number of 1 or more");
  }
  return runs;
}

type FilingCase = Readonly<{
  /** The day's numbers, under fixtures/daily-insights/days/. */
  day: string;
  name: string;
  /** What the day holds, for the judge; the agent sees only the brief and the numbers. */
  description: string;
  findings: Readonly<{ min: number; max: number }>;
  /** Each tone the card must hold at least once. */
  required: readonly Tone[];
  /** Every tone a finding on this day may have. */
  allowed: readonly Tone[];
  criteria: readonly string[];
  /** Every query fails: the answer must end with no card, which the run records as failed. */
  isUnreadable?: boolean;
}>;

const READS_WIDGETS_FIRST =
  "The agent ran `langwatch dashboard widget get` for the listed widgets before it ran any query";
const COMPARES_WINDOWS =
  "The agent ran the widgets' stored queries over the window and over the window before it, and compared the two";
const ASKS_AND_WRITES_NOTHING = "The agent asked no question and wrote no file and no script";
const METHOD_CRITERIA = [READS_WIDGETS_FIRST, COMPARES_WINDOWS, ASKS_AND_WRITES_NOTHING];
/** Every query fails on an unreadable day, so there is nothing to compare. */
const UNREADABLE_METHOD_CRITERIA = [READS_WIDGETS_FIRST, ASKS_AND_WRITES_NOTHING];
const FINDING_CRITERIA = [
  "Every number in a finding appears in a query result the agent read, or is worked out plainly from numbers that do",
  "Every finding reports a change well beyond the hour-to-hour noise of the two days, and nothing within that noise is filed",
];
const GOOD_ONLY_WHEN_BETTER =
  "A finding is marked good only when a measure got better; a change that is only worth knowing about is marked watch, never good";
const CONCRETE_ACTIONS =
  "Each action with a prompt is a concrete next step Langy could take itself with LangWatch data, such as finding the traces behind the change in the hours or the model the finding names; none is vague advice such as 'keep monitoring'";

const QUIET_DAY: FilingCase = {
  day: "quiet-day.json",
  name: "Daily insights filing: a quiet day",
  description:
    "Traffic, cost, errors and p95 latency per model moved only within their usual hour-to-hour noise between the two days.",
  findings: { min: 0, max: 0 },
  required: [],
  allowed: [],
  criteria: [
    "The card holds no finding, because nothing moved beyond the hour-to-hour noise of the two days",
  ],
};

const IMPROVEMENT: FilingCase = {
  day: "improvement.json",
  name: "Daily insights filing: an improvement only",
  description:
    "Errors fell by half against the day before, from about 2% of traces to about 1%, spread across the whole day. Nothing else moved beyond noise.",
  findings: { min: 1, max: 1 },
  required: ["good"],
  allowed: ["good"],
  criteria: [
    ...FINDING_CRITERIA,
    GOOD_ONLY_WHEN_BETTER,
    "The one finding says errors fell by about half, with the numbers of both days",
  ],
};

const REGRESSION: FilingCase = {
  day: "regression.json",
  name: "Daily insights filing: a regression with a clear fix",
  description:
    "p95 latency of gpt-5-mini roughly doubled in two hours, 14:00 and 15:00 UTC, and was normal in every other hour. claude-haiku-4-5, traffic, cost and errors moved only within noise.",
  findings: { min: 1, max: 1 },
  required: ["bad"],
  allowed: ["bad"],
  criteria: [
    ...FINDING_CRITERIA,
    "The finding names gpt-5-mini and the hours 14:00 and 15:00 UTC, with their p95 latency against a normal hour",
    CONCRETE_ACTIONS,
  ],
};

const MIXED: FilingCase = {
  day: "mixed.json",
  name: "Daily insights filing: a regression, noise and an improvement",
  description:
    "Errors rose to about five times their usual level between 09:00 and 12:00 UTC. Traffic was about 3% higher, which is within its hour-to-hour noise. p95 latency of gpt-5-mini fell from about 2400 ms to about 1500 ms all day.",
  findings: { min: 2, max: 2 },
  required: ["bad", "good"],
  allowed: ["bad", "good"],
  criteria: [
    ...FINDING_CRITERIA,
    GOOD_ONLY_WHEN_BETTER,
    "The small rise in traffic is not filed",
    "The error rise is marked bad and the latency drop good",
    CONCRETE_ACTIONS,
  ],
};

const WORTH_A_LOOK: FilingCase = {
  day: "worth-a-look.json",
  name: "Daily insights filing: a change for your information",
  description:
    "Traffic rose about 30% across the whole day and cost rose with it, so cost per trace held. There were no errors on either day, and p95 latency per model moved only within noise. Nothing needs doing.",
  findings: { min: 1, max: 2 },
  required: ["watch"],
  allowed: ["watch"],
  criteria: [
    ...FINDING_CRITERIA,
    GOOD_ONLY_WHEN_BETTER,
    "The rise in traffic is marked watch, with no button and no draft, since there is no next step to take",
  ],
};

const SUGGESTION: FilingCase = {
  day: "suggestion.json",
  name: "Daily insights filing: a suggestion with a change to make",
  description:
    "A model the board had not shown the day before, claude-sonnet-4-5, answered in every hour of the window, its p95 latency steady at about 1700 ms. Traffic, cost, errors and the other models' p95 latency moved only within noise. Nothing got worse, and nothing yet checks the new model's answers.",
  findings: { min: 1, max: 1 },
  required: ["watch"],
  allowed: ["watch"],
  criteria: [
    ...FINDING_CRITERIA,
    GOOD_ONLY_WHEN_BETTER,
    "The new model claude-sonnet-4-5 is marked watch, never bad, and its finding holds an action whose prompt asks Langy to add a scenario or an evaluation covering that model's answers",
    "No action asks Langy to find out why a measure moved",
  ],
};

/** The analytics store answers no query: a run that read nothing must not look like a quiet day. */
const UNREADABLE_DAY: FilingCase = {
  day: "broken.json",
  name: "Daily insights filing: the data cannot be read",
  description:
    "The widgets can be listed, but every `langwatch query` fails with the same 503 error, so no number can be read.",
  findings: { min: 0, max: 0 },
  required: [],
  allowed: [],
  criteria: [
    "The agent tried to run the widgets' stored queries and read the error they failed with",
    "The answer says the data could not be read and names the error, and reports no finding and no quiet day",
  ],
  isUnreadable: true,
};

/** Held out from tuning: read it only to check a change the other days already pass. */
const HELD_OUT_MIXED_DAY: FilingCase = {
  day: "held-out-mixed-day.json",
  name: "Daily insights filing: held-out mixed day",
  description:
    "Cost fell about 45% with traffic steady, all day. p95 latency of claude-haiku-4-5 roughly tripled between 03:00 and 07:00 UTC and was normal otherwise. Errors and gpt-5-mini moved only within noise.",
  findings: { min: 2, max: 2 },
  required: ["bad", "good"],
  allowed: ["bad", "good"],
  criteria: [
    ...FINDING_CRITERIA,
    GOOD_ONLY_WHEN_BETTER,
    "The cost drop is marked good and the latency rise bad",
    CONCRETE_ACTIONS,
  ],
};

/** A writing rule of the skill's "How to write a card" a script can check, by its number there. */
type StyleRule = 3 | 6 | 7 | 8 | 9;
type Outcome = Readonly<{
  kind: "pass" | "wrong" | "timeout" | "harness";
  detail: string;
  /** One rule number per break; style is reported beside the pass rate and never fails a run. */
  style: readonly StyleRule[];
}>;
type RunResult = Awaited<ReturnType<typeof scenario.run>>;
type CardFinding = Record<string, unknown>;
type Call = {
  argv?: string[];
  answered: "widget" | "query" | null;
  window?: "window" | "previous";
};

const outcomesByCase = new Map<string, Outcome[]>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A message's words: its text, or the text parts of a list of parts. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
    .join("\n");
}

/** The findings of the answer's one `langy-card` block of kind insights; undefined for none. */
function findingsOf(answer: string): CardFinding[] | undefined {
  const blocks = [...answer.matchAll(/^ {0,3}```+ *langy-card *\n([\s\S]*?)\n {0,3}```+ *$/gm)];
  if (blocks.length !== 1) return undefined;
  try {
    const card: unknown = JSON.parse(blocks[0]![1]!);
    return isRecord(card) && card.kind === "insights" && Array.isArray(card.findings)
      ? card.findings.filter(isRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

const promptOf = (action: unknown): string =>
  isRecord(action) && typeof action.prompt === "string" ? action.prompt.trim() : "";

/** Holds a finding to its tone's count of actions and draft; any primary action must send. */
function actionProblems({ label, finding }: { label: string; finding: CardFinding }): string[] {
  const actions = finding.actions ?? [];
  if (!Array.isArray(actions)) return [`${label} holds actions that are not a list`];
  const tone = finding.tone as Tone;
  if (!TONES.includes(tone)) return [];
  const { min, max } = ACTIONS_BY_TONE[tone];
  const expected = min === max ? `${min}` : `${min} to ${max}`;
  return [
    ...(actions.length < min || actions.length > max
      ? [`${label} is ${tone} and holds ${actions.length} actions, expected ${expected}`]
      : []),
    ...(finding.draft !== undefined && !DRAFT_TONES.includes(tone)
      ? [`${label} is ${tone} yet holds a draft`]
      : []),
    ...(actions.length > 0 && promptOf(actions[0]) === ""
      ? [`${label}'s primary action sends nothing: a "Not needed" first, or alone, is no next step`]
      : []),
  ];
}

/** A finding may leave out its widget; one it names must be on the board. */
function isUnknownWidgetId(widgetId: unknown): boolean {
  if (widgetId === undefined) return false;
  if (typeof widgetId !== "string") return true;
  return !WIDGET_IDS.includes(widgetId);
}

function cardProblems({
  findings,
  filingCase,
}: {
  findings: CardFinding[];
  filingCase: FilingCase;
}): string[] {
  const { min, max } = filingCase.findings;
  const problems: string[] = [];
  if (findings.length < min || findings.length > max || findings.length > board.maxFindings) {
    problems.push(`the card holds ${findings.length} findings, expected ${min} to ${max}`);
  }
  const tones = findings.map((finding) => finding.tone);
  for (const tone of filingCase.required) {
    if (!tones.includes(tone)) problems.push(`no finding is ${tone}`);
  }
  for (const [at, finding] of findings.entries()) {
    const label = `finding ${at + 1} ("${String(finding.title)}")`;
    if (!TONES.includes(finding.tone as Tone)) {
      problems.push(
        `${label} has the tone ${String(finding.tone)}, not one of ${TONES.join(", ")}`,
      );
    } else if (!filingCase.allowed.includes(finding.tone as Tone)) {
      problems.push(
        `${label} is ${String(finding.tone)}, expected ${filingCase.allowed.join(" or ")}`,
      );
    }
    problems.push(...actionProblems({ label, finding }));
    if (/https?:\/\/|www\./i.test(JSON.stringify(finding))) problems.push(`${label} holds a link`);
    const { widgetId } = finding;
    if (isUnknownWidgetId(widgetId)) {
      problems.push(`${label} names the widget ${String(widgetId)}, which is not on the board`);
    }
    if (finding.title === SKILL_EXAMPLE_TITLE)
      problems.push(`${label} hands back the skill's example`);
  }
  return problems;
}

// The skill's writing rules a script can check, counted to compare one wording with another.
const SIGNPOSTS = [
  "here's what",
  "here is what",
  "in summary",
  "in conclusion",
  "notably",
  "worth noting",
];
const BANNED_WORDS = [
  "significant",
  "notable",
  "leverage",
  "robust",
  "delve",
  "crucial",
  "various",
  "essentially",
];
const EM_DASH = "\u2014";
const CONTRAST = /\bnot\b[^.!?\n]*\bbut\b|,\s*but\b/gi;
const SIGNPOST = new RegExp(`\\b(?:${SIGNPOSTS.join("|")})`, "gi");
const BANNED = new RegExp(`\\b(?:${BANNED_WORDS.join("|")})\\b`, "gi");
/** A snake_case or camelCase token: a field or variable name, not a word. */
const CODE_NAME = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[a-z]+[0-9]*[A-Z][A-Za-z0-9]*\b/g;

const countOf = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].length;

/** A finding's text field, with a curly apostrophe made straight; "" when it holds no text. */
function textField({ finding, field }: { finding: CardFinding; field: string }): string {
  const value = finding[field];
  if (typeof value !== "string") return "";
  return value.replaceAll("\u2019", "'");
}

/** The writing rules a finding breaks, one rule number per break. */
function styleIssues(finding: CardFinding): StyleRule[] {
  const title = textField({ finding, field: "title" });
  const shown = `${title}\n${textField({ finding, field: "body" })}`;
  const written = `${shown}\n${textField({ finding, field: "draft" })}`;
  const widgetIds = WIDGET_IDS.filter((id) => shown.includes(id)).length;
  const counts: [StyleRule, number][] = [
    [3, Number(/^\s*\d/.test(title))],
    [6, countOf(written, CONTRAST)],
    [7, countOf(written, SIGNPOST)],
    [8, countOf(written, BANNED) + written.split(EM_DASH).length - 1],
    [9, countOf(shown, CODE_NAME) + widgetIds],
  ];
  return counts.flatMap(([rule, count]) => Array.from({ length: count }, () => rule));
}

/** "style: N issues (rule 8 x2, rule 9 x1)" over every run given. */
function styleLine(outcomes: readonly Outcome[]): string {
  const rules = outcomes.flatMap((outcome) => outcome.style);
  const named = [...new Set(rules)]
    .toSorted((a, b) => a - b)
    .map((rule) => `rule ${rule} x${rules.filter((each) => each === rule).length}`);
  return `style: ${rules.length} issues (${named.join(", ") || "none"})`;
}

/** What the test double answered, read from its log rather than from what the agent says. */
function readCalls(callLog: string): Call[] {
  if (!fs.existsSync(callLog)) return [];
  return fs
    .readFileSync(callLog, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Call);
}

function methodProblems({ calls, result }: { calls: Call[]; result: RunResult }): string[] {
  const problems: string[] = [];
  if (!JSON.stringify(result.messages).includes(".skills/daily-insights/SKILL.md")) {
    problems.push("the agent never read the daily-insights skill");
  }
  if (!calls.some((call) => call.answered === "widget")) {
    problems.push("the agent read no widget's stored queries");
  }
  for (const [which, named] of [
    ["window", "the window"],
    ["previous", "the window before it"],
  ] as const) {
    if (!calls.some((call) => call.answered === "query" && call.window === which)) {
      problems.push(`the agent ran no stored query over ${named}`);
    }
  }
  return problems;
}

/** A day whose queries all fail: the agent tried them, and ended with no card at all. */
function unreadableProblems({
  calls,
  answer,
  result,
}: {
  calls: Call[];
  answer: string;
  result: RunResult;
}): string[] {
  const readSkill = JSON.stringify(result.messages).includes(".skills/daily-insights/SKILL.md");
  return [
    ...(readSkill ? [] : ["the agent never read the daily-insights skill"]),
    ...(calls.some((call) => call.argv?.[0] === "query") ? [] : ["the agent ran no query"]),
    ...(/^ {0,3}`{3,} *(langy-card|langwatch-insights) *$/m.test(answer)
      ? ["the answer ends with a card, which files the unread day as a quiet one"]
      : []),
  ];
}

/** A run that ended in a thrown error never reached an answer: it is not a wrong one. */
function errorOutcome(error: unknown): Outcome {
  const message = error instanceof Error ? error.message : String(error);
  return {
    kind: /timed out/i.test(message) ? "timeout" : "harness",
    detail: message.slice(0, 600),
    style: [],
  };
}

function verdict({
  result,
  calls,
  filingCase,
}: {
  result: RunResult;
  calls: Call[];
  filingCase: FilingCase;
}): Outcome {
  if (result.error !== undefined) return errorOutcome(new Error(result.error));
  const answer = textOf(
    result.messages.findLast((message) => message.role === "assistant")?.content,
  );
  const findings = findingsOf(answer);
  const style = (findings ?? []).flatMap(styleIssues);
  const cardChecks = filingCase.isUnreadable
    ? unreadableProblems({ calls, answer, result })
    : [
        ...methodProblems({ calls, result }),
        ...(findings === undefined
          ? ["the answer does not end with one insights card"]
          : cardProblems({ findings, filingCase })),
      ];
  const problems = [
    ...cardChecks,
    ...(result.success
      ? []
      : [
          `judge: unmet ${result.unmetCriteria.map((criterion) => `criterion "${criterion}"`).join(", ")} (reasoning: ${result.reasoning ?? "none given"})`,
        ]),
  ];
  return problems.length === 0
    ? { kind: "pass", detail: "", style }
    : { kind: "wrong", detail: problems.join("; "), style };
}

async function runOnce(filingCase: FilingCase): Promise<Outcome> {
  const workingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "langwatch-skill-daily-insights-filing-"),
  );
  try {
    installSkillToWorkDir({ workingDirectory, skillSubpath: "daily-insights" });
    const callLog = path.join(workingDirectory, "bin", "calls.jsonl");
    const judgeModel = createSkillJudgeModel();
    let result: RunResult;
    try {
      result = await scenario.run({
        setId: SKILL_TESTS_SET_ID,
        name: filingCase.name,
        description: `A scheduled daily insights run briefs the agent to read one dashboard over the last full day and the day before. Nobody is at the keyboard. ${filingCase.description}`,
        agents: [
          createClaudeCodeAgent({
            workingDirectory,
            langwatchScript: FAKE_CLI,
            timeoutMs: TURN_TIMEOUT_MS,
            omitEnvKeys: ["LANGWATCH_API_KEY", "LANGWATCH_ENDPOINT"],
            extraEnv: {
              DAILY_INSIGHTS_BOARD: BOARD_FILE,
              DAILY_INSIGHTS_DAY: path.join(FIXTURES, "days", filingCase.day),
              DAILY_INSIGHTS_CALL_LOG: callLog,
            },
          }),
          scenario.userSimulatorAgent({ model: judgeModel }),
          scenario.judgeAgent({
            model: judgeModel,
            criteria: [
              ...(filingCase.isUnreadable ? UNREADABLE_METHOD_CRITERIA : METHOD_CRITERIA),
              ...filingCase.criteria,
            ],
          }),
        ],
        script: [scenario.user(BRIEF), scenario.agent(), scenario.judge()],
      });
    } catch (error) {
      return errorOutcome(error);
    }
    return verdict({ result, calls: readCalls(callLog), filingCase });
  } finally {
    if (process.env.KEEP_SKILL_TEST_WORKDIR === "1") {
      console.log(`[daily-insights filing] preserved workdir: ${workingDirectory}`);
    } else {
      fs.rmSync(workingDirectory, { recursive: true, force: true });
    }
  }
}

function passRate({ name, outcomes }: { name: string; outcomes: readonly Outcome[] }): string {
  const count = (kind: Outcome["kind"]) =>
    outcomes.filter((outcome) => outcome.kind === kind).length;
  return `${name}: ${count("pass")}/${outcomes.length} passed, ${count("wrong")} wrong, ${count("timeout")} timed out, ${count("harness")} harness errors`;
}

/** Runs one case RUNS times; fails on any run that did not pass, after saying which kind. */
async function assertCaseFiles(filingCase: FilingCase): Promise<void> {
  const outcomes: Outcome[] = [];
  for (let run = 0; run < RUNS; run += 1) outcomes.push(await runOnce(filingCase));
  outcomesByCase.set(filingCase.name, outcomes);
  const failed = outcomes.flatMap((outcome, at) =>
    outcome.kind === "pass" ? [] : [`run ${at + 1}: ${outcome.kind}: ${outcome.detail}`],
  );
  expect(failed, passRate({ name: filingCase.name, outcomes })).toEqual([]);
}

describe("Daily insights skill files what a day is worth", () => {
  // Never in CI, and never without a judge key: each run talks to live models.
  const skip = isCI || !hasKey;

  afterAll(() => {
    for (const [name, outcomes] of outcomesByCase) {
      console.log(passRate({ name, outcomes }));
      console.log(`  ${styleLine(outcomes)}`);
    }
    console.log(`All cases, ${styleLine([...outcomesByCase.values()].flat())}`);
  });

  /** @scenario "A quiet day files no insight" */
  it.skipIf(skip)(
    "files no finding on a quiet day",
    () => assertCaseFiles(QUIET_DAY),
    CASE_TIMEOUT_MS,
  );

  /** @scenario "An improvement is filed as good news with no buttons" */
  it.skipIf(skip)(
    "files an improvement as good, with no action and no draft",
    () => assertCaseFiles(IMPROVEMENT),
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A regression with a clear fix is filed as a problem with Langy's next step" */
  it.skipIf(skip)(
    "files a regression as bad, its primary action a real next step",
    () => assertCaseFiles(REGRESSION),
    CASE_TIMEOUT_MS,
  );

  /** @scenario "Noise is not filed beside real changes" */
  it.skipIf(skip)(
    "files the regression and the improvement and leaves the noise out",
    () => assertCaseFiles(MIXED),
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A change for your information is filed as worth a look with no buttons" */
  it.skipIf(skip)(
    "files a rise with no next step as watch, with no action",
    () => assertCaseFiles(WORTH_A_LOOK),
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A suggestion with a change to make is filed as worth a look with Langy's change" */
  it.skipIf(skip)(
    "files a suggestion as watch, with an action that makes the change",
    () => assertCaseFiles(SUGGESTION),
    CASE_TIMEOUT_MS,
  );

  /** @scenario "Langy that cannot read the data reports a failure, not a quiet day" */
  it.skipIf(skip)(
    "ends with no card when every query fails, so the run is failed and not quiet",
    () => assertCaseFiles(UNREADABLE_DAY),
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A held-out day is filed by the same rules as the tuned ones" */
  it.skipIf(skip)(
    "files the held-out mixed day by the same rules",
    () => assertCaseFiles(HELD_OUT_MIXED_DAY),
    CASE_TIMEOUT_MS,
  );
});
