import type { EvaluationDispatchData } from "@langwatch/evaluation-contract";
import { z } from "zod";

import { canonicalMappingsOf, isPassThroughEvaluatorType } from "./evaluation-dispatch.rules.ts";

const IN_FLIGHT_SOURCES = ["input", "output"] as const;

const mappedSourcesSchema = z.looseObject({
  mapping: z.record(z.string(), z.looseObject({ source: z.string() })),
});

/** What a gateway guardrail hands its evaluator; mapped variables read its input or output. */
export function guardrailDispatchDataOf({
  evaluatorType,
  data,
  mappings,
}: {
  evaluatorType: string;
  data: Readonly<{ input: string; output: string }>;
  mappings: unknown;
}): EvaluationDispatchData {
  if (!isPassThroughEvaluatorType(evaluatorType)) {
    return { type: "default", data: { input: data.input, output: data.output } };
  }

  const variables: Record<string, unknown> = { input: data.input, output: data.output };
  const stored = mappings !== null && typeof mappings === "object" && !Array.isArray(mappings);
  const parsed = mappedSourcesSchema.safeParse(stored ? canonicalMappingsOf(mappings) : null);
  for (const [name, { source }] of Object.entries(parsed.success ? parsed.data.mapping : {})) {
    const inFlight = IN_FLIGHT_SOURCES.find((candidate) => candidate === source);
    if (inFlight) variables[name] = data[inFlight];
  }

  return { type: "custom", data: variables };
}
