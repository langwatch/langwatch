import { refusedEvaluatorTypeMessage } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { COMPARISON_EVALUATOR_TYPE } from "../../../experiment-workbench.ts";
import {
  addColumnPayloadSchema,
  addEvaluatorPayloadSchema,
  addRowsPayloadSchema,
  addTargetPayloadSchema,
  duplicateTargetPayloadSchema,
  getStatePayloadSchema,
  removeTargetPayloadSchema,
  runPayloadSchema,
  setCellValuePayloadSchema,
  setEvaluatorMappingPayloadSchema,
  setMappingPayloadSchema,
  setTargetPromptPayloadSchema,
  updateTargetModelPayloadSchema,
} from "../schemas.ts";

describe("payload schemas", () => {
  const fixtures = [
    {
      kind: "duplicateTarget",
      schema: duplicateTargetPayloadSchema,
      payload: { targetId: "target-a", name: "copy" },
    },
    {
      kind: "setTargetPrompt",
      schema: setTargetPromptPayloadSchema,
      payload: {
        targetId: "target-a",
        localPromptConfig: {
          llm: { model: "openai/gpt-5-mini" },
          messages: [{ role: "user", content: "hi" }],
          inputs: [{ identifier: "input", type: "str" }],
          outputs: [{ identifier: "output", type: "str" }],
        },
      },
    },
    {
      kind: "updateTargetModel",
      schema: updateTargetModelPayloadSchema,
      payload: { targetId: "target-a", model: "openai/gpt-5-mini" },
    },
    {
      kind: "setMapping",
      schema: setMappingPayloadSchema,
      payload: {
        targetId: "target-a",
        datasetId: "ds-1",
        inputField: "input",
        mapping: {
          type: "source",
          source: "dataset",
          sourceId: "ds-1",
          sourceField: "input",
        },
      },
    },
    {
      kind: "setEvaluatorMapping",
      schema: setEvaluatorMappingPayloadSchema,
      payload: {
        evaluatorId: "evaluator_1",
        datasetId: "ds-1",
        targetId: "target-a",
        inputField: "output",
        mapping: { type: "value", value: "x" },
      },
    },
    {
      kind: "addEvaluator",
      schema: addEvaluatorPayloadSchema,
      payload: {
        evaluatorType: "langevals/exact_match",
        name: "scored",
        inputs: [{ identifier: "output", type: "str" }],
      },
    },
    {
      kind: "addTarget",
      schema: addTargetPayloadSchema,
      payload: {
        type: "prompt",
        promptId: "prompt-1",
        inputs: [{ identifier: "input", type: "str" }],
        outputs: [{ identifier: "output", type: "str" }],
        mappings: {},
      },
    },
    {
      kind: "setCellValue",
      schema: setCellValuePayloadSchema,
      payload: {
        datasetId: "ds-1",
        rowIndex: 0,
        columnId: "input",
        value: "x",
      },
    },
    {
      kind: "addColumn",
      schema: addColumnPayloadSchema,
      payload: { datasetId: "ds-1", column: { name: "context" } },
    },
    {
      kind: "addRows",
      schema: addRowsPayloadSchema,
      payload: { datasetId: "ds-1", rows: [{ input: "x" }] },
    },
    {
      kind: "removeTarget",
      schema: removeTargetPayloadSchema,
      payload: { targetId: "target-a" },
    },
  ];

  describe("given a payload an action would really be called with", () => {
    describe("when its own schema parses it", () => {
      it.each(fixtures)("accepts the $kind fixture", ({ schema, payload }) => {
        expect(schema.validate(payload)).toBe(true);
      });
    });
  });

  /**
   * The dispatcher parses the payload with this schema before any page or
   * transform sees it, so what the schema refuses is what the agent is told.
   */
  describe("given an addEvaluator payload with a comparison config", () => {
    const withComparison = (evaluatorType: string) => ({
      name: "scored",
      evaluatorType,
      inputs: [],
      comparison: {
        variants: ["target-a", "target-b"],
        hasGoldenAnswer: true,
        goldenField: "expected_output",
        includeMetrics: [],
        randomizeOrder: true,
      },
    });

    describe("when the evaluator is the comparison judge", () => {
      it("accepts it", () => {
        expect(
          addEvaluatorPayloadSchema.validate(withComparison("langevals/select_best_compare")),
        ).toBe(true);
      });
    });

    describe("when the evaluator is any other type", () => {
      /** @scenario "Only the comparison judge can be a standalone comparison column" */
      it("refuses it on the comparison field", () => {
        const result = addEvaluatorPayloadSchema.safeParse(withComparison("langevals/exact_match"));

        expect(result.success).toBe(false);
        expect(
          result.success ? [] : result.error.issues.map((issue) => issue.path.join(".")),
        ).toContain("comparison");
      });
    });
  });

  describe("given an addEvaluator payload naming a type no evaluator has", () => {
    /** @scenario "An evaluator names a type that exists" */
    it("refuses it on the evaluatorType field", () => {
      const result = addEvaluatorPayloadSchema.safeParse({
        evaluatorType: "langevals/does_not_exist",
        name: "scored",
        inputs: [],
      });

      expect(result.success).toBe(false);
      expect(
        result.success ? [] : result.error.issues.map((issue) => issue.path.join(".")),
      ).toContain("evaluatorType");
    });
  });

  describe("given an addEvaluator payload naming a retired type", () => {
    const retired = {
      evaluatorType: "langevals/llm_answer_match",
      name: "scored",
      inputs: [],
    };

    /** @scenario "A retired evaluator type is not added to the workbench" */
    it("refuses it with the message of the evaluator create route", () => {
      const result = addEvaluatorPayloadSchema.safeParse(retired);

      expect(result.error?.issues).toEqual([
        expect.objectContaining({
          path: ["evaluatorType"],
          message: refusedEvaluatorTypeMessage(retired.evaluatorType),
        }),
      ]);
    });

    /** @scenario "A retired evaluator type is not added to the workbench" */
    it("accepts an evaluator saved under that type before", () => {
      expect(
        addEvaluatorPayloadSchema.validate({ ...retired, dbEvaluatorId: "evaluator_saved" }),
      ).toBe(true);
    });
  });

  describe("given an addEvaluator payload naming a type defined outside the built-in catalog", () => {
    it("accepts the whole-workflow evaluator, which has no id in its type", () => {
      expect(
        addEvaluatorPayloadSchema.validate({
          evaluatorType: "workflow",
          name: "scored",
          inputs: [],
        }),
      ).toBe(true);
    });

    it("accepts a code evaluator, whose type carries a row id", () => {
      expect(
        addEvaluatorPayloadSchema.validate({
          evaluatorType: "code/evaluator_abc",
          name: "scored",
          inputs: [],
        }),
      ).toBe(true);
    });

    it("refuses a namespace prefix with no row id behind it", () => {
      expect(
        addEvaluatorPayloadSchema.validate({
          evaluatorType: "custom/",
          name: "scored",
          inputs: [],
        }),
      ).toBe(false);
    });
  });

  /**
   * `GET /api/langy/ui/actions` renders these schemas as JSON Schema, and that
   * listing is the only documentation the surface has. A schema with no prose
   * documents nothing.
   */
  describe("given the action listing rendered as JSON Schema", () => {
    const described = [
      ["addTarget", addTargetPayloadSchema],
      ["duplicateTarget", duplicateTargetPayloadSchema],
      ["setTargetPrompt", setTargetPromptPayloadSchema],
      ["updateTargetModel", updateTargetModelPayloadSchema],
      ["setMapping", setMappingPayloadSchema],
      ["setEvaluatorMapping", setEvaluatorMappingPayloadSchema],
      ["addEvaluator", addEvaluatorPayloadSchema],
      ["setCellValue", setCellValuePayloadSchema],
      ["addColumn", addColumnPayloadSchema],
      ["addRows", addRowsPayloadSchema],
      ["removeTarget", removeTargetPayloadSchema],
      ["getState", getStatePayloadSchema],
      ["run", runPayloadSchema],
    ] as const;

    /** @scenario "Every action documents what it does" */
    it.each(described)("carries prose for %s", (_kind, schema) => {
      expect((schema as { description?: string }).description ?? "").not.toBe("");
    });

    /** @scenario "Every action documents what it does" */
    it("says what leaving the comparison config out does", () => {
      const description = addEvaluatorPayloadSchema.description ?? "";

      expect(description).toContain("attaches to EVERY target column as a score");
      expect(description).toContain(COMPARISON_EVALUATOR_TYPE);
    });

    /** @scenario "Every action documents what it does" */
    it("says where a run happens and what it answers with", () => {
      const description = runPayloadSchema.description ?? "";

      expect(description).toContain("open page");
      expect(description).toContain("id of the run");
      expect(description).toContain("langwatch experiment status");
    });
  });

  describe("when a generated id is given as a blank string", () => {
    it("rejects it on addTarget and on addEvaluator", () => {
      expect(
        addTargetPayloadSchema.validate({
          id: "",
          type: "prompt",
          promptId: "prompt-1",
          inputs: [],
          outputs: [],
          mappings: {},
        }),
      ).toBe(false);
      expect(
        addEvaluatorPayloadSchema.validate({
          id: "",
          evaluatorType: "langevals/exact_match",
          name: "scored",
          inputs: [],
        }),
      ).toBe(false);
    });
  });
});
