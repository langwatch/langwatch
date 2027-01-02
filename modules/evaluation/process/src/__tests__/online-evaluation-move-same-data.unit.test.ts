/**
 * @vitest-environment node
 * Judges and built-in checks run as they were stored, and after the upgrade moved them.
 * @see modules/evaluation/specs/online-evaluation-move-same-data.feature
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  type ArmRun,
  moveArms,
  PROJECT,
  type SavedEvaluator,
} from "./support/evaluation-move-arms.fixtures.ts";
import { MODEL, TRACE } from "./support/moved-judge-runs.fixtures.ts";

const DECISION_MODEL = "langwatch/instant-evals";
/** Names a person gives a field, those an evaluator or a query treats specially among them. */
const NAMES = [
  "conversation",
  "input",
  "output",
  "contexts",
  "expected_output",
  "expected_contexts",
  "messages",
  "trace_id",
  "thread_id",
  "TraceCount",
  "candidate_a_output",
  "Input",
  "user question",
  "réponse",
  "select",
  "1st_answer",
  "null",
];
const VALUES: Readonly<Record<string, unknown>> = {
  text: "Votre commande arrive.",
  empty: "",
  nothing: null,
  missing: undefined,
  word_null: "null",
  list: ["one", "two"],
  object: { a: 1 },
  number: 42,
  no: false,
};
const LEVELS = ["trace", "thread"] as const;
const JUDGES = ["boolean", "score", "category"].flatMap((answer) =>
  [MODEL, DECISION_MODEL].map((model) => ({ type: `langevals/llm_${answer}`, model })),
);
const CATEGORIES = [
  { name: "right", description: "It is right" },
  { name: "wrong", description: "It is wrong" },
];

type Case = Readonly<{
  id: string;
  name: string;
  level: (typeof LEVELS)[number];
  checkType: string;
  settings: Record<string, unknown>;
}>;

const casesOf = ({ type, model }: { type: string; model: string }): Case[] =>
  LEVELS.flatMap((level) =>
    NAMES.map((name, index) => ({
      id: `${level}-${index}`,
      name,
      level,
      checkType: type,
      settings: {
        model,
        prompt: `Is it right? {{output}} and {{${name}}}`,
        ...(type.endsWith("category") ? { categories: CATEGORIES } : {}),
      },
    })),
  );

const worldOf = (cases: readonly Case[]) =>
  moveArms({
    evaluators: cases.map(({ id, checkType, settings }): SavedEvaluator => ({
      id,
      config: { evaluatorType: checkType, settings },
    })),
    monitors: cases.map(({ id, name, level, checkType }) => ({
      id: `on-${id}`,
      evaluatorId: id,
      checkType,
      level,
      threadIdleTimeout: level === "thread" ? 300 : null,
      mappings: {
        mapping: { output: { source: "output" }, [name]: { source: "metadata", key: "value" } },
        expansions: [],
      },
    })),
  });

type World = Awaited<ReturnType<typeof moveArms>>;

/** Every value run on every evaluation, by the name of its field, its level and the value. */
async function runsOf({
  world,
  cases,
  isMoved,
}: {
  world: World;
  cases: readonly Case[];
  isMoved: boolean;
}): Promise<Record<string, ArmRun>> {
  const runs: Record<string, ArmRun> = {};
  for (const { id, name, level } of cases) {
    const ended = isMoved
      ? ({ conversation: { stage: "ended" }, microbatch: { variables: null } } as const)
      : {};
    const command =
      level === "thread" ? { threadId: "thread-1", threadIdleTimeout: 300, ...ended } : {};
    for (const [key, value] of Object.entries(VALUES)) {
      const metadata = {
        ...TRACE.metadata,
        ...(value === undefined ? {} : { value: value as string }),
      };
      const trace = { ...TRACE, project_id: PROJECT, metadata };
      runs[`${name}, ${level}, ${key}`] = await world.run({
        monitorId: `on-${id}`,
        trace,
        command,
      });
    }
  }
  return runs;
}

describe.each(JUDGES)("given online evaluations on $type with $model", (judge) => {
  const cases = casesOf(judge);
  let before: Record<string, ArmRun>;
  let world: World;

  beforeAll(async () => {
    world = await worldOf(cases);
    before = await runsOf({ world, cases, isMoved: false });
    await world.move();
  });

  /** @scenario "A moved judge is asked the same and ends the same" */
  it("asks the judge the same and ends the same after the move", async () => {
    const monitors = await Promise.all(cases.map(({ id }) => world.monitorOf(`on-${id}`)));
    expect(monitors.every(({ query }) => !!query)).toBe(true);

    const asked = Object.values(before).filter(({ calls }) => calls.length > 0);
    expect(asked.length).toBeGreaterThan(Object.keys(before).length / 2);
    await expect(runsOf({ world, cases, isMoved: true })).resolves.toEqual(before);
  });
});
