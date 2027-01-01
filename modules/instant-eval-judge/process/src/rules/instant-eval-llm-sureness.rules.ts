/**
 * How sure an LLM says it is of its own answer: one extra field of the same tool call, asked only
 * where the router compares the answer. The router alone reads it: it is not a calibrated
 * probability and no verdict carries it.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalScenarioJudgeTool } from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

/** The field's name and every word the model reads about it, so a reworded one is one edit. */
export const INSTANT_EVAL_LLM_SURENESS = {
  field: "probability",
  description:
    "Written last: how likely it is, from 0 to 100, that your answer above is right. 100 is certain, 50 is as likely wrong as right.",
  framing:
    "Last, set `probability` to how likely it is, from 0 to 100, that your answer is right: 100 when it is certain, 50 when it is as likely wrong as right.",
  scenarioDescription:
    "Written last: per criterion key, how likely it is, from 0 to 100, that your answer for that criterion is right. 100 is certain, 50 is as likely wrong as right.",
  scenarioFraming:
    "Last, set `probability` to one number per criterion key: how likely it is, from 0 to 100, that your answer for that criterion is right. 100 when it is certain, 50 when it is as likely wrong as right.",
} as const;

const PERCENT = { type: "number", minimum: 0, maximum: 100 } as const;

const parametersSchema = z.looseObject({
  properties: z.record(z.string(), z.unknown()),
  required: z.array(z.string()).optional(),
});
const criteriaSchema = z.looseObject({ properties: z.record(z.string(), z.unknown()) });

/** The tool with the field written after its answer. */
export function instantEvalLlmToolWithSurenessOf(
  tool: InstantEvalScenarioJudgeTool,
): InstantEvalScenarioJudgeTool {
  const { description } = INSTANT_EVAL_LLM_SURENESS;
  return toolWithField({ tool, schema: { ...PERCENT, description } });
}

/**
 * A scenario judge's own verdict call with one number asked per criterion key. A tool that does
 * not list its criteria is sent as it came, so its answers read as unsure.
 */
export function instantEvalScenarioCallWithSurenessOf({
  system,
  tools,
}: {
  system: string;
  tools: readonly InstantEvalScenarioJudgeTool[];
}): { system: string; tools: readonly InstantEvalScenarioJudgeTool[] } {
  const { scenarioDescription, scenarioFraming } = INSTANT_EVAL_LLM_SURENESS;
  const asked = tools.map((tool) => {
    const parameters = parametersSchema.safeParse(tool.parameters);
    const criteria = criteriaSchema.safeParse(parameters.data?.properties.criteria);
    if (!criteria.success) return tool;
    const keys = Object.keys(criteria.data.properties);
    const schema = {
      type: "object",
      description: scenarioDescription,
      properties: Object.fromEntries(keys.map((key) => [key, PERCENT])),
      required: keys,
    };
    return toolWithField({ tool, schema });
  });
  if (asked.every((tool, at) => tool === tools[at])) return { system, tools };
  return { system: `${system}\n\n${scenarioFraming}`, tools: asked };
}

/** The same tool when it takes no named properties, or already has a field of that name. */
function toolWithField({
  tool,
  schema,
}: {
  tool: InstantEvalScenarioJudgeTool;
  schema: Readonly<Record<string, unknown>>;
}): InstantEvalScenarioJudgeTool {
  const { field } = INSTANT_EVAL_LLM_SURENESS;
  const parsed = parametersSchema.safeParse(tool.parameters);
  if (!parsed.success || Object.hasOwn(parsed.data.properties, field)) return tool;
  const { properties, required = [] } = parsed.data;
  return {
    ...tool,
    parameters: {
      ...tool.parameters,
      properties: { ...properties, [field]: schema },
      required: [...required, field],
    },
  };
}

const percentSchema = z
  .union([z.number(), z.string().trim().min(1).transform(Number)])
  .pipe(z.number().min(0).max(100));

/** The number one answer gave, 0 to 100; none when missing, out of range or unreadable. */
export function findInstantEvalLlmStatedPercent(input: unknown): number | undefined {
  const { field } = INSTANT_EVAL_LLM_SURENESS;
  const parsed = z.looseObject({ [field]: percentSchema }).safeParse(input);
  return parsed.success ? percentSchema.safeParse(parsed.data[field]).data : undefined;
}

/** The numbers a scenario verdict call gave, by criterion key; an unreadable one is left out. */
export function instantEvalScenarioStatedPercentsOf(given: unknown): ReadonlyMap<string, number> {
  const percents = new Map<string, number>();
  const entries = z.record(z.string(), z.unknown()).safeParse(given);
  for (const [key, value] of Object.entries(entries.data ?? {})) {
    const percent = percentSchema.safeParse(value);
    if (percent.success) percents.set(key, percent.data);
  }
  return percents;
}

/**
 * The stated number as the router's sureness, for every question kind: 50 or less is 0, 100 is 1.
 * No number is 0, the least sure, so the answer escalates.
 */
export function instantEvalLlmSurenessOf(percent: number | undefined): number {
  return percent === undefined ? 0 : Math.min(1, Math.max(0, (percent - 50) / 50));
}
