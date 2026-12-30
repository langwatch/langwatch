import { beforeEach, describe, expect, it } from "vitest";

import {
  createInitialState,
  type DatasetReference,
  DEFAULT_TEST_DATA_ID,
  type EvaluatorConfig,
  type LocalPromptConfig,
  type TargetConfig,
} from "../../../model/experiments-v3/types.ts";
import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";

describe("useEvaluationsV3Store", () => {
  beforeEach(() => {
    // Reset store before each test
    useEvaluationsV3Store.getState().reset();
  });

  describe("when performing dataset operations", () => {
    it("sets cell value in active dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.setCellValue({
        datasetId: DEFAULT_TEST_DATA_ID,
        row: 0,
        columnId: "input",
        value: "Hello world",
      });

      const state = useEvaluationsV3Store.getState();
      const activeDataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      expect(activeDataset?.inline?.records.input?.[0]).toBe("Hello world");
    });

    it("expands records array when setting value at higher row index", () => {
      const store = useEvaluationsV3Store.getState();
      store.setCellValue({
        datasetId: DEFAULT_TEST_DATA_ID,
        row: 5,
        columnId: "input",
        value: "Value at row 5",
      });

      const state = useEvaluationsV3Store.getState();
      const activeDataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      expect(activeDataset?.inline?.records.input?.length).toBe(6);
      expect(activeDataset?.inline?.records.input?.[5]).toBe("Value at row 5");
    });

    it("adds a new column to inline dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.addColumn(DEFAULT_TEST_DATA_ID, {
        id: "context",
        name: "context",
        type: "string",
      });

      const state = useEvaluationsV3Store.getState();
      const activeDataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      expect(activeDataset?.columns).toHaveLength(3);
      expect(activeDataset?.columns[2]?.name).toBe("context");
      expect(activeDataset?.inline?.records.context).toBeDefined();
    });

    it("removes a column from inline dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.removeColumn(DEFAULT_TEST_DATA_ID, "expected_output");

      const state = useEvaluationsV3Store.getState();
      const activeDataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      expect(activeDataset?.columns).toHaveLength(1);
      expect(activeDataset?.inline?.records.expected_output).toBeUndefined();
    });

    it("renames a column", () => {
      const store = useEvaluationsV3Store.getState();
      store.renameColumn(DEFAULT_TEST_DATA_ID, "input", "user_question");

      const state = useEvaluationsV3Store.getState();
      const activeDataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      const column = activeDataset?.columns.find((c) => c.id === "input");
      expect(column?.name).toBe("user_question");
    });

    it("updates column type", () => {
      const store = useEvaluationsV3Store.getState();
      store.updateColumnType(DEFAULT_TEST_DATA_ID, "input", "json");

      const state = useEvaluationsV3Store.getState();
      const activeDataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      const column = activeDataset?.columns.find((c) => c.id === "input");
      expect(column?.type).toBe("json");
    });

    it("returns correct row count", () => {
      const store = useEvaluationsV3Store.getState();

      // Initial state has 3 empty rows
      expect(store.getRowCount(DEFAULT_TEST_DATA_ID)).toBe(3);

      store.setCellValue({
        datasetId: DEFAULT_TEST_DATA_ID,
        row: 10,
        columnId: "input",
        value: "Value",
      });

      expect(useEvaluationsV3Store.getState().getRowCount(DEFAULT_TEST_DATA_ID)).toBe(11);
    });
  });

  describe("when performing multi-dataset operations", () => {
    const createTestDataset = (id: string, name: string): DatasetReference => ({
      id,
      name,
      type: "inline",
      inline: {
        columns: [{ id: "col1", name: "col1", type: "string" }],
        records: { col1: ["a", "b", "c"] },
      },
      columns: [{ id: "col1", name: "col1", type: "string" }],
    });

    it("adds a dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.addDataset(createTestDataset("ds-1", "Dataset 1"));

      const state = useEvaluationsV3Store.getState();
      expect(state.datasets).toHaveLength(2); // Initial + new one
      expect(state.datasets[1]?.name).toBe("Dataset 1");
    });

    it("removes a dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.addDataset(createTestDataset("ds-1", "Dataset 1"));
      store.removeDataset("ds-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.datasets).toHaveLength(1);
      expect(state.datasets.find((d) => d.id === "ds-1")).toBeUndefined();
    });

    it("cannot remove the last dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.removeDataset(DEFAULT_TEST_DATA_ID);

      const state = useEvaluationsV3Store.getState();
      expect(state.datasets).toHaveLength(1); // Still has the initial dataset
    });

    it("sets active dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.addDataset(createTestDataset("ds-1", "Dataset 1"));
      store.setActiveDataset("ds-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.activeDatasetId).toBe("ds-1");
    });

    it("switches active dataset when removing current active", () => {
      const store = useEvaluationsV3Store.getState();
      store.addDataset(createTestDataset("ds-1", "Dataset 1"));
      store.setActiveDataset("ds-1");
      store.removeDataset("ds-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.activeDatasetId).toBe(DEFAULT_TEST_DATA_ID);
    });

    it("cleans up target mappings when removing dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.addDataset(createTestDataset("ds-1", "Dataset 1"));
      store.addTarget({
        id: "target-1",
        type: "prompt",
        inputs: [{ identifier: "input", type: "str" }],
        outputs: [],
        // Per-dataset mappings: datasetId -> inputField -> FieldMapping
        mappings: {
          "ds-1": {
            input: {
              type: "source",
              source: "dataset",
              sourceId: "ds-1",
              sourceField: "col1",
            },
          },
        },
      });
      store.removeDataset("ds-1");

      const state = useEvaluationsV3Store.getState();
      const target = state.targets.find((r) => r.id === "target-1");
      // The entire dataset key should be removed
      expect(target?.mappings?.["ds-1"]).toBeUndefined();
    });

    it("cleans up evaluator mappings when removing dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.addDataset(createTestDataset("ds-1", "Dataset 1"));
      store.addEvaluator({
        id: "eval-1",
        evaluatorType: "langevals/exact_match",
        inputs: [],
        // Per-dataset, per-target mappings: datasetId -> targetId -> inputField -> FieldMapping
        mappings: {
          "ds-1": {
            "target-1": {
              output: {
                type: "source",
                source: "dataset",
                sourceId: "ds-1",
                sourceField: "col1",
              },
            },
          },
        },
      });
      store.removeDataset("ds-1");

      const state = useEvaluationsV3Store.getState();
      const evaluator = state.evaluators.find((e) => e.id === "eval-1");
      // The entire dataset key should be removed
      expect(evaluator?.mappings["ds-1"]).toBeUndefined();
    });

    it("updates dataset properties", () => {
      const store = useEvaluationsV3Store.getState();
      store.updateDataset(DEFAULT_TEST_DATA_ID, { name: "Renamed Dataset" });

      const state = useEvaluationsV3Store.getState();
      const dataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      expect(dataset?.name).toBe("Renamed Dataset");
    });

    it("exports inline to saved dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.exportInlineToSaved(DEFAULT_TEST_DATA_ID, "saved-ds-123");

      const state = useEvaluationsV3Store.getState();
      const dataset = state.datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
      expect(dataset?.type).toBe("saved");
      expect(dataset?.datasetId).toBe("saved-ds-123");
      expect(dataset?.inline).toBeUndefined();
    });
  });

  describe("when performing target operations", () => {
    const createTestTarget = (id: string): TargetConfig => ({
      id,
      type: "prompt",
      inputs: [{ identifier: "input", type: "str" }],
      outputs: [{ identifier: "output", type: "str" }],
      mappings: {},
    });

    const createTestPromptConfig = (): LocalPromptConfig => ({
      llm: { model: "openai/gpt-5-mini" },
      messages: [{ role: "user", content: "Answer {{input}}" }],
      inputs: [{ identifier: "input", type: "str" }],
      outputs: [{ identifier: "output", type: "str" }],
    });

    it("adds a target", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));

      const state = useEvaluationsV3Store.getState();
      expect(state.targets).toHaveLength(1);
      expect(state.targets[0]?.id).toBe("target-1");
    });

    it("updates a target", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.updateTarget("target-1", {
        inputs: [{ identifier: "updated_input", type: "str" }],
      });

      const state = useEvaluationsV3Store.getState();
      expect(state.targets[0]?.inputs[0]?.identifier).toBe("updated_input");
    });

    it("cleans up mappings when inputs are removed", () => {
      const store = useEvaluationsV3Store.getState();
      // Create target with two inputs
      store.addTarget({
        ...createTestTarget("target-1"),
        inputs: [
          { identifier: "question", type: "str" },
          { identifier: "context", type: "str" },
        ],
      });

      // Add mappings for both inputs
      store.setTargetMapping({
        targetId: "target-1",
        datasetId: DEFAULT_TEST_DATA_ID,
        inputField: "question",
        mapping: {
          type: "source",
          source: "dataset",
          sourceId: DEFAULT_TEST_DATA_ID,
          sourceField: "input",
        },
      });
      store.setTargetMapping({
        targetId: "target-1",
        datasetId: DEFAULT_TEST_DATA_ID,
        inputField: "context",
        mapping: {
          type: "value",
          value: "some context",
        },
      });

      // Verify both mappings exist
      let state = useEvaluationsV3Store.getState();
      let target = state.targets.find((r) => r.id === "target-1");
      expect(target?.mappings[DEFAULT_TEST_DATA_ID]?.question).toBeDefined();
      expect(target?.mappings[DEFAULT_TEST_DATA_ID]?.context).toBeDefined();

      // Remove "context" input - only keep "question"
      store.updateTarget("target-1", {
        inputs: [{ identifier: "question", type: "str" }],
      });

      // "context" mapping should be cleaned up
      state = useEvaluationsV3Store.getState();
      target = state.targets.find((r) => r.id === "target-1");
      expect(target?.mappings[DEFAULT_TEST_DATA_ID]?.question).toBeDefined();
      expect(target?.mappings[DEFAULT_TEST_DATA_ID]?.context).toBeUndefined();
    });

    it("removes a target", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.removeTarget("target-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.targets).toHaveLength(0);
    });

    it("writes a target's prompt draft", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.setTargetPrompt({
        targetId: "target-1",
        localPromptConfig: createTestPromptConfig(),
      });

      const state = useEvaluationsV3Store.getState();
      const target = state.targets.find((t) => t.id === "target-1");
      expect(target?.localPromptConfig?.messages[0]?.content).toBe("Answer {{input}}");
    });

    // The UI store answers an unknown id with a silent no-op. Only
    // applyWorkbenchAction reports the refusal, because its caller is a machine
    // that needs the reason.
    it("keeps the targets untouched when the prompt names an unknown target", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      const before = useEvaluationsV3Store.getState().targets;

      expect(() =>
        store.setTargetPrompt({
          targetId: "target-does-not-exist",
          localPromptConfig: createTestPromptConfig(),
        }),
      ).not.toThrow();

      expect(useEvaluationsV3Store.getState().targets).toEqual(before);
    });

    it("sets target mapping for specific dataset", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      // setTargetMapping now takes: targetId, datasetId, inputField, mapping
      store.setTargetMapping({
        targetId: "target-1",
        datasetId: DEFAULT_TEST_DATA_ID,
        inputField: "input",
        mapping: {
          type: "source",
          source: "dataset",
          sourceId: DEFAULT_TEST_DATA_ID,
          sourceField: "input",
        },
      });

      const state = useEvaluationsV3Store.getState();
      const target = state.targets.find((r) => r.id === "target-1");
      // Mappings are now per-dataset
      expect(target?.mappings?.[DEFAULT_TEST_DATA_ID]?.input).toEqual({
        type: "source",
        source: "dataset",
        sourceId: DEFAULT_TEST_DATA_ID,
        sourceField: "input",
      });
    });

    it("removes target and cleans up evaluator mappings", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.addEvaluator(createTestEvaluator("eval-1"));
      // setEvaluatorMapping now takes: evaluatorId, datasetId, targetId, inputField, mapping
      store.setEvaluatorMapping({
        evaluatorId: "eval-1",
        datasetId: DEFAULT_TEST_DATA_ID,
        targetId: "target-1",
        inputField: "output",
        mapping: {
          type: "source",
          source: "target",
          sourceId: "target-1",
          sourceField: "output",
        },
      });
      store.removeTarget("target-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.targets).toHaveLength(0);
      // Evaluator still exists but target's mappings should be removed for all datasets
      const evaluator = state.evaluators.find((e) => e.id === "eval-1");
      expect(evaluator?.mappings[DEFAULT_TEST_DATA_ID]?.["target-1"]).toBeUndefined();
    });

    it("removes mappings referencing removed target from other targets", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.addTarget(createTestTarget("target-2"));
      // setTargetMapping now takes: targetId, datasetId, inputField, mapping
      store.setTargetMapping({
        targetId: "target-2",
        datasetId: DEFAULT_TEST_DATA_ID,
        inputField: "input",
        mapping: {
          type: "source",
          source: "target",
          sourceId: "target-1",
          sourceField: "output",
        },
      });
      store.removeTarget("target-1");

      const state = useEvaluationsV3Store.getState();
      const target2 = state.targets.find((r) => r.id === "target-2");
      // Mappings should be removed for the dataset that referenced the removed target
      expect(target2?.mappings?.[DEFAULT_TEST_DATA_ID]?.input).toBeUndefined();
    });

    // Without this, a deleted target left a phantom entry in
    // comparison.variants: ComparisonConfigForm renders nothing for an
    // unresolvable id (no way to remove it from the UI), and the
    // orchestrator's resolveVariants silently produced zero cells forever
    // with no error surfaced anywhere.
    it("removes the target from any comparison evaluator's variants", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.addTarget(createTestTarget("target-2"));
      store.addEvaluator({
        id: "cmp-1",
        evaluatorType: "langevals/select_best_compare",
        inputs: [],
        mappings: {},
        comparison: {
          variants: ["target-1", "target-2"],
          hasGoldenAnswer: false,
          includeMetrics: [],
          randomizeOrder: true,
        },
      });

      store.removeTarget("target-1");

      const state = useEvaluationsV3Store.getState();
      const evaluator = state.evaluators.find((e) => e.id === "cmp-1");
      expect(evaluator?.comparison?.variants).toEqual(["target-2"]);
    });
  });

  describe("when performing global evaluator operations", () => {
    const createTestEvaluator = (id: string): EvaluatorConfig => ({
      id,
      evaluatorType: "langevals/exact_match",
      inputs: [{ identifier: "output", type: "str" }],
      mappings: {},
    });

    it("adds a global evaluator", () => {
      const store = useEvaluationsV3Store.getState();
      store.addEvaluator(createTestEvaluator("eval-1"));

      const state = useEvaluationsV3Store.getState();
      expect(state.evaluators).toHaveLength(1);
      expect(state.evaluators[0]?.id).toBe("eval-1");
    });

    it("updates a global evaluator", () => {
      const store = useEvaluationsV3Store.getState();
      store.addEvaluator(createTestEvaluator("eval-1"));
      store.updateEvaluator("eval-1", {
        inputs: [{ identifier: "updated_output", type: "str" }],
      });

      const state = useEvaluationsV3Store.getState();
      expect(state.evaluators[0]?.inputs[0]?.identifier).toBe("updated_output");
    });

    it("removes a global evaluator", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget({
        id: "target-1",
        type: "prompt",
        inputs: [],
        outputs: [],
        mappings: {},
      });
      store.addEvaluator(createTestEvaluator("eval-1"));
      store.removeEvaluator("eval-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.evaluators).toHaveLength(0);
    });

    describe("when an update would make a plain evaluator a comparison column", () => {
      const comparison = {
        variants: ["target-1", "target-2"],
        hasGoldenAnswer: true,
        goldenField: "expected_output",
        includeMetrics: [] as ("cost" | "duration")[],
        randomizeOrder: true,
      };

      /** @scenario "Only the comparison judge can be a standalone comparison column" */
      it("keeps the evaluator attached to every target column", () => {
        const store = useEvaluationsV3Store.getState();
        store.addEvaluator(createTestEvaluator("eval-1"));

        store.updateEvaluator("eval-1", { comparison });

        expect(useEvaluationsV3Store.getState().evaluators[0]?.comparison).toBeUndefined();
      });

      it("keeps every other edit in that same call out of the store", () => {
        const store = useEvaluationsV3Store.getState();
        store.addEvaluator(createTestEvaluator("eval-1"));

        store.updateEvaluator("eval-1", {
          comparison,
          inputs: [{ identifier: "renamed_output", type: "str" }],
        });

        expect(useEvaluationsV3Store.getState().evaluators[0]?.inputs[0]?.identifier).toBe(
          "output",
        );
      });
    });

    describe("when the evaluator is the comparison judge", () => {
      it("writes the comparison config", () => {
        const store = useEvaluationsV3Store.getState();
        store.addEvaluator({
          ...createTestEvaluator("eval-1"),
          evaluatorType: "langevals/select_best_compare",
        });

        store.updateEvaluator("eval-1", {
          comparison: {
            variants: ["target-1", "target-2"],
            hasGoldenAnswer: false,
            includeMetrics: [],
            randomizeOrder: true,
          },
        });

        expect(useEvaluationsV3Store.getState().evaluators[0]?.comparison?.variants).toEqual([
          "target-1",
          "target-2",
        ]);
      });
    });

    describe("when a plain evaluator is added with a comparison config", () => {
      /** @scenario "Only the comparison judge can be a standalone comparison column" */
      it("is not added at all", () => {
        const store = useEvaluationsV3Store.getState();

        store.addEvaluator({
          ...createTestEvaluator("eval-1"),
          comparison: {
            variants: ["target-1", "target-2"],
            hasGoldenAnswer: false,
            includeMetrics: [],
            randomizeOrder: true,
          },
        });

        expect(useEvaluationsV3Store.getState().evaluators).toHaveLength(0);
      });
    });
  });

  describe("when performing evaluator mapping operations (evaluators apply to all targets)", () => {
    const createTestTarget = (id: string): TargetConfig => ({
      id,
      type: "prompt",
      inputs: [{ identifier: "input", type: "str" }],
      outputs: [{ identifier: "output", type: "str" }],
      mappings: {},
    });

    const createTestEvaluator = (id: string): EvaluatorConfig => ({
      id,
      evaluatorType: "langevals/exact_match",
      inputs: [{ identifier: "output", type: "str" }],
      mappings: {},
    });

    it("sets evaluator mapping for a specific dataset and target", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.addEvaluator(createTestEvaluator("eval-1"));
      // setEvaluatorMapping now takes: evaluatorId, datasetId, targetId, inputField, mapping
      store.setEvaluatorMapping({
        evaluatorId: "eval-1",
        datasetId: DEFAULT_TEST_DATA_ID,
        targetId: "target-1",
        inputField: "output",
        mapping: {
          type: "source",
          source: "target",
          sourceId: "target-1",
          sourceField: "output",
        },
      });

      const state = useEvaluationsV3Store.getState();
      const evaluator = state.evaluators.find((e) => e.id === "eval-1");
      // Mappings are per-dataset, per-target
      expect(evaluator?.mappings[DEFAULT_TEST_DATA_ID]?.["target-1"]?.output).toEqual({
        type: "source",
        source: "target",
        sourceId: "target-1",
        sourceField: "output",
      });
    });

    it("evaluators apply to all targets automatically", () => {
      const store = useEvaluationsV3Store.getState();
      store.addTarget(createTestTarget("target-1"));
      store.addTarget(createTestTarget("target-2"));
      store.addEvaluator(createTestEvaluator("eval-1"));

      const state = useEvaluationsV3Store.getState();
      // Evaluator exists globally and applies to all targets
      expect(state.evaluators).toHaveLength(1);
      expect(state.targets).toHaveLength(2);
      // Both targets can have mappings set for this evaluator
      store.setEvaluatorMapping({
        evaluatorId: "eval-1",
        datasetId: DEFAULT_TEST_DATA_ID,
        targetId: "target-1",
        inputField: "output",
        mapping: {
          type: "source",
          source: "target",
          sourceId: "target-1",
          sourceField: "output",
        },
      });
      store.setEvaluatorMapping({
        evaluatorId: "eval-1",
        datasetId: DEFAULT_TEST_DATA_ID,
        targetId: "target-2",
        inputField: "output",
        mapping: {
          type: "source",
          source: "target",
          sourceId: "target-2",
          sourceField: "output",
        },
      });

      const updatedState = useEvaluationsV3Store.getState();
      const evaluator = updatedState.evaluators.find((e) => e.id === "eval-1");
      expect(evaluator?.mappings[DEFAULT_TEST_DATA_ID]?.["target-1"]).toBeDefined();
      expect(evaluator?.mappings[DEFAULT_TEST_DATA_ID]?.["target-2"]).toBeDefined();
    });
  });

  describe("when performing UI state operations", () => {
    it("opens overlay with target", () => {
      const store = useEvaluationsV3Store.getState();
      store.openOverlay("target", "target-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.ui.openOverlay).toBe("target");
      expect(state.ui.overlayTargetId).toBe("target-1");
    });

    it("opens overlay with evaluator target", () => {
      const store = useEvaluationsV3Store.getState();
      store.openOverlay("evaluator", "target-1", "eval-1");

      const state = useEvaluationsV3Store.getState();
      expect(state.ui.openOverlay).toBe("evaluator");
      expect(state.ui.overlayTargetId).toBe("target-1");
      expect(state.ui.overlayEvaluatorId).toBe("eval-1");
    });

    it("closes overlay", () => {
      const store = useEvaluationsV3Store.getState();
      store.openOverlay("target", "target-1");
      store.closeOverlay();

      const state = useEvaluationsV3Store.getState();
      expect(state.ui.openOverlay).toBeUndefined();
      expect(state.ui.overlayTargetId).toBeUndefined();
    });

    it("sets selected cell", () => {
      const store = useEvaluationsV3Store.getState();
      store.setSelectedCell({ row: 0, columnId: "input" });

      const state = useEvaluationsV3Store.getState();
      expect(state.ui.selectedCell).toEqual({
        row: 0,
        columnId: "input",
      });
    });

    it("sets editing cell", () => {
      const store = useEvaluationsV3Store.getState();
      store.setEditingCell({ row: 0, columnId: "input" });

      const state = useEvaluationsV3Store.getState();
      expect(state.ui.editingCell).toEqual({
        row: 0,
        columnId: "input",
      });
    });

    it("clears editing cell", () => {
      const store = useEvaluationsV3Store.getState();
      store.setEditingCell({ row: 0, columnId: "input" });
      store.setEditingCell(undefined);

      const state = useEvaluationsV3Store.getState();
      expect(state.ui.editingCell).toBeUndefined();
    });

    it("toggles row selection", () => {
      const store = useEvaluationsV3Store.getState();
      store.toggleRowSelection(0);

      expect(useEvaluationsV3Store.getState().ui.selectedRows.has(0)).toBe(true);

      store.toggleRowSelection(0);
      expect(useEvaluationsV3Store.getState().ui.selectedRows.has(0)).toBe(false);
    });

    it("selects all rows", () => {
      const store = useEvaluationsV3Store.getState();
      store.selectAllRows(5);

      expect(useEvaluationsV3Store.getState().ui.selectedRows.size).toBe(5);
    });

    it("clears row selection", () => {
      const store = useEvaluationsV3Store.getState();
      store.toggleRowSelection(0);
      store.toggleRowSelection(1);
      store.clearRowSelection();

      expect(useEvaluationsV3Store.getState().ui.selectedRows.size).toBe(0);
    });

    it("sets expanded evaluator", () => {
      const store = useEvaluationsV3Store.getState();
      store.setExpandedEvaluator({
        targetId: "target-1",
        evaluatorId: "eval-1",
        row: 0,
      });

      const state = useEvaluationsV3Store.getState();
      expect(state.ui.expandedEvaluator).toEqual({
        targetId: "target-1",
        evaluatorId: "eval-1",
        row: 0,
      });
    });
  });

  describe("when performing results operations", () => {
    it("sets results", () => {
      const store = useEvaluationsV3Store.getState();
      store.setResults({
        status: "running",
        progress: 5,
        total: 10,
      });

      const state = useEvaluationsV3Store.getState();
      expect(state.results.status).toBe("running");
      expect(state.results.progress).toBe(5);
      expect(state.results.total).toBe(10);
    });

    it("clears results", () => {
      const store = useEvaluationsV3Store.getState();
      store.setResults({
        status: "success",
        runId: "run-123",
        targetOutputs: { "target-1": ["output1"] },
      });
      store.clearResults();

      const state = useEvaluationsV3Store.getState();
      expect(state.results.status).toBe("idle");
      expect(state.results.runId).toBeUndefined();
      expect(state.results.targetOutputs).toEqual({});
    });
  });

  describe("Reset", () => {
    it("resets to initial state", () => {
      const store = useEvaluationsV3Store.getState();
      const initialState = createInitialState();

      store.setName("Modified Name");
      store.addTarget({
        id: "target-1",
        type: "prompt",
        inputs: [],
        outputs: [],
        mappings: {},
      });
      store.reset();

      const state = useEvaluationsV3Store.getState();
      expect(state.name).toBe(initialState.name);
      expect(state.targets).toEqual([]);
      expect(state.datasets).toHaveLength(1);
      expect(state.activeDatasetId).toBe(DEFAULT_TEST_DATA_ID);
    });

    it("forgets the runs started on the previous page", () => {
      const store = useEvaluationsV3Store.getState();
      store.rememberRunStartedHere("run-1");
      expect(useEvaluationsV3Store.getState().runsStartedHere).toEqual(["run-1"]);

      store.reset();

      expect(useEvaluationsV3Store.getState().runsStartedHere).toBeUndefined();
    });
  });

  describe("when performing undo/redo (temporal) operations", () => {
    it("tracks dataset changes in undo history", async () => {
      const store = useEvaluationsV3Store.getState();

      // Make a change
      store.setCellValue({
        datasetId: DEFAULT_TEST_DATA_ID,
        row: 0,
        columnId: "input",
        value: "First value",
      });

      // Wait for debounce
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Make another change
      store.setCellValue({
        datasetId: DEFAULT_TEST_DATA_ID,
        row: 0,
        columnId: "input",
        value: "Second value",
      });

      // Wait for debounce
      await new Promise((resolve) => setTimeout(resolve, 150));

      const getInputValue = () => {
        const ds = useEvaluationsV3Store
          .getState()
          .datasets.find((d) => d.id === DEFAULT_TEST_DATA_ID);
        return ds?.inline?.records.input?.[0];
      };

      expect(getInputValue()).toBe("Second value");

      // Undo
      useEvaluationsV3Store.temporal.getState().undo();

      expect(getInputValue()).toBe("First value");

      // Redo
      useEvaluationsV3Store.temporal.getState().redo();

      expect(getInputValue()).toBe("Second value");
    });

    it("does not track UI state changes in undo history", async () => {
      const store = useEvaluationsV3Store.getState();

      // Set initial data
      store.setCellValue({
        datasetId: DEFAULT_TEST_DATA_ID,
        row: 0,
        columnId: "input",
        value: "Initial",
      });

      // Wait for debounce
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Make a UI change (should not be tracked)
      store.setEditingCell({ row: 0, columnId: "input" });

      // Wait for debounce
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Check undo doesn't undo UI state
      const pastStatesCount = useEvaluationsV3Store.temporal.getState().pastStates.length;

      // UI changes alone should not create new undo entries
      store.setEditingCell({ row: 1, columnId: "input" });

      // Wait for debounce
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Same number of past states (UI changes are not tracked)
      expect(useEvaluationsV3Store.temporal.getState().pastStates.length).toBeLessThanOrEqual(
        pastStatesCount,
      );
    });
  });
});

// Helper function used in tests
const createTestEvaluator = (id: string): EvaluatorConfig => ({
  id,
  evaluatorType: "langevals/exact_match",
  inputs: [{ identifier: "output", type: "str" }],
  mappings: {},
});
