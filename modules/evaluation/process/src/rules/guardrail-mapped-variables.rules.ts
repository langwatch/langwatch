import { z } from "zod";

import { canonicalMappingsOf } from "./evaluation-dispatch.rules.ts";

const IN_FLIGHT_SOURCES = ["input", "output"] as const;

const mappedSourcesSchema = z.looseObject({
  mapping: z.record(z.string(), z.looseObject({ source: z.string() })),
});

/** The variables a monitor maps from the call's input or output; other sources stay unset. */
export function guardrailMappedVariablesOf({
  data,
  mappings,
}: {
  data: Readonly<{ input: string; output: string }>;
  mappings: unknown;
}): Record<string, string> {
  const variables: Record<string, string> = {};
  const stored = mappings !== null && typeof mappings === "object" && !Array.isArray(mappings);
  const parsed = mappedSourcesSchema.safeParse(stored ? canonicalMappingsOf(mappings) : null);
  for (const [name, { source }] of Object.entries(parsed.success ? parsed.data.mapping : {})) {
    const inFlight = IN_FLIGHT_SOURCES.find((candidate) => candidate === source);
    if (inFlight) variables[name] = data[inFlight];
  }

  return variables;
}
