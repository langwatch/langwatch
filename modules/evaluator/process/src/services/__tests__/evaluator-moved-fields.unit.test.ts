/**
 * The fields a judge the upgrade wrote still requires, as scenarios and mapping screens read them.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { describe, expect, it } from "vitest";

import { evaluatorOverMemory } from "../../__tests__/support/evaluator-over-memory.test-fakes.ts";

const projectId = "project-1";
const caller = { type: "user", id: "user_ada" } as const;
const SETTINGS = { prompt: "Same answer?" };

/** An evaluator of a retired type, as an earlier release left it, after the upgrade moved it. */
async function movedFrom(evaluatorType: string) {
  const evaluators = evaluatorOverMemory({ isSaas: true });
  const input = { projectId, name: "Saved", type: "evaluator", caller } as const;
  const exact = { evaluatorType: "langevals/exact_match", settings: {} };
  await evaluators.create({ ...input, id: "saved", slug: "saved", config: exact });
  const written = { model: "openai/gpt-6-luna", prompt: "Is {{output}} like {{expected_output}}?" };
  const config = { evaluatorType: "langevals/llm_boolean", settings: written };
  await evaluators.create({ ...input, id: "written", slug: "written", config });
  const data = { config: { evaluatorType, settings: SETTINGS } };
  await evaluators.update({ id: "saved", projectId, data, caller });
  await evaluators.moveToEngines({ projectId, dryRun: false });
  const requiredOf = (id: string) => (row: { id: string; fields: Field[] } | undefined) =>
    row?.id === id ? row.fields.filter(({ optional }) => !optional).map(nameOf) : [];
  const listed = async (id: string) =>
    (await evaluators.getAllWithFields({ projectId })).flatMap(requiredOf(id));
  const read = async (id: string) =>
    requiredOf(id)(await evaluators.findByIdWithFields({ id, projectId }));
  return { evaluators, listed, read };
}

type Field = { identifier: string; optional?: boolean | undefined };
const nameOf = ({ identifier }: Field) => identifier;

describe("the fields of an evaluator the upgrade moved to a judge", () => {
  /** @scenario "A run plan is refused at the start when a moved check misses a required field" */
  it.each([
    ["langevals/llm_answer_match", ["output", "expected_output"]],
    ["langevals/query_resolution", ["conversation"]],
    ["langevals/off_topic", ["input"]],
  ])("of %s keep the required ones, read alone or in the list", async (type, required) => {
    const { listed, read } = await movedFrom(type);

    expect(await read("saved")).toEqual(required);
    expect(await listed("saved")).toEqual(required);
  });

  /** @scenario "A run plan is refused at the start when a moved check misses a required field" */
  it("require nothing new of a judge a person wrote, or of one that stopped reading it", async () => {
    const { evaluators, listed, read } = await movedFrom("langevals/llm_answer_match");
    const settings = { model: "openai/gpt-6-luna", prompt: "Is {{output}} kind?" };
    const config = { evaluatorType: "langevals/llm_boolean", settings };
    await evaluators.update({ id: "saved", projectId, data: { config }, caller });

    expect(await read("written")).toEqual([]);
    expect(await listed("written")).toEqual([]);
    expect(await read("saved")).toEqual(["output"]);
  });
});
