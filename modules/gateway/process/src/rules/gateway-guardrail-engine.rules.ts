/**
 * Whether an evaluator version may hold a request open: decision models, specialised models and
 * code may, anything that waits on a language model or a query may not (ADR-285).
 */
import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
} from "@langwatch/evaluation-contract";
import {
  type Evaluator,
  type EvaluatorEngine,
  type EvaluatorField,
  findEvaluatorDefinitions,
  optionalPromptVariablesOf,
  PII_DETECTION_EVALUATOR,
  promptVariablesOf,
  readEvaluatorEngine,
  takesProjectModel,
} from "@langwatch/evaluator-contract";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailField,
  GatewayGuardrailRefusal,
  GatewayGuardrailSource,
} from "@langwatch/gateway-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

/** The parts of a call a built-in evaluator can be given. */
const CALL_FIELDS: ReadonlySet<string> = new Set(["input", "output"]);

export type GuardrailEngineReading = {
  engineKind: EvaluatorEngine["kind"] | null;
  refusal: GatewayGuardrailRefusal | null;
};

type Refusal = Pick<GuardrailEngineReading, "refusal">;

function specialisedRefusal(evaluatorType: string): Refusal {
  const [definition] = findEvaluatorDefinitions(evaluatorType);
  if (!definition?.isGuardrail) return { refusal: "not_a_guardrail" };
  const settings: Record<string, { default: unknown } | undefined> = definition.settings;
  // A fixed model, such as moderation's own, is not a language model the project picks.
  const model = settings.model;
  const callsModel = !!model && takesProjectModel({ default: model.default });
  return { refusal: callsModel ? "calls_language_model" : null };
}

function engineRefusal(engine: EvaluatorEngine): Refusal {
  switch (engine.kind) {
    case "decision":
    case "code":
      return { refusal: null };
    case "specialised":
      return specialisedRefusal(engine.evaluatorType);
    case "query":
      return { refusal: "deterministic" };
    case "llm_judge":
      return { refusal: "llm_judge" };
    case "agent":
      return { refusal: "agent" };
  }
}

export function guardrailEngineOf(
  evaluator: Pick<Evaluator, "type" | "config" | "engine" | "workflowId">,
): GuardrailEngineReading {
  const reading = readEvaluatorEngine({ ...evaluator, isDecisionModel: isDecisionModelId });
  if (reading.kind !== "engine") return { engineKind: null, refusal: "unknown_engine" };
  return { engineKind: reading.engine.kind, ...engineRefusal(reading.engine) };
}

/** The evaluator type a version runs, as every other run of it resolves it. */
export function guardrailCheckTypeOf(evaluator: Evaluator): string {
  const config = guardrailConfigOf(evaluator.config);
  return resolveEvaluatorEngine({ config, checkType: "", evaluator });
}

export function detectsPii(evaluator: Evaluator): boolean {
  return guardrailCheckTypeOf(evaluator) === PII_DETECTION_EVALUATOR;
}

type FieldsReading = Pick<Evaluator, "type" | "config" | "engine" | "workflowId"> & {
  fields: readonly EvaluatorField[];
};

/** The names a decision judge's prompt reads and those it needs; none on another engine. */
function promptNamesOf(evaluator: FieldsReading): { named: string[]; required: Set<string> } {
  const isDecision = guardrailEngineOf(evaluator).engineKind === "decision";
  const { prompt } = guardrailSettingsOf(evaluator);
  if (!isDecision || typeof prompt !== "string") return { named: [], required: new Set() };
  const named = promptVariablesOf(prompt);
  const optional = optionalPromptVariablesOf(prompt);
  return { named, required: new Set(named.filter((name) => !optional.includes(name))) };
}

/**
 * The variables a call can fill: any a program declares, input and output on a built-in, and
 * every name in a decision judge's prompt, required unless a condition does without it.
 */
export function guardrailFieldsOf(evaluator: FieldsReading): GatewayGuardrailField[] {
  const { named, required } = promptNamesOf(evaluator);
  const declared = evaluator.fields
    .filter(({ identifier }) => evaluator.type !== "evaluator" || CALL_FIELDS.has(identifier))
    .map(({ identifier, optional }) => ({
      name: identifier,
      isOptional: optional === true && !required.has(identifier),
    }));
  const known = new Set(declared.map(({ name }) => name));
  const others = named.filter((name) => !known.has(name));
  return [...declared, ...others.map((name) => ({ name, isOptional: !required.has(name) }))];
}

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
  const given = new Set([...CALL_FIELDS, ...mapped]);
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
    .filter(({ optional }) => evaluator.type === "evaluator" && optional !== true)
    .map(({ identifier }) => identifier);
  const unread = required.filter((name) => name !== given);
  if (!readsGiven) unread.push(...sources.keys());
  return Object.fromEntries(unread.map((name) => [name, problemOf(sources.get(name))]));
}

function problemOf(source: GatewayGuardrailSource | undefined): string {
  if (source === "output") return "The output exists only after the model call.";
  return source === "input"
    ? "After the model call, a guardrail made on an online evaluation reads only the output."
    : "A guardrail reads only the input and the output of the call.";
}

/** The settings an evaluator's version runs with. */
export function guardrailSettingsOf({
  type,
  config,
}: Pick<Evaluator, "type" | "config">): Record<string, unknown> {
  const { settings } = resolveEvaluatorEffectiveSettings({
    config: guardrailConfigOf(config),
    parameters: null,
    evaluatorRecordType: type,
  });
  return settings ?? {};
}

function guardrailConfigOf(config: Evaluator["config"]): Record<string, unknown> {
  return config !== null && typeof config === "object" && !Array.isArray(config) ? config : {};
}
