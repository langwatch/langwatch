/**
 * @vitest-environment node
 * @see specs/workflows/workflow-node-owned-llm.feature
 * Spec 1.4 → 1.5: workflow default_llm moves to per-node ownership.
 */
import { describe, expect, it } from "vitest";

import type { LLMConfig, StudioWorkflow } from "../studio-workflow.ts";
import { migrateDSLVersion, workflowModelsOf } from "../workflow-dsl-migration.ts";
import type { WorkflowDsl } from "../workflow.ts";

const legacyWorkflow = (overrides: {
  default_llm?: Record<string, unknown>;
  llmParamValue?: unknown;
}): StudioWorkflow => ({
  spec_version: "1.4",
  name: "Legacy",
  icon: "🧩",
  description: "",
  version: "1.0",
  ...(overrides.default_llm !== undefined ? { default_llm: overrides.default_llm } : {}),
  template_adapter: "default",
  enable_tracing: true,
  state: {},
  edges: [],
  nodes: [
    {
      id: "llm_call",
      type: "signature",
      position: { x: 0, y: 0 },
      data: {
        name: "LLM Call",
        parameters: [
          { identifier: "llm", type: "llm", value: overrides.llmParamValue },
          { identifier: "instructions", type: "str", value: "hi" },
        ],
      },
    },
  ],
});

const llmValueOf = (dsl: StudioWorkflow): LLMConfig | undefined =>
  dsl.nodes[0]!.data.parameters?.find((p) => p.type === "llm")?.value as LLMConfig | undefined;

describe("migrateDSLVersion 1.4 → 1.5 (default_llm fold)", () => {
  /** @scenario spec_version 1.4 workflows fold default_llm into modelless LLM nodes */
  it("folds default_llm into an llm parameter with no value", () => {
    const migrated = migrateDSLVersion(
      legacyWorkflow({
        default_llm: { model: "openai/gpt-5-mini", max_tokens: 512 },
        llmParamValue: undefined,
      }),
    );

    expect(migrated.spec_version).toBe("1.5");
    expect(llmValueOf(migrated)).toEqual({
      model: "openai/gpt-5-mini",
      max_tokens: 512,
    });
    expect("default_llm" in migrated).toBe(false);
  });

  it("fills the model but keeps node-level params when only the model was missing", () => {
    const migrated = migrateDSLVersion(
      legacyWorkflow({
        default_llm: { model: "openai/gpt-5-mini", max_tokens: 512 },
        llmParamValue: { model: "", temperature: 0.3 },
      }),
    );

    expect(llmValueOf(migrated)).toEqual({
      model: "openai/gpt-5-mini",
      max_tokens: 512,
      temperature: 0.3,
    });
  });

  it("leaves a node-owned model untouched", () => {
    const migrated = migrateDSLVersion(
      legacyWorkflow({
        default_llm: { model: "openai/gpt-5-mini" },
        llmParamValue: { model: "anthropic/claude-haiku-4-5-20251001" },
      }),
    );

    expect(llmValueOf(migrated)).toEqual({
      model: "anthropic/claude-haiku-4-5-20251001",
    });
    expect("default_llm" in migrated).toBe(false);
  });

  /** @scenario A 1.4 workflow with an empty default_llm model migrates without inventing a model */
  it("drops an empty-model default_llm without inventing a node model", () => {
    // The pre-fix bug shape: creation persisted default_llm.model = "".
    const migrated = migrateDSLVersion(
      legacyWorkflow({
        default_llm: { model: "" },
        llmParamValue: undefined,
      }),
    );

    expect(migrated.spec_version).toBe("1.5");
    expect(llmValueOf(migrated)).toBeUndefined();
    expect("default_llm" in migrated).toBe(false);
  });

  it("migrates a 1.3 workflow through both steps to 1.5", () => {
    const legacy = legacyWorkflow({
      default_llm: { model: "openai/gpt-5-mini" },
      llmParamValue: undefined,
    });
    legacy.spec_version = "1.3";
    delete legacy.template_adapter;

    const migrated = migrateDSLVersion(legacy);

    expect(migrated.spec_version).toBe("1.5");
    expect(migrated.template_adapter).toBe("dspy_chat_adapter");
    expect(llmValueOf(migrated)?.model).toBe("openai/gpt-5-mini");
  });

  it("keeps the legacy null defaultValue behaviour", () => {
    const legacy = {
      ...legacyWorkflow({}),
      spec_version: "1.1",
      nodes: [
        {
          id: "code",
          type: "code",
          position: { x: 0, y: 0 },
          data: {
            parameters: [{ identifier: "instructions", type: "str", defaultValue: null }],
          },
        },
      ],
    } satisfies WorkflowDsl;

    const migrated = migrateDSLVersion(legacy);

    expect(migrated.nodes[0]!.data.parameters?.[0]?.value).toBeUndefined();
  });

  it("preserves unknown persisted values while it migrates", () => {
    const legacyWithUnknowns = legacyWorkflow({
      default_llm: {
        model: "openai/gpt-5-mini",
        legacy_sampling_mode: "experimental",
      },
      llmParamValue: { temperature: 0.3, legacy_node_setting: true },
    });
    const legacy = {
      ...legacyWithUnknowns,
      nodes: [
        {
          ...legacyWithUnknowns.nodes[0]!,
          future_node_key: "kept",
        },
      ],
      edges: [
        {
          id: "legacy-edge",
          source: "entry",
          target: "llm_call",
          future_edge_key: "kept",
        },
      ],
      state: {
        execution: {
          status: "idle",
          future_execution_key: "kept",
          timestamps: { future_timestamp_key: "kept" },
        },
        future_state_key: "kept",
      },
    } satisfies WorkflowDsl;

    const migrated = migrateDSLVersion(legacy);

    expect(llmValueOf(migrated)).toMatchObject({
      legacy_sampling_mode: "experimental",
      legacy_node_setting: true,
    });
    expect(migrated.nodes[0]!.future_node_key).toBe("kept");
    expect(migrated.edges[0]!.future_edge_key).toBe("kept");
    expect(migrated.state.future_state_key).toBe("kept");
    expect(migrated.state.execution?.future_execution_key).toBe("kept");
    expect(migrated.state.execution?.timestamps?.future_timestamp_key).toBe("kept");
  });
});

describe("workflowModelsOf", () => {
  const llm = (setting: object) => ({ identifier: "llm", type: "llm", ...setting });
  const graph = ({ version, data, type }: { version: string; data: object; type?: string }) => ({
    spec_version: version,
    default_llm: { model: "openai/default" },
    nodes: [{ id: "node", type: type ?? "signature", data }],
  });

  /** @scenario "Saved models are counted across every project from what still runs" */
  it.each([
    ["a signature's own field in 1.1", "1.1", { llm: { model: "openai/a" } }, "openai/a"],
    [
      "a parameter in 1.5",
      "1.5",
      { parameters: [llm({ value: { model: "openai/a" } })] },
      "openai/a",
    ],
    [
      "the default of a node without a model in 1.4",
      "1.4",
      { parameters: [llm({})] },
      "openai/default",
    ],
  ])("reads %s", (_place, version, data, model) => {
    expect([...workflowModelsOf(graph({ version, data }))]).toEqual([model]);
  });

  /** @scenario "Saved models are counted across every project from what still runs" */
  it("reads a parameter's default in 1.1, which a run takes as its value", () => {
    const data = { parameters: [llm({ defaultValue: { model: "openai/a" } })] };

    expect([...workflowModelsOf(graph({ version: "1.1", data, type: "custom" }))]).toEqual([
      "openai/a",
    ]);
  });

  it("reads nothing from a value that holds no graph", () => {
    expect(workflowModelsOf(undefined).size).toBe(0);
    expect(workflowModelsOf({ default_llm: { model: "openai/a" } }).size).toBe(0);
  });
});
