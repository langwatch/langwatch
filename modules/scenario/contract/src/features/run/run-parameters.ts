/** Resolves run parameters upfront; splits secrets before first merge. Fails
 * whole if any parameter invalid, not partially.
 */

import {
  type ConnectorFixtureType,
  type FillFixtureResult,
  fillFixture,
} from "@langwatch/agent-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { renderScenarioContent } from "../../scenario-content-template.ts";
import {
  declaredScenarioParameters,
  findUnknownParameterKeys,
  findUnresolvableFixtureReference,
  type FixtureValue,
  isFixtureValue,
  MAX_RUN_PARAMETER_BYTES,
  mergeRunParameters,
  partitionParameterDefinitions,
  runParameterBytes,
  type RunParameterValues,
  type ScenarioParameterDefinition,
  withoutParameterNames,
} from "../../scenario.parameters.ts";
import type { ScenarioRunConfig } from "../../scenario.ts";
import {
  ScenarioParameterFixtureInvalidError,
  ScenarioParameterFixtureSchemaError,
  ScenarioParameterMissingError,
  ScenarioParameterOptionInvalidError,
  ScenarioParameterRequiredError,
  ScenarioParameterTemplateInvalidError,
  ScenarioParameterUnknownError,
  ScenarioParameterValuesTooLargeError,
  ScenarioSecretParameterConflictError,
  ScenarioSecretParameterInTextError,
  ScenarioSecretParameterMissingError,
} from "./scenario-run-parameter.error.ts";

/**
 * What one scenario in the run resolved. The two records never overlap: a
 * name is either plain or secret for the whole run, which is what the
 * conflict check below guarantees.
 */
export type ResolvedScenarioParameters = {
  /** Values the scenario text renders against and the child reads as `params`. */
  parameters: RunParameterValues;
  /** Values the child reads as `secrets`, in clear. The caller encrypts them. */
  secretParameters: Record<string, string>;
};

/** Refuses run when caller names parameter nothing declares; likely typo that
 * would silently pass with unseen values.
 */
function assertEveryNameIsDeclared({
  declaredNames,
  values,
  targetLabel,
}: {
  declaredNames: Set<string>;
  values?: RunParameterValues;
  /** The target this set of values was resolved for, when the run names one. */
  targetLabel?: string;
}): void {
  if (!values) return;
  const unknownKeys = findUnknownParameterKeys({ declaredNames, values });
  if (unknownKeys.length === 0) return;
  throw new ScenarioParameterUnknownError({
    unknownKeys,
    declaredNames: [...declaredNames],
    ...(targetLabel ? { targetLabel } : {}),
  });
}

/** Refuses run when a value is outside any closed option list declared for its name: the
 * value reaches every declaration, the scenarios' and the agent's alike.
 */
function assertEveryValueIsAnOption({
  definitions,
  values,
}: {
  definitions: readonly ScenarioParameterDefinition[];
  values?: RunParameterValues;
}): void {
  if (!values) return;
  for (const [name, value] of Object.entries(values)) {
    for (const { name: declared, options } of definitions) {
      if (declared !== name || !options || options.some((option) => option === value)) continue;
      throw new ScenarioParameterOptionInvalidError({ name, value, options });
    }
  }
}

/**
 * Refuses a default one source declares (the scenario or the agent) that is outside the options
 * the other source lists for the name. A default outside its own source's options runs, as on main.
 */
function assertDefaultsFitTheOtherSource({
  own,
  target,
  parameters,
  supplied,
}: {
  own: readonly ScenarioParameterDefinition[];
  target: readonly ScenarioParameterDefinition[];
  parameters: RunParameterValues;
  supplied?: RunParameterValues;
}): void {
  for (const [name, value] of Object.entries(parameters)) {
    if (supplied?.[name] !== undefined) continue;
    const scenarioDeclared = own.filter((definition) => definition.name === name);
    const agentDeclared = target.filter((definition) => definition.name === name);
    if (scenarioDeclared.length === 0 || agentDeclared.length === 0) continue;
    // The scenario's default wins the merge, so the agent's default only reaches a run without one.
    const scenarioDefaults = scenarioDeclared.some(
      ({ defaultValue }) => defaultValue !== undefined,
    );
    assertEveryValueIsAnOption({
      definitions: scenarioDefaults ? agentDeclared : scenarioDeclared,
      values: { [name]: value },
    });
  }
}

/**
 * Refuses the run when a required parameter resolved no value. A connected
 * agent requires every function parameter with no code default. Read on
 * merged values so a scenario default can answer the requirement.
 */
function assertEveryRequiredHasAValue({
  definitions,
  parameters,
}: {
  definitions: readonly ScenarioParameterDefinition[];
  parameters: RunParameterValues;
}): void {
  const required = new Set(
    definitions
      .filter((definition) => definition.required === true)
      .map((definition) => definition.name),
  );
  const missing = [...required].filter((name) => parameters[name] === undefined);
  if (missing.length === 0) return;
  throw new ScenarioParameterRequiredError({ names: missing });
}

/**
 * Refuses the run when one name is secret in one scenario and plain in
 * another. The run supplies one value per name, so honouring both would
 * render a credential into the plain scenario's own text.
 */
function assertNoSecretConflict({
  secretNames,
  plainNames,
}: {
  secretNames: Set<string>;
  plainNames: Set<string>;
}): void {
  const conflicting = [...secretNames].filter((name) => plainNames.has(name));
  if (conflicting.length === 0) return;
  throw new ScenarioSecretParameterConflictError({ names: conflicting });
}

/**
 * Refuses the run when a declared secret has no text value; secrets have no
 * default to fall back to. An empty string is refused too — the dialog
 * can't send one, but a direct API caller can, as a zero-length credential.
 */
function assertEverySecretHasAValue({
  secretNames,
  values,
}: {
  secretNames: Set<string>;
  values?: RunParameterValues;
}): void {
  const missing = [...secretNames].filter((name) => {
    const value = values?.[name];
    return typeof value !== "string" || value.length === 0;
  });
  if (missing.length === 0) return;
  throw new ScenarioSecretParameterMissingError({ names: missing });
}

/**
 * Refuses the run when a fixture's `$ref` points at no entity before it. Read on merged values,
 * so a supplied fixture may link to one the scenario's defaults declare earlier.
 */
function assertFixtureReferencesResolve(parameters: RunParameterValues): void {
  const unresolvable = findUnresolvableFixtureReference(parameters);
  if (unresolvable) throw new ScenarioParameterFixtureInvalidError(unresolvable);
}

/**
 * Fills each fixture the target declares a type for from that type's schema defaults, in place,
 * and refuses the run at the first path that breaks it. An absent fixture stays absent, and a
 * name only the scenario declares passes untouched.
 */
function fillDeclaredFixtures({
  parameters,
  fixtureTypes,
  targetLabel,
}: {
  parameters: RunParameterValues;
  fixtureTypes: readonly ConnectorFixtureType[];
  targetLabel?: string;
}): void {
  for (const type of fixtureTypes) {
    const value = parameters[type.name];
    if (value === undefined) continue;
    const filled = fillFixture({ value, type });
    if (!filled.ok) throw fillRefusal({ name: type.name, refused: filled, targetLabel });
    // fillFixture only adds schema defaults to an entity object or a list of them.
    parameters[type.name] = filled.value as FixtureValue;
  }
}

/**
 * Refuses a scenario whose fixture defaults no connector declaring the name accepts, when it is
 * saved. A fixture passes if any connector declaring that name accepts it; one no connector
 * declares meets only the checks every run applies.
 */
export function assertScenarioFixturesFitDeclaredTypes({
  parameters,
  connectors,
}: {
  parameters: readonly ScenarioParameterDefinition[];
  connectors: readonly { label: string; fixtureTypes: readonly ConnectorFixtureType[] }[];
}): void {
  for (const { name, defaultValue } of parameters) {
    if (defaultValue === undefined || !isFixtureValue(defaultValue)) continue;
    const declaring = connectors.flatMap(({ label, fixtureTypes }) =>
      fixtureTypes.filter((type) => type.name === name).map((type) => ({ label, type })),
    );
    const results = declaring.map(({ label, type }) => ({
      label,
      filled: fillFixture({ value: defaultValue, type }),
    }));
    if (results.length === 0 || results.some(({ filled }) => filled.ok)) continue;
    const [first] = results;
    if (first && !first.filled.ok) {
      throw fillRefusal({ name, refused: first.filled, targetLabel: first.label });
    }
  }
}

/** The error a refused fill gives: too large past the byte budget, else the schema's refusal. */
function fillRefusal({
  name,
  refused,
  targetLabel,
}: {
  name: string;
  refused: Exclude<FillFixtureResult, { ok: true }>;
  targetLabel?: string | undefined;
}): ScenarioParameterValuesTooLargeError | ScenarioParameterFixtureSchemaError {
  if (refused.tooLarge) {
    return new ScenarioParameterValuesTooLargeError({
      bytes: refused.bytes,
      limit: MAX_RUN_PARAMETER_BYTES,
    });
  }
  const { path, reason } = refused;
  return new ScenarioParameterFixtureSchemaError({
    name,
    path,
    reason,
    ...(targetLabel ? { targetLabel } : {}),
  });
}

/**
 * Refuses the run when the merged values pass the byte cap. The schema caps only what a caller
 * sends; a scenario's own defaults count too, and the runner would refuse every run of them.
 */
function assertValuesFitTheCap(parameters: RunParameterValues): void {
  const bytes = runParameterBytes(parameters);
  if (bytes <= MAX_RUN_PARAMETER_BYTES) return;
  throw new ScenarioParameterValuesTooLargeError({ bytes, limit: MAX_RUN_PARAMETER_BYTES });
}

/**
 * Refuses a scenario whose own defaults pass the byte cap when it is saved, with the error a run
 * of it would meet: every run that does not replace those defaults would be refused.
 */
export function assertScenarioDefaultsFitTheCap(
  definitions: readonly ScenarioParameterDefinition[],
): void {
  assertValuesFitTheCap(mergeRunParameters({ definitions }));
}

/** Refuses run when scenario text cannot render against resolved values;
 * catches secrets referenced in text as dedicated error.
 */
async function assertScenarioTextRenders({
  scenario,
  situation,
  parameters,
  declaredNames,
  secretNames,
}: {
  scenario: ScenarioRunConfig;
  /** The situation with its inline declarations already read out. */
  situation: string;
  parameters: RunParameterValues;
  declaredNames: string[];
  secretNames: Set<string>;
}): Promise<void> {
  const rendered = await renderScenarioContent({
    situation,
    criteria: scenario.criteria,
    parameters,
    declaredNames,
  });
  if (rendered.ok) return;
  if (rendered.reason === "missing_parameters") {
    const readSecrets = rendered.names.filter((name) => secretNames.has(name));
    if (readSecrets.length > 0) {
      throw new ScenarioSecretParameterInTextError({
        names: readSecrets,
        field: rendered.field,
      });
    }
    throw new ScenarioParameterMissingError({
      names: rendered.names,
      field: rendered.field,
    });
  }
  throw new ScenarioParameterTemplateInvalidError({ field: rendered.field });
}

/** The values this scenario's own secret declarations resolved. */
function secretValuesFor({
  definitions,
  values,
}: {
  definitions: readonly ScenarioParameterDefinition[];
  values?: RunParameterValues;
}): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const definition of definitions) {
    const value = values?.[definition.name];
    if (typeof value === "string") resolved[definition.name] = value;
  }
  return resolved;
}

/** Merges supplied values over declared defaults, separates secrets, and
 * validates all parameters for each scenario.
 */
export async function resolveRunParameters({
  scenarios,
  targetDefinitions = [],
  targetFixtureTypes = [],
  targetLabel,
  values,
}: {
  scenarios: readonly ScenarioRunConfig[];
  /**
   * The parameters the run's target declares on its own, a connected
   * agent's function parameters. Read after each scenario's own declarations,
   * so a scenario default wins. Never secret; secrets stay scenario-level.
   */
  targetDefinitions?: readonly ScenarioParameterDefinition[];
  /**
   * The fixture types a connector target declares. Their names count as declared and come
   * first, in the order declared, which is the order setup creates them in.
   */
  targetFixtureTypes?: readonly ConnectorFixtureType[];
  /** What the target is called, for a refusal that names it. */
  targetLabel?: string;
  values?: RunParameterValues;
}): Promise<Map<string, ResolvedScenarioParameters>> {
  const fixtureDefinitions: ScenarioParameterDefinition[] = targetFixtureTypes.map(({ name }) => ({
    name,
  }));
  const targetPlain = [
    ...fixtureDefinitions,
    ...targetDefinitions.filter((definition) => definition.secret !== true),
  ];
  const definitionsByScenarioId = new Map(
    scenarios.map((scenario) => {
      const declared = declaredScenarioParameters({
        parameters: scenario.parameters,
        situation: scenario.situation,
      });
      const own = partitionParameterDefinitions(declared.definitions);
      // The agent's definitions sit before the scenario's own, and a later
      // default overwrites an earlier one in the merge, so the scenario's
      // own default is the one the run reads.
      return [
        scenario.id,
        {
          plain: [...targetPlain, ...own.plain],
          secret: own.secret,
          own: [...own.plain, ...own.secret],
          situation: declared.situation,
        },
      ];
    }),
  );

  const secretNames = new Set<string>();
  const plainNames = new Set<string>();
  const allDefinitions: ScenarioParameterDefinition[] = [];
  for (const { plain, secret, own } of definitionsByScenarioId.values()) {
    for (const definition of plain) plainNames.add(definition.name);
    for (const definition of secret) secretNames.add(definition.name);
    allDefinitions.push(...own);
  }
  for (const definition of targetPlain) plainNames.add(definition.name);
  const declaredNames = new Set([...plainNames, ...secretNames]);

  assertEveryNameIsDeclared({ declaredNames, values, targetLabel });
  assertEveryValueIsAnOption({
    definitions: [...allDefinitions, ...targetPlain],
    values,
  });
  assertNoSecretConflict({ secretNames, plainNames });
  assertEverySecretHasAValue({ secretNames, values });

  // The plain merge below never sees a secret value, so nothing downstream of
  // it, the scenario text included, can read one.
  const plainValues = withoutParameterNames({ values, names: secretNames });

  const resolved = new Map<string, ResolvedScenarioParameters>();
  for (const scenario of scenarios) {
    const { plain, secret, own, situation } = definitionsByScenarioId.get(scenario.id) ?? {
      plain: [],
      secret: [],
      own: [],
      situation: scenario.situation,
    };
    const parameters = mergeRunParameters({
      definitions: plain,
      values: plainValues,
    });

    assertDefaultsFitTheOtherSource({
      own,
      target: targetPlain,
      parameters,
      supplied: plainValues,
    });

    assertEveryRequiredHasAValue({ definitions: plain, parameters });

    fillDeclaredFixtures({
      parameters,
      fixtureTypes: targetFixtureTypes,
      ...(targetLabel ? { targetLabel } : {}),
    });
    assertValuesFitTheCap(parameters);
    assertFixtureReferencesResolve(parameters);

    await assertScenarioTextRenders({
      scenario,
      situation,
      parameters,
      declaredNames: [...plain, ...secret].map((definition) => definition.name),
      secretNames,
    });

    resolved.set(scenario.id, {
      parameters,
      secretParameters: secretValuesFor({ definitions: secret, values }),
    });
  }

  return resolved;
}

/**
 * Ciphertext keyed by secret-parameter name. Deliberately not
 * `runParameterValuesSchema`: ciphertext can exceed the source secret's
 * length and is never a regular run parameter.
 */
const runSecretCiphertextSchemaDefinition = z.record(z.string(), z.string());
export interface RunSecretCiphertextSchema extends Named<
  typeof runSecretCiphertextSchemaDefinition
> {}
export const runSecretCiphertextSchema: RunSecretCiphertextSchema =
  runSecretCiphertextSchemaDefinition;

export type RunSecretCiphertext = z.infer<typeof runSecretCiphertextSchema>;
