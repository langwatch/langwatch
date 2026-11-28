import { migrateLegacyMappings } from "@langwatch/dataset-contract";
import type { EvaluationDispatchData } from "@langwatch/evaluation-contract";
import { isCodeEvaluatorCheckType } from "@langwatch/evaluator-contract";
import { z } from "zod";

/** Code, workflow and custom evaluators take the variables they declare, not built-in fields. */
export const isPassThroughEvaluatorType = (evaluatorType: string): boolean =>
  evaluatorType.startsWith("custom/") ||
  evaluatorType === "workflow" ||
  isCodeEvaluatorCheckType(evaluatorType);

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
  const parsed = mappedSourcesSchema.safeParse(canonicalMappingsOf(mappings));
  for (const [name, { source }] of Object.entries(parsed.success ? parsed.data.mapping : {})) {
    const inFlight = IN_FLIGHT_SOURCES.find((candidate) => candidate === source);
    if (inFlight) variables[name] = data[inFlight];
  }

  return { type: "custom", data: variables };
}

/** A stored monitor mapping in its current shape; legacy `{ field: "trace.input" }` is migrated. */
function canonicalMappingsOf(mappings: unknown): unknown {
  if (mappings === null || typeof mappings !== "object" || Array.isArray(mappings)) return null;
  if ("mapping" in mappings) return mappings;

  return migrateLegacyMappings(
    Object.fromEntries(
      Object.entries(mappings).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  );
}
