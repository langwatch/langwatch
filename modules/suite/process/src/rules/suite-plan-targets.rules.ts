import {
  declaredScenarioParameters,
  type RunTargetDeclarations,
} from "@langwatch/scenario-contract";
import {
  declaredDefaults,
  sortSuiteTargets,
  withCanonicalOverrides,
  type SuiteRunPlanInput,
  type SuiteTarget,
} from "@langwatch/suite-contract";

/**
 * A plan's targets with their overrides canonical, so a target spelling out what its run would
 * resolve anyway is stored and run as the plain target.
 * @see specs/scenarios/scenario-run-parameters.feature
 */
export function canonicalPlanTargets({
  scenarioConfigs,
  namedTargets,
  activeTargets,
  targetDeclarations,
  parameters,
}: {
  scenarioConfigs: { parameters: unknown; situation: string }[];
  namedTargets: SuiteTarget[];
  activeTargets: SuiteTarget[];
  targetDeclarations: ReadonlyMap<string, RunTargetDeclarations>;
  /** The run's own values, which a target override would otherwise replace. */
  parameters: SuiteRunPlanInput["parameters"];
}): { targets: SuiteTarget[]; activeTargets: SuiteTarget[] } {
  // An override is dropped only when every scenario resolves the same value without it: the
  // run's own value, else that scenario's default (stored or inline), else the agent's.
  const perScenario = scenarioConfigs.map(
    (scenario) => declaredScenarioParameters(scenario).definitions,
  );
  const resolvedWithout = (target: SuiteTarget) =>
    valuesEveryScenarioAgreesOn(
      (perScenario.length > 0 ? perScenario : [[]]).map(
        (scenarioDefinitions) =>
          new Map([
            ...declaredDefaults([
              ...scenarioDefinitions,
              ...(targetDeclarations.get(target.referenceId)?.targetDefinitions ?? []),
            ]),
            ...Object.entries(parameters ?? {}),
          ]),
      ),
    );
  const canonical = (targets: readonly SuiteTarget[]) =>
    sortSuiteTargets(
      targets.flatMap((target) =>
        withCanonicalOverrides({ targets: [target], defaults: resolvedWithout(target) }),
      ),
    );

  return { targets: canonical(namedTargets), activeTargets: canonical(activeTargets) };
}

/** The values every scenario resolves alike; a name they resolve differently is left out. */
function valuesEveryScenarioAgreesOn<Value>(
  resolved: readonly ReadonlyMap<string, Value>[],
): Map<string, Value> {
  const [first, ...rest] = resolved;
  return new Map(
    [...(first ?? [])].filter(([name, value]) => rest.every((other) => other.get(name) === value)),
  );
}
