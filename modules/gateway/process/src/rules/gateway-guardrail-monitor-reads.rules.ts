/**
 * What a guardrail made on a monitor reads: the input or the output of the call, by the names its
 * monitor maps, and what its check cannot read on the side it runs on.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailSource,
} from "@langwatch/gateway-contract";

import {
  type FieldsReading,
  guardrailEngineOf,
  guardrailSettingsOf,
  promptNamesOf,
} from "./gateway-guardrail-engine.rules.ts";

const LEGACY_SOURCES: ReadonlyMap<unknown, GatewayGuardrailSource> = new Map([
  ["trace.input", "input"],
  ["trace.output", "output"],
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What a monitor maps from the call's input or output, by name, in its current or legacy shape. */
function mappedSourcesOf(mappings: unknown): Map<string, GatewayGuardrailSource> {
  if (!isRecord(mappings)) return new Map();
  const { mapping } = mappings;
  const sources = isRecord(mapping)
    ? Object.entries(mapping).map(([name, to]) => [name, isRecord(to) ? to.source : null] as const)
    : Object.entries(mappings).map(([name, to]) => [name, LEGACY_SOURCES.get(to)] as const);
  return new Map(
    sources.flatMap(([name, source]) =>
      source === "input" || source === "output" ? [[name, source] as const] : [],
    ),
  );
}

/**
 * Whether a guardrail made on a monitor can run a version. It gives the input and the output, and
 * gives code and workflows the names its monitor maps from them; a query reads stored results.
 */
export function monitorGuardrailRuns({
  evaluator,
  mappings,
}: {
  evaluator: FieldsReading;
  mappings: unknown;
}): boolean {
  if (guardrailEngineOf(evaluator).refusal === "deterministic") return false;
  const mapped = evaluator.type === "evaluator" ? [] : mappedSourcesOf(mappings).keys();
  const given = new Set(["input", "output", ...mapped]);
  const required = evaluator.fields.filter(({ optional }) => optional !== true);
  const { required: asked } = promptNamesOf(evaluator);
  const names = [...required.map(({ identifier }) => identifier), ...asked];
  return names.every((name) => given.has(name));
}

/** What a version reads of the call on a monitor; a judge, the texts its prompt names if any. */
function callSourcesOf({
  evaluator,
  mappings,
}: {
  evaluator: FieldsReading;
  mappings: unknown;
}): Map<string, GatewayGuardrailSource> {
  const isBuiltIn = evaluator.type === "evaluator";
  const mapped = isBuiltIn ? new Map<string, GatewayGuardrailSource>() : mappedSourcesOf(mappings);
  const sources = new Map(
    evaluator.fields.flatMap(({ identifier: name }) => {
      const source = mapped.get(name) ?? (name === "input" || name === "output" ? name : null);
      return source === null ? [] : [[name, source] as const];
    }),
  );
  const { prompt } = isBuiltIn ? guardrailSettingsOf(evaluator) : {};
  const asked = typeof prompt === "string" ? promptVariablesOf(prompt) : [];
  const named = new Map([...sources].filter(([name]) => asked.includes(name)));
  return named.size > 0 ? named : sources;
}

/**
 * What a check on a monitor cannot read when the guardrail runs, each with the reason. Before the
 * model call it gets only the input, after it only the output: a built-in needs each field it
 * requires, and any check at least one of the texts it reads.
 */
export function monitorGuardrailProblems({
  evaluator,
  mappings,
  direction,
}: {
  evaluator: FieldsReading;
  mappings: unknown;
  direction: GatewayGuardrailDirection;
}): Record<string, string> {
  const given: GatewayGuardrailSource = direction === "PRE" ? "input" : "output";
  const sources = callSourcesOf({ evaluator, mappings });
  const readsGiven = [...sources.values()].includes(given);
  const required = evaluator.fields
    .filter(({ optional }) => optional !== true)
    .map(({ identifier }) => identifier);
  const unread = evaluator.type === "evaluator" ? required.filter((name) => name !== given) : [];
  // Code and workflows get only what they declare: with no text of the call, they judge none.
  if (!readsGiven) unread.push(...(sources.size > 0 ? sources.keys() : required));
  return Object.fromEntries(unread.map((name) => [name, problemOf(sources.get(name))]));
}

function problemOf(source: GatewayGuardrailSource | undefined): string {
  if (source === "output") return "The output exists only after the model call.";
  return source === "input"
    ? "After the model call, a guardrail made on an online evaluation reads only the output."
    : "A guardrail reads only the input and the output of the call.";
}
