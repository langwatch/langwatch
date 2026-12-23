import { z } from "zod";

const modelSchema = z.object({ model: z.string() });
const parameterSchema = z.object({ type: z.literal("llm"), value: modelSchema });
const nodeSchema = z.object({ data: z.object({ parameters: z.array(z.unknown()) }) });
const dslSchema = z.object({ nodes: z.array(z.unknown()), default_llm: z.unknown().optional() });

/** The models a stored workflow graph names: every node's `llm` parameters and the old default. */
export function workflowModelsOf(dsl: unknown): Set<string> {
  const graph = dslSchema.safeParse(dsl).data;
  if (!graph) return new Set();
  const nodeModels = graph.nodes
    .flatMap((node) => nodeSchema.safeParse(node).data?.data.parameters ?? [])
    .map((parameter) => parameterSchema.safeParse(parameter).data?.value.model);
  const defaultModel = modelSchema.safeParse(graph.default_llm).data?.model;
  return new Set([...nodeModels, defaultModel].filter((model) => model !== undefined));
}
