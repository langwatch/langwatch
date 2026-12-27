/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-judge-examples.feature
 */
import { type Annotation, AnnotationNotFoundError } from "@langwatch/annotation-contract";
import {
  JUDGE_EXAMPLE_TEXT_MAX,
  JUDGE_EXAMPLES_MAX,
  judgeExamplesOf,
  type JudgeExample,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const copyProjectId = "project-2";
const evaluatorId = "evaluator_polite";
const ada = { type: "user", id: "user_ada" } as const;
const PROMPT = "Return false when the reply is rude";

type App = ReturnType<typeof createEvaluatorTestApp>["app"];

function example(overrides: Partial<JudgeExample> = {}): JudgeExample {
  return {
    annotationId: "annotation-1",
    variables: { input: "Where is my order?", output: "Try looking harder." },
    expected: { passed: false },
    note: "It mocks the customer",
    ...overrides,
  };
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => example({ annotationId: `annotation-${index}` }));

const boolean = (prompt = PROMPT, model = "openai/gpt-6-luna") => ({
  evaluatorType: "langevals/llm_boolean",
  settings: { model, prompt },
});

const category = (names: string[]) => ({
  evaluatorType: "langevals/llm_category",
  settings: {
    model: "openai/gpt-6-luna",
    prompt: "Pick one",
    categories: names.map((name) => ({ name, description: "" })),
  },
});

/** A correction as its annotation holds it. */
const annotationOf = ({ annotationId, expected, note }: JudgeExample) =>
  ({ id: annotationId, correction: expected, comment: note }) as Annotation;

async function judgeHolding({
  examples = [],
  config = boolean(),
  editorFlag = true,
  corrections = [],
  isOn = () => editorFlag,
}: {
  examples?: JudgeExample[];
  config?: Record<string, unknown>;
  editorFlag?: boolean;
  /** The corrections as they are now, which a save reads again. */
  corrections?: Annotation[];
  /** What each read of the editor's flag answers. */
  isOn?: () => boolean;
} = {}) {
  const { app } = createEvaluatorTestApp({
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isOn() }),
    corrections: {
      getById: async ({ id }) => {
        const found = corrections.find((correction) => correction.id === id);
        if (!found) throw new AnnotationNotFoundError(id);
        return found;
      },
    },
  });
  await app.create({
    id: evaluatorId,
    projectId,
    name: "Polite",
    type: "evaluator",
    config,
    caller: ada,
  });
  for (const held of examples) await add(app, held);
  return app;
}

const add = (app: App, added: JudgeExample) =>
  app.addJudgeExample({ projectId, evaluatorId, example: added, caller: ada });

const saveConfig = (app: App, config: Record<string, unknown>) =>
  app.update({ id: evaluatorId, projectId, data: { config }, caller: ada });

async function heldBy(app: App, target = { projectId, evaluatorId }) {
  const { versions } = await app.listVersions(target);
  return judgeExamplesOf(versions[0]?.engine);
}

const idsHeldBy = async (app: App) => (await heldBy(app)).map(({ annotationId }) => annotationId);

describe("Feature: A judge learns from the results people corrected", () => {
  describe("given a pass/fail LLM judge", () => {
    describe("when a correction is added as an example", () => {
      /** @scenario A corrected result becomes an example on a new version of the judge */
      it("holds it on a new version by that person, and on none before", async () => {
        const app = await judgeHolding();

        const held = await add(app, example());

        expect(held).toEqual({ examples: [example()], version: 2 });
        const { versions } = await app.listVersions({ projectId, evaluatorId });
        expect(versions.map(({ engine }) => judgeExamplesOf(engine))).toEqual([[example()], []]);
        expect(versions[0]).toMatchObject({ commitMessage: "Added 1 example from a review" });
      });

      /** @scenario The same correction added again replaces its example */
      it("holds one example per correction, with its latest answer", async () => {
        const app = await judgeHolding({ examples: [example()] });

        await add(app, example({ expected: { passed: true } }));

        expect(await heldBy(app)).toEqual([example({ expected: { passed: true } })]);
      });
    });

    describe("when the correction of an example it holds changes", () => {
      const other = example({ annotationId: "annotation-2", note: "Curt" });
      const after = { expected: { passed: true }, note: "It is kind after all" };
      const latestOf = async (app: App, id = evaluatorId) => {
        const { versions } = await app.listVersions({ projectId, evaluatorId: id });
        return { examples: judgeExamplesOf(versions[0]?.engine), version: versions.length };
      };
      const follow = (
        app: App,
        correction: Pick<JudgeExample, "expected" | "note"> | null = after,
      ) =>
        app.followJudgeExample({
          projectId,
          annotationId: "annotation-1",
          correction,
          caller: { type: "system" },
        });

      /** @scenario An example follows its changed correction */
      it("holds the new answer and note in its place, as one new version", async () => {
        const app = await judgeHolding({ examples: [example(), other] });

        await follow(app);

        const held = { examples: [example(after), other], version: 4 };
        expect(await latestOf(app)).toEqual(held);
        expect(await add(app, example(after))).toEqual(held);
        await follow(app);
        expect(await latestOf(app)).toEqual(held);
      });

      /** @scenario An example follows its changed correction */
      it.each([
        ["it cannot give the new answer", { expected: { label: "rude" }, note: "" }],
        ["the correction is gone", null],
      ])("gives the example up when %s", async (_, correction) => {
        const app = await judgeHolding({ examples: [example(), other] });

        await follow(app, correction);

        expect(await latestOf(app)).toEqual({ examples: [other], version: 4 });
      });

      /** @scenario An example follows its changed correction */
      it("changes every judge holding it, and none that does not", async () => {
        const app = await judgeHolding({ examples: [example()] });
        for (const id of ["evaluator_second", "evaluator_without"]) {
          await app.create({
            id,
            projectId,
            name: id,
            type: "evaluator",
            config: boolean(),
            caller: ada,
          });
        }
        const second = { projectId, evaluatorId: "evaluator_second", caller: ada };
        await app.addJudgeExample({ ...second, example: example() });

        await follow(app);

        const held = [example(after)];
        expect(await latestOf(app)).toEqual({ examples: held, version: 3 });
        expect(await latestOf(app, "evaluator_second")).toEqual({ examples: held, version: 3 });
        expect(await latestOf(app, "evaluator_without")).toEqual({ examples: [], version: 1 });
      });

      /** @scenario An example follows its changed correction */
      it("changes nothing while online evaluations are off", async () => {
        const app = await judgeHolding({ editorFlag: false });

        await follow(app);

        expect(await latestOf(app)).toEqual({ examples: [], version: 1 });
      });
    });

    describe("when it already holds as many as it can", () => {
      /** @scenario A judge at its limit takes no more examples */
      it("refuses another, and still changes one it holds", async () => {
        const app = await judgeHolding({ examples: numbered(JUDGE_EXAMPLES_MAX) });

        await expect(add(app, example({ annotationId: "one-more" }))).rejects.toMatchObject({
          code: "evaluator_examples_full",
        });

        const { examples } = await add(app, example({ annotationId: "annotation-0", note: "New" }));
        expect(examples).toHaveLength(JUDGE_EXAMPLES_MAX);
        expect(examples.at(-1)).toMatchObject({ annotationId: "annotation-0", note: "New" });
      });
    });

    describe("when an example is removed", () => {
      /** @scenario Removing an example appends a version without it */
      it("holds none, and removing it again changes nothing", async () => {
        const app = await judgeHolding({ examples: [example()] });
        const removal = { projectId, evaluatorId, annotationId: "annotation-1", caller: ada };

        const removed = await app.removeJudgeExample(removal);
        const again = await app.removeJudgeExample(removal);

        expect(removed).toEqual({ examples: [], version: 3 });
        expect(again).toEqual(removed);
      });
    });

    describe("when its prompt changes, then it moves to a decision model", () => {
      /** @scenario Editing the judge keeps its examples */
      it("still holds its examples", async () => {
        const app = await judgeHolding({ examples: [example()] });

        await saveConfig(app, boolean("Return false when the reply is unkind"));
        expect(await heldBy(app)).toEqual([example()]);

        await saveConfig(app, boolean(PROMPT, "langwatch/instant-evals"));
        expect(await heldBy(app)).toEqual([example()]);
      });
    });

    describe("when a save changes its examples too", () => {
      const NEW_PROMPT = "Return false when the reply is unkind";
      const save = ({
        app,
        config = boolean(NEW_PROMPT),
        add: added = [],
        remove = [],
      }: {
        app: App;
        config?: Record<string, unknown>;
        add?: JudgeExample[];
        remove?: string[];
      }) =>
        app.update({
          id: evaluatorId,
          projectId,
          data: { config },
          examples: { add: added, remove },
          caller: ada,
        });

      /** @scenario A save changes the judge and its examples in one version */
      it("writes one version with the prompt and the examples left", async () => {
        const added = example({ annotationId: "annotation-2" });
        const app = await judgeHolding({
          examples: [example()],
          corrections: [annotationOf(added)],
        });

        await save({ app, add: [added], remove: ["annotation-1"] });

        const { versions } = await app.listVersions({ projectId, evaluatorId });
        expect(versions).toHaveLength(3);
        expect(versions[0]?.config).toMatchObject({ settings: { prompt: NEW_PROMPT } });
        expect(judgeExamplesOf(versions[0]?.engine)).toEqual([added]);
      });

      /** @scenario A save keeps an example added since the judge was opened */
      it("keeps the one another person added meanwhile", async () => {
        const own = example({ annotationId: "annotation-2" });
        const app = await judgeHolding({ corrections: [annotationOf(own)] });
        await add(app, example());

        await save({ app, add: [own] });

        expect(await idsHeldBy(app)).toEqual(["annotation-1", "annotation-2"]);
      });

      /** @scenario A save whose examples cannot be kept is refused whole */
      it("refuses a removal the engine it writes would not record", async () => {
        const reads: boolean[] = [];
        const app = await judgeHolding({
          examples: [example()],
          isOn: () => reads.shift() ?? true,
        });

        reads.push(true, false);
        await expect(save({ app, remove: ["annotation-1"] })).rejects.toMatchObject({
          code: "evaluator_examples_unavailable",
        });

        const { versions } = await app.listVersions({ projectId, evaluatorId });
        expect(versions[0]?.config).toMatchObject({ settings: { prompt: PROMPT } });
        expect(await idsHeldBy(app)).toEqual(["annotation-1"]);
      });

      /** @scenario A save adds an example as its correction is by then */
      it("writes the answer and note the correction has now", async () => {
        const now = { expected: { passed: true }, note: "It is kind after all" };
        const app = await judgeHolding({ corrections: [annotationOf(example(now))] });

        await save({ app, add: [example()] });

        expect(await heldBy(app)).toEqual([example(now)]);
      });

      /** @scenario A save with an example whose correction is gone is refused whole */
      it("refuses one deleted since, or that corrects nothing any more", async () => {
        const kept = example({ annotationId: "kept" });
        const cleared = { ...annotationOf(example({ annotationId: "cleared" })), correction: null };
        const app = await judgeHolding({ corrections: [annotationOf(kept), cleared] });

        await expect(
          save({ app, add: [kept, example(), example({ annotationId: "cleared" })] }),
        ).rejects.toMatchObject({
          code: "evaluator_example_correction_gone",
          meta: { annotationIds: ["annotation-1", "cleared"] },
        });
        expect(await app.getById({ id: evaluatorId, projectId })).toMatchObject({
          config: { settings: { prompt: PROMPT } },
        });
      });

      /** @scenario A save past the limit, or with an answer the judge cannot give, is refused whole */
      it("refuses one more than it holds, and one it cannot answer", async () => {
        const labelled = example({ annotationId: "labelled", expected: { label: "rude" } });
        const app = await judgeHolding({
          examples: numbered(JUDGE_EXAMPLES_MAX),
          corrections: [
            annotationOf(labelled),
            annotationOf(example({ annotationId: "one-more" })),
          ],
        });

        await expect(
          save({ app, add: [example({ annotationId: "one-more" })] }),
        ).rejects.toMatchObject({ code: "evaluator_examples_full" });
        await expect(
          save({ app, add: [labelled], remove: ["annotation-0"] }),
        ).rejects.toMatchObject({ code: "evaluator_examples_unavailable" });
        expect(await app.getById({ id: evaluatorId, projectId })).toMatchObject({
          config: { settings: { prompt: PROMPT } },
        });

        await save({ app, config: category(["polite", "rude"]), add: [labelled] });
        expect(await idsHeldBy(app)).toEqual(["labelled"]);
      });

      /** @scenario A save past the limit, or with an answer the judge cannot give, is refused whole */
      it("refuses an example with a type no judge is known for", async () => {
        const added = example({ annotationId: "annotation-2" });
        const app = await judgeHolding({
          examples: [example()],
          corrections: [annotationOf(added)],
        });
        const config = { ...boolean(NEW_PROMPT), evaluatorType: "langevals/unheard_of" };

        await expect(save({ app, config, add: [added] })).rejects.toMatchObject({
          code: "evaluator_examples_unavailable",
        });
        expect(await heldBy(app)).toEqual([example()]);
      });

      /** @scenario One correction named twice in a save is one example */
      it("holds it once, in one of its places", async () => {
        const twice = example({ annotationId: "annotation-twice" });
        const app = await judgeHolding({
          examples: numbered(JUDGE_EXAMPLES_MAX - 1),
          corrections: [annotationOf(twice)],
        });

        await save({ app, add: [twice, twice] });

        const ids = await idsHeldBy(app);
        expect(ids).toHaveLength(JUDGE_EXAMPLES_MAX);
        expect(ids.at(-1)).toBe("annotation-twice");
      });
    });

    describe("when it is copied into another project and pushed again", () => {
      /** @scenario A copy into another project carries no examples */
      it("leaves its examples behind, and the copy keeps its own", async () => {
        const app = await judgeHolding({ examples: [example()] });
        const copy = { projectId: copyProjectId, evaluatorId: "evaluator_copy" };
        await app.copy({
          evaluatorId,
          sourceProjectId: projectId,
          projectId: copyProjectId,
          newEvaluatorId: copy.evaluatorId,
          actorId: ada.id,
        });
        expect(await heldBy(app, copy)).toEqual([]);

        const own = example({ annotationId: "annotation-of-the-copy" });
        await app.addJudgeExample({ ...copy, example: own, caller: ada });
        await saveConfig(app, boolean("Return false when the reply is unkind"));
        await app.pushToCopies({ projectId, evaluatorId, actorId: ada.id });

        expect(await heldBy(app, copy)).toEqual([own]);
      });
    });

    describe("when two people each add one at the same moment", () => {
      /** @scenario Two examples added at the same moment are both kept */
      it("holds both", async () => {
        const app = await judgeHolding();

        await Promise.all(numbered(2).map((added) => add(app, added)));

        expect((await idsHeldBy(app)).toSorted()).toEqual(["annotation-0", "annotation-1"]);
      });
    });

    describe("when one is added while the judge is saved", () => {
      const NEW_PROMPT = "Return false when the reply is unkind";

      /** @scenario An example added while the judge is saved is kept */
      it("holds it and the new prompt", async () => {
        const app = await judgeHolding();

        await Promise.all([saveConfig(app, boolean(NEW_PROMPT)), add(app, example())]);

        expect(await heldBy(app)).toEqual([example()]);
        expect(await app.getById({ id: evaluatorId, projectId })).toMatchObject({
          config: { settings: { prompt: NEW_PROMPT } },
        });
      });

      /** @scenario An example added while the judge is saved is kept */
      it("holds it and the new name", async () => {
        const app = await judgeHolding();
        const rename = { id: evaluatorId, projectId, data: { name: "Kind" }, caller: ada };

        await Promise.all([app.update(rename), add(app, example())]);

        expect(await heldBy(app)).toEqual([example()]);
        expect(await app.getById({ id: evaluatorId, projectId })).toMatchObject({ name: "Kind" });
      });

      /** @scenario An example added while the judge is saved is kept */
      it("holds it on a copy the judge is pushed onto", async () => {
        const app = await judgeHolding();
        const copy = { projectId: copyProjectId, evaluatorId: "evaluator_copy" };
        await app.copy({
          evaluatorId,
          sourceProjectId: projectId,
          projectId: copyProjectId,
          newEvaluatorId: copy.evaluatorId,
          actorId: ada.id,
        });
        await saveConfig(app, boolean(NEW_PROMPT));

        await Promise.all([
          app.pushToCopies({ projectId, evaluatorId, actorId: ada.id }),
          app.addJudgeExample({ ...copy, example: example(), caller: ada }),
        ]);

        expect(await heldBy(app, copy)).toEqual([example()]);
      });
    });

    describe("when the judged text is longer than an example keeps", () => {
      /** @scenario The text of an example is cut to what an example keeps */
      it("keeps both ends of every variable inside the limit", async () => {
        const app = await judgeHolding();
        const long = (name: string) => `${name} opens${"x".repeat(9_000)}${name} closes`;

        const { examples } = await add(
          app,
          example({ variables: { input: long("input"), output: long("output") } }),
        );

        const kept = examples[0]?.variables ?? {};
        for (const name of ["input", "output"]) {
          expect(kept[name]).toMatch(new RegExp(`^${name} opens.*${name} closes$`));
        }
        const total = Object.values(kept).join("").length;
        expect(total).toBeLessThanOrEqual(JUDGE_EXAMPLE_TEXT_MAX);
      });

      /** @scenario The text of an example is cut to what an example keeps */
      it("stays inside the limit with more variables than the cut mark leaves room for", async () => {
        const app = await judgeHolding();
        const count = Math.ceil(JUDGE_EXAMPLE_TEXT_MAX / 5);
        const variables = Object.fromEntries(
          Array.from({ length: count }, (_, index) => [`part_${index}`, "x".repeat(50)]),
        );

        const { examples } = await add(app, example({ variables }));

        const total = Object.values(examples[0]?.variables ?? {}).join("").length;
        expect(total).toBeLessThanOrEqual(JUDGE_EXAMPLE_TEXT_MAX);
      });
    });
  });

  describe("given an evaluator that cannot give the answer", () => {
    /** @scenario Only a judge that can give the answer takes the example */
    it("refuses the example", async () => {
      const code = await judgeHolding({ config: { evaluatorType: "langevals/exact_match" } });
      const labels = await judgeHolding({ config: category(["polite", "rude"]) });
      const unknown = example({ expected: { label: "sarcastic" } });

      for (const refused of [add(code, example()), add(labels, unknown)]) {
        await expect(refused).rejects.toMatchObject({ code: "evaluator_examples_unavailable" });
      }
    });
  });

  describe("given a category judge with an example for each of two labels", () => {
    /** @scenario Examples the judge can no longer answer are dropped */
    it("drops those a renamed label or another result type leaves unanswerable", async () => {
      const app = await judgeHolding({
        config: category(["polite", "rude"]),
        examples: ["polite", "rude"].map((label) =>
          example({ annotationId: label, expected: { label } }),
        ),
      });

      await saveConfig(app, category(["polite", "unkind"]));
      expect(await idsHeldBy(app)).toEqual(["polite"]);

      await saveConfig(app, boolean());
      expect(await idsHeldBy(app)).toEqual([]);
    });
  });

  describe("given a judge that scores and names no range", () => {
    const scoring = (range: { min?: number; max?: number } = {}) => ({
      evaluatorType: "langevals/llm_score",
      settings: { model: "openai/gpt-6-luna", prompt: "Rate it", ...range },
    });
    const scored = (annotationId: string, score: number) =>
      example({ annotationId, expected: { score } });

    /** @scenario A score example outside the judge's range is dropped */
    it("refuses a score outside 0 to 1, and drops one its new range leaves out", async () => {
      const app = await judgeHolding({
        config: scoring(),
        examples: [scored("low", 0.2), scored("top", 1)],
      });

      await expect(add(app, scored("far", 50))).rejects.toMatchObject({
        code: "evaluator_examples_unavailable",
      });
      await saveConfig(app, scoring({ min: 1, max: 10 }));

      expect(await idsHeldBy(app)).toEqual(["top"]);
    });
  });

  describe("given a project with online evaluations off", () => {
    /** @scenario A project with online evaluations off takes no examples */
    it("refuses the example", async () => {
      const app = await judgeHolding({ editorFlag: false });
      const save = {
        id: evaluatorId,
        projectId,
        data: { config: boolean() },
        examples: { add: [example()], remove: [] },
        caller: ada,
      };

      for (const refused of [add(app, example()), app.update(save)]) {
        await expect(refused).rejects.toMatchObject({ code: "evaluator_examples_unavailable" });
      }
    });
  });
});
