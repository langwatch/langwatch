/**
 * Whether an evaluator version may hold a call open: decision models, specialised models and code
 * may, an LLM judge only on the answer, a query or an agent never (ADR-285).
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
  isExactCheckType,
  judgeTextOf,
  PII_DETECTION_EVALUATOR,
  promptVariablesOf,
  readEvaluatorEngine,
  takesProjectModel,
} from "@langwatch/evaluator-contract";
import type { GatewayGuardrailField, GatewayGuardrailRefusal } from "@langwatch/gateway-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

/** The parts of a call a built-in evaluator can be given. */
const CALL_FIELDS: ReadonlySet<string> = new Set(["input", "output"]);

export type GuardrailEngineReading = {
  engineKind: EvaluatorEngine["kind"] | null;
  isExactCheck: boolean;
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
  if (reading.kind !== "engine")
    return { engineKind: null, isExactCheck: false, refusal: "unknown_engine" };
  const { engine } = reading;
  const isExactCheck = engine.kind === "specialised" && isExactCheckType(engine.evaluatorType);
  return { engineKind: engine.kind, isExactCheck, ...engineRefusal(engine) };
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

/** The names in a judge's prompt; none on another engine. */
function promptNamesOf(evaluator: FieldsReading): string[] {
  const { engineKind } = guardrailEngineOf(evaluator);
  if (engineKind !== "decision" && engineKind !== "llm_judge") return [];
  return promptVariablesOf(judgeTextOf(guardrailSettingsOf(evaluator)));
}

/**
 * The variables a call can fill: any a program declares, input and output on a built-in, and
 * every name in a judge's prompt, which it then requires.
 */
export function guardrailFieldsOf(evaluator: FieldsReading): GatewayGuardrailField[] {
  const required = new Set(promptNamesOf(evaluator));
  const declared = evaluator.fields
    .filter(({ identifier }) => evaluator.type !== "evaluator" || CALL_FIELDS.has(identifier))
    .map(({ identifier, optional }) => ({
      name: identifier,
      isOptional: optional === true && !required.has(identifier),
    }));
  const known = new Set(declared.map(({ name }) => name));
  const others = [...required].filter((name) => !known.has(name));
  return [...declared, ...others.map((name) => ({ name, isOptional: false }))];
}

const IN_FLIGHT_SOURCES: ReadonlySet<unknown> = new Set(["input", "output"]);
const LEGACY_SOURCES: ReadonlySet<unknown> = new Set(["trace.input", "trace.output"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The names a monitor maps from the call's input or output, in its current or legacy shape. */
function mappedNamesOf(mappings: unknown): string[] {
  if (!isRecord(mappings)) return [];
  if (!isRecord(mappings.mapping)) {
    return Object.keys(mappings).filter((name) => LEGACY_SOURCES.has(mappings[name]));
  }
  return Object.entries(mappings.mapping)
    .filter(([, mapped]) => isRecord(mapped) && IN_FLIGHT_SOURCES.has(mapped.source))
    .map(([name]) => name);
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
  const mapped = evaluator.type === "evaluator" ? [] : mappedNamesOf(mappings);
  const given = new Set([...CALL_FIELDS, ...mapped]);
  const required = evaluator.fields.filter(({ optional }) => optional !== true);
  const names = [...required.map(({ identifier }) => identifier), ...promptNamesOf(evaluator)];
  return names.every((name) => given.has(name));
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
