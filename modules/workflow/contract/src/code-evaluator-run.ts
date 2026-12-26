/**
 * The run of a code evaluator as the engine takes it, and of a program LangWatch wrote itself.
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import { codeEvaluatorOutputFields, type CodeEvaluatorConfig } from "@langwatch/evaluator-contract";

import type { StudioClientEvent } from "./studio-events.ts";
import {
  type Code,
  type End,
  type Entry,
  type Field,
  LATEST_SPEC_VERSION,
  type StudioWorkflow,
} from "./studio-workflow.ts";

const outputFields: Field[] = codeEvaluatorOutputFields.map((field) => ({
  ...field,
  type: field.type as Field["type"],
}));

const stripValues = (fields: CodeEvaluatorConfig["inputs"]): Field[] =>
  fields.map(({ identifier, type }) => ({
    identifier,
    type: type as Field["type"],
  }));

/** A program LangWatch wrote, the values it reads and when it is stopped (ADR-287). */
export type FixedProgram = Readonly<{
  name: string;
  config: CodeEvaluatorConfig;
  data: Readonly<Record<string, unknown>>;
  timeoutMs: number;
}>;

/** Its run, with no trace and no place for a project's key or secrets. */
export function fixedProgramEventOf({
  program: { name, config, data, timeoutMs },
  traceId,
  workflowId,
}: {
  program: FixedProgram;
  traceId: string;
  workflowId: string;
}): StudioClientEvent {
  const inputs = config.inputs.map(({ identifier }) => [identifier, data[identifier] ?? ""]);
  return {
    type: "execute_flow",
    payload: {
      trace_id: traceId,
      workflow: codeEvaluatorWorkflowOf({ name, config, workflowId, timeoutMs }),
      inputs: [Object.fromEntries(inputs)],
      manual_execution_mode: false,
      do_not_trace: true,
      run_evaluations: false,
      origin: "evaluation",
    },
  };
}

/** The one-node graph a code evaluator runs as: entry, code, end. */
export function codeEvaluatorWorkflowOf(input: {
  name: string;
  config: CodeEvaluatorConfig;
  workflowId: string;
  /** Asks the engine to stop the code sooner than its own ceiling; it never buys more time. */
  timeoutMs?: number;
}): StudioWorkflow {
  const entryNode = {
    id: "entry",
    type: "entry",
    position: { x: 0, y: 0 },
    data: {
      name: "Entry",
      outputs: stripValues(input.config.inputs),
      entry_selection: "first",
      train_size: 1,
      test_size: 0,
      seed: 42,
    } as Entry,
  };
  const codeNode = {
    id: "code_evaluator",
    type: "code",
    position: { x: 300, y: 0 },
    data: {
      name: input.name,
      cls: "Code",
      inputs: stripValues(input.config.inputs),
      outputs: [],
      parameters: [
        { identifier: "code", type: "code", value: input.config.code },
        ...(input.timeoutMs === undefined
          ? []
          : [{ identifier: "timeout_ms", type: "int", value: input.timeoutMs }]),
      ],
    } as Code,
  };
  const endNode = {
    id: "end",
    type: "end",
    position: { x: 600, y: 0 },
    data: {
      name: "End",
      behave_as: "evaluator",
      inputs: stripValues(outputFields),
    } as End,
  };

  return {
    spec_version: LATEST_SPEC_VERSION,
    workflow_id: input.workflowId,
    name: input.name,
    icon: "🧩",
    description: "Code evaluator execution",
    version: "1.0",
    template_adapter: "default",
    enable_tracing: true,
    nodes: [entryNode, codeNode, endNode] as StudioWorkflow["nodes"],
    edges: [
      ...input.config.inputs.map(({ identifier }) => ({
        id: `entry_to_code_${identifier}`,
        source: "entry",
        sourceHandle: `outputs.${identifier}`,
        target: "code_evaluator",
        targetHandle: `inputs.${identifier}`,
        type: "default",
      })),
      ...outputFields.map(({ identifier }) => ({
        id: `code_to_end_${identifier}`,
        source: "code_evaluator",
        sourceHandle: `outputs.${identifier}`,
        target: "end",
        targetHandle: `inputs.${identifier}`,
        type: "default",
      })),
    ],
    state: {},
  };
}
