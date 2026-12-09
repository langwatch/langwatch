/**
 * The state and the writes of the scenario editor.
 * @see specs/features/agent-testing/cases-table.feature
 * @see specs/scenarios/scenario-versioning.feature
 */

import { describeError, showErrorToast } from "@langwatch/browser-host/errors";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { scenarioClient } from "@langwatch/scenario-client";
import {
  DEFAULT_CALLER_VOICE,
  type CallerVoiceConfig,
  coerceFieldValue,
  type InlineDeclaration,
  inlineDeclarationsOf,
  parseCallerVoiceConfig,
  parseScenarioFieldValues,
  parseScenarioParameterDefinitions,
  type ScenarioFieldValues,
  type ScenarioParameterDefinition,
  type SuiteFieldDefinition,
  type RedTeamConfig,
} from "@langwatch/scenario-contract";
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAgents } from "../../../../behavior/agents/use-agents.ts";
import { api, type Scenario } from "../../../../behavior/scenario-api.ts";
import { useScenario } from "../../../../behavior/scenarios/use-scenario.ts";
import {
  type DeclaredFixtureType,
  declaredFixtureTypesOf,
  definitionsFromDraft,
  draftFromDefinitions,
  draftFromJson,
  draftProblems,
  type ParameterDraftProblem,
  type ScenarioParameterDraft,
} from "../../../../model/agent-testing/cases/scenario-parameter-draft.ts";
import type { TestSuiteEntry } from "../../../../model/agent-testing/cases/test-cases.ts";
import {
  EMPTY_JUDGE_TRACE_WAIT_INPUT,
  type JudgeTraceWaitInput,
  judgeTraceWaitInputOf,
  judgeTraceWaitMsOf,
  judgeTraceWaitProblemOf,
} from "../../../../model/judge-trace-wait.ts";
import { type CaseCustomizeBlocks, useCaseCustomizeBlocks } from "./use-case-customize-blocks.ts";

/** What a person types into the editor. */
export type CaseDraft = {
  title: string;
  situation: string;
  /** One criterion per line, as the judge reads them. */
  criteria: string;
  labels: string[];
  /** The declared parameters, a row each: a scalar or a fixture. Secrets stay on the scenario. */
  parameters: ScenarioParameterDraft;
  /** The parameters as one JSON object, as typed, while they are viewed that way. */
  parametersJson: string | null;
  /**
   * The values of the suite's fields, keyed by identifier, as typed. A value
   * for a field the suite no longer declares stays until it is removed.
   */
  fields: ScenarioFieldValues;
  testSuiteId: string | null;
  simulatorModel: string | null;
  judgeModel: string | null;
  /** How long the judge waits for the agent's trace, in seconds as typed. */
  traceWait: JudgeTraceWaitInput;
  maxTurns: number | null;
  minTurns: number | null;
  /** The simulated caller's voice for a voice target. Null follows the
   *  project default, the way an unset scenario does. */
  callerVoice: CallerVoiceConfig | null;
};

const EMPTY_DRAFT: CaseDraft = {
  title: "",
  situation: "",
  criteria: "",
  labels: [],
  parameters: [],
  parametersJson: null,
  fields: {},
  testSuiteId: null,
  simulatorModel: null,
  judgeModel: null,
  traceWait: EMPTY_JUDGE_TRACE_WAIT_INPUT,
  maxTurns: null,
  minTurns: null,
  callerVoice: null,
};

/**
 * What a stored `callerVoice` column reads as in the draft: `null` when the
 * scenario never customized it (absent, or parsed back to exactly the
 * defaults), otherwise the config to seed the block with open.
 */
export function callerVoiceFromScenario(raw: unknown): CallerVoiceConfig | null {
  if (raw === null || raw === undefined) return null;
  const parsed = parseCallerVoiceConfig(raw);
  const isDefault =
    parsed.voiceModel === DEFAULT_CALLER_VOICE.voiceModel &&
    parsed.interruptProbability === DEFAULT_CALLER_VOICE.interruptProbability &&
    parsed.effects === DEFAULT_CALLER_VOICE.effects;
  return isDefault ? null : parsed;
}

/** What a stored scenario reads as in the editor. */
function draftFromScenario(scenario: Scenario): CaseDraft {
  return {
    title: scenario.name,
    situation: scenario.situation,
    criteria: scenario.criteria.join("\n"),
    labels: scenario.labels,
    parameters: draftFromDefinitions(parseScenarioParameterDefinitions(scenario.parameters)),
    parametersJson: null,
    fields: parseScenarioFieldValues(scenario.fields),
    testSuiteId: scenario.testSuiteId,
    simulatorModel: scenario.simulatorModel,
    judgeModel: scenario.judgeModel,
    traceWait: judgeTraceWaitInputOf(scenario),
    maxTurns: scenario.maxTurns,
    minTurns: scenario.minTurns,
    callerVoice: callerVoiceFromScenario(scenario.callerVoice),
  };
}

/** The criteria a draft holds, blank lines dropped. */
export function criteriaOf(draft: CaseDraft): string[] {
  return draft.criteria
    .split("\n")
    .map((criterion) => criterion.trim())
    .filter(Boolean);
}

/**
 * The values the save sends: each declared field read as its own type, with
 * blanks dropped, and every value of a field the suite no longer declares
 * left as it is, so the server can refuse it by name.
 */
export function fieldValuesForSave({
  values,
  definitions,
}: {
  values: ScenarioFieldValues;
  definitions: readonly SuiteFieldDefinition[];
}): ScenarioFieldValues {
  const declared = new Set(definitions.map((field) => field.identifier));
  const saved: ScenarioFieldValues = {};
  for (const definition of definitions) {
    const value = coerceFieldValue({
      definition,
      raw: values[definition.identifier],
    });
    if (value !== undefined) saved[definition.identifier] = value;
  }
  for (const [identifier, value] of Object.entries(values)) {
    if (!declared.has(identifier)) saved[identifier] = value;
  }
  return saved;
}

/** The values of fields the suite does not declare, keyed by identifier. */
export function strayFieldValues({
  values,
  definitions,
}: {
  values: ScenarioFieldValues;
  definitions: readonly SuiteFieldDefinition[];
}): ScenarioFieldValues {
  const declared = new Set(definitions.map((field) => field.identifier));
  return Object.fromEntries(
    Object.entries(values).filter(([identifier]) => !declared.has(identifier)),
  );
}

export type CaseEditorState = {
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  /** The fields the suite of the draft declares, one control each. */
  fieldDefinitions: SuiteFieldDefinition[];
  /** What the server refused about the field values, if anything. */
  fieldsError: string | null;
  /** True while the stored scenario is being read. */
  isLoading: boolean;
  isSaving: boolean;
  /** The version of the scenario this draft was read from. */
  version: number | null;
  /** Set when somebody else saved a newer version while this one was open. */
  staleVersion: number | null;
  reloadStale: () => void;
  /** Says what a save would refuse, or nothing when the draft is complete. */
  problem: string | null;
  save: (options: { shouldRunAfterSave: boolean }) => void;
  /** The optional blocks the chips of the dialog open. */
  customize: CaseCustomizeBlocks;
  /** The `{ name: value }` declarations of the situation, as a run reads them. */
  inlineDeclarations: InlineDeclaration[];
  /** The attack a red team scenario runs, or null for a standard one. */
  redTeam: RedTeamConfig | null;
  /** What a save would refuse about the parameters, per row, and what the server refused. */
  parameterProblems: ParameterDraftProblem[];
  /** Why the JSON view cannot go back to rows, while it is open. */
  parametersJsonProblem: string | undefined;
  /** The fixture types the project's connectors declare, which "+ Fixture" offers. */
  fixtureTypes: DeclaredFixtureType[];
  /** What the stored scenario declares, for the type each scalar is read as. */
  existingParameters: ScenarioParameterDefinition[];
};

/** A fixture the server refused, by name; it stays on its row until the parameters change. */
type ParameterRefusal = { name: string; path: string; message: string };

/**
 * The draft the dialog holds. It is seeded once per scenario the dialog opens on, so a
 * background refetch cannot overwrite what somebody is typing, and the version it was
 * seeded from travels with it so a save cannot refer to a newer one.
 */
function useCaseDraft({
  open,
  scenarioId,
  testSuiteId,
  scenario,
}: {
  open: boolean;
  scenarioId: string | null;
  testSuiteId: string | null;
  scenario: Scenario | undefined;
}) {
  const [draft, setDraftState] = useState<CaseDraft>(EMPTY_DRAFT);
  const [version, setVersion] = useState<number | null>(null);
  // Rises on every seeding, so what follows the draft knows it was replaced
  // even when the scenario reads at the version it read before.
  const [seedCount, setSeedCount] = useState(0);

  const seed = open ? (scenarioId ?? "new") : null;
  const seededFrom = useMemo(
    () => (scenarioId && scenario?.id === scenarioId ? scenario : null),
    [scenarioId, scenario],
  );

  const seedFrom = useCallback((stored: Scenario) => {
    setDraftState(draftFromScenario(stored));
    setVersion(stored.version);
    setSeedCount((count) => count + 1);
  }, []);

  useEffect(() => {
    if (!open) return;
    if (!scenarioId) {
      setDraftState({ ...EMPTY_DRAFT, testSuiteId });
      setVersion(null);
      setSeedCount((count) => count + 1);
      return;
    }
    if (seededFrom) seedFrom(seededFrom);
    // The draft follows the scenario the dialog opened on, not every answer of a
    // refetch, so `seed` is what re-seeds it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, seededFrom?.id, testSuiteId]);

  const setDraft = useCallback(
    (update: Partial<CaseDraft>) => setDraftState((current) => ({ ...current, ...update })),
    [],
  );

  return { draft, setDraft, version, seedCount, seedFrom };
}

/** The two writes the dialog makes, and the one refusal it can name. */
function useCaseWrites({
  projectId,
  onSaved,
  runAfterSave,
}: {
  projectId: string;
  onSaved: (saved: Scenario, options: { shouldRunAfterSave: boolean }) => void;
  runAfterSave: MutableRefObject<boolean>;
}) {
  const utils = api.useUtils();
  const scenarioUtils = scenarioClient.useUtils();
  const [staleVersion, setStaleVersion] = useState<number | null>(null);
  const [fieldsError, setFieldsError] = useState<string | null>(null);
  const [parameterRefusal, setParameterRefusal] = useState<ParameterRefusal | null>(null);

  /** A refusal about the field values or a fixture reads where it belongs; anything else toasts. */
  const surfaceError = useCallback((error: unknown, fallbackTitle: string) => {
    const handled = readHandledError(error);
    if (
      handled?.code === "scenario_field_unknown" ||
      handled?.code === "scenario_field_type_invalid"
    ) {
      setFieldsError(describeError({ error }));
      return;
    }
    if (handled?.code === "scenario_parameter_fixture_schema_invalid") {
      const { name, path, reason } = handled.meta;
      if (typeof name === "string" && typeof path === "string" && typeof reason === "string") {
        setParameterRefusal({ name, path, message: `${path} ${reason}` });
        return;
      }
    }
    showErrorToast({ error, fallbackTitle });
  }, []);

  const invalidate = useCallback(() => {
    void scenarioUtils.scenarios.getAll.invalidate({ projectId });
    void utils.suites.testSuites.getAll.invalidate({ projectId });
  }, [utils, scenarioUtils.scenarios.getAll, projectId]);

  const createMutation = scenarioClient.scenarios.create.useMutation({
    onSuccess: (saved) => {
      invalidate();
      onSaved(saved, { shouldRunAfterSave: runAfterSave.current });
    },
    onError: (error) => surfaceError(error, "Couldn't create the scenario"),
  });

  const updateMutation = scenarioClient.scenarios.update.useMutation({
    onSuccess: (saved) => {
      invalidate();
      scenarioUtils.scenarios.getById.setData({ projectId, id: saved.id }, saved);
      void scenarioUtils.scenarios.getById.invalidate({ projectId, id: saved.id });
      onSaved(saved, { shouldRunAfterSave: runAfterSave.current });
    },
    onError: (error) => {
      const handled = readHandledError(error);
      if (handled?.code === "scenario_stale_version") {
        const current = handled.meta.currentVersion;
        setStaleVersion(typeof current === "number" ? current : 0);
        return;
      }
      surfaceError(error, "Couldn't save the scenario");
    },
  });

  return {
    createMutation,
    updateMutation,
    staleVersion,
    setStaleVersion,
    fieldsError,
    setFieldsError,
    parameterRefusal,
    setParameterRefusal,
  };
}

type SavePayload = ReturnType<typeof savePayload>;

/** What one save sends, out of the draft and the stored parameter types. */
function savePayload({
  projectId,
  draft,
  existingParameters,
  fieldDefinitions,
}: {
  projectId: string;
  draft: CaseDraft;
  existingParameters: ScenarioParameterDefinition[];
  fieldDefinitions: SuiteFieldDefinition[];
}) {
  return {
    projectId,
    name: draft.title.trim(),
    situation: draft.situation.trim(),
    criteria: criteriaOf(draft),
    labels: draft.labels,
    parameters: definitionsFromDraft({
      draft: draft.parameters,
      existing: existingParameters,
    }),
    fields: fieldValuesForSave({
      values: draft.fields,
      definitions: fieldDefinitions,
    }),
    testSuiteId: draft.testSuiteId,
    simulatorModel: draft.simulatorModel,
    judgeModel: draft.judgeModel,
    ...judgeTraceWaitMsOf(draft.traceWait),
    maxTurns: draft.maxTurns,
    minTurns: draft.minTurns,
    // The column is not nullable, so the removed block sends the default
    // config back — that is what the router reads as "clear" (see
    // scenario-crud.router.ts).
    callerVoice: draft.callerVoice ?? DEFAULT_CALLER_VOICE,
  };
}

/** Says what a save would refuse, or nothing when the draft is complete. */
function useCaseProblem({
  draft,
  inlineDeclarations,
  parameterProblem,
}: {
  draft: CaseDraft;
  inlineDeclarations: InlineDeclaration[];
  /** The first thing wrong with the parameters, read under its row. */
  parameterProblem: string | undefined;
}): string | null {
  return useMemo(() => {
    if (!draft.title.trim()) return "A scenario needs a title.";
    if (criteriaOf(draft).length === 0) return "A scenario needs at least one criterion.";
    return (
      secretInSituationProblem(inlineDeclarations) ??
      parameterProblem ??
      judgeTraceWaitProblemOf(draft.traceWait)
    );
  }, [draft, inlineDeclarations, parameterProblem]);
}

/** A server refusal on the row of the fixture it names, while that row is still there. */
function refusalProblems({
  refusal,
  draft,
}: {
  refusal: ParameterRefusal | null;
  draft: ScenarioParameterDraft;
}): ParameterDraftProblem[] {
  if (!refusal) return [];
  const row = draft.findIndex((entry) => entry.name.trim() === refusal.name);
  if (row === -1) return [];
  return [{ row, path: refusal.path, message: refusal.message }];
}

/** Why the JSON view cannot go back to rows, or nothing while it is closed or reads cleanly. */
function parametersJsonProblemOf(json: string | null): string | undefined {
  if (json === null) return undefined;
  const read = draftFromJson(json);
  return read.ok ? undefined : read.message;
}

/** What declaring a stored secret inline reads as; a run of it is refused. */
export const SECRET_IN_SITUATION_MESSAGE = "A secret cannot be declared in the situation";

/** Names the secrets the situation declares, which a run would refuse. */
export function secretInSituationProblem(
  inlineDeclarations: readonly InlineDeclaration[],
): string | undefined {
  const names = new Set(
    inlineDeclarations
      .filter((declaration) => declaration.status.kind === "secret")
      .map((declaration) => declaration.name),
  );
  if (names.size === 0) return void 0;
  return `${SECRET_IN_SITUATION_MESSAGE}: ${[...names].join(", ")}`;
}

/** Sends the draft: an update when it came from a stored scenario, else a create. */
function useCaseSave({
  problem,
  projectId,
  draft,
  existingParameters,
  fieldDefinitions,
  scenarioId,
  version,
  runAfterSave,
  createMutation,
  updateMutation,
}: {
  problem: string | null;
  projectId: string;
  draft: CaseDraft;
  existingParameters: ScenarioParameterDefinition[];
  fieldDefinitions: SuiteFieldDefinition[];
  scenarioId: string | null;
  version: number | null;
  runAfterSave: MutableRefObject<boolean>;
  createMutation: { mutate: (input: SavePayload) => void };
  updateMutation: {
    mutate: (input: SavePayload & { id: string; expectedVersion: number }) => void;
  };
}) {
  return useCallback(
    ({ shouldRunAfterSave }: { shouldRunAfterSave: boolean }) => {
      if (problem) return;
      runAfterSave.current = shouldRunAfterSave;
      const payload = savePayload({
        projectId,
        draft,
        existingParameters,
        fieldDefinitions,
      });

      if (scenarioId && version !== null) {
        updateMutation.mutate({
          ...payload,
          id: scenarioId,
          expectedVersion: version,
        });
        return;
      }
      createMutation.mutate(payload);
    },
    [
      problem,
      projectId,
      draft,
      existingParameters,
      fieldDefinitions,
      scenarioId,
      version,
      runAfterSave,
      updateMutation,
      createMutation,
    ],
  );
}

/** The stored scenario the dialog reads, when it opens on one. */
function useCaseScenarioQuery({
  open,
  projectId,
  scenarioId,
}: {
  open: boolean;
  projectId: string;
  scenarioId: string | null;
}) {
  const {
    data: scenario,
    isLoading: isScenarioLoading,
    refetch,
  } = useScenario({
    projectId,
    id: scenarioId ?? undefined,
    enabled: open,
  });
  return { scenario, isScenarioLoading, refetchScenario: refetch };
}

/** Clears the stale-version and field refusals each time the dialog opens on a scenario. */
function useCaseErrorReset({
  open,
  scenarioId,
  setStaleVersion,
  setFieldsError,
  setParameterRefusal,
}: {
  open: boolean;
  scenarioId: string | null;
  setStaleVersion: (value: number | null) => void;
  setFieldsError: (value: string | null) => void;
  setParameterRefusal: (value: ParameterRefusal | null) => void;
}) {
  useEffect(() => {
    if (open) {
      setStaleVersion(null);
      setFieldsError(null);
      setParameterRefusal(null);
    }
  }, [open, scenarioId, setStaleVersion, setFieldsError, setParameterRefusal]);
}

/**
 * The fields of the draft's suite, and the parameter types already stored.
 * The fields follow the suite the draft is filed in, so moving the scenario
 * to another suite asks for that suite's fields.
 */
function useCaseDerived({
  suites,
  draft,
  scenario,
  fixtureTypes,
  parameterRefusal,
}: {
  suites: TestSuiteEntry[];
  draft: CaseDraft;
  scenario: Scenario | undefined;
  fixtureTypes: readonly DeclaredFixtureType[];
  parameterRefusal: ParameterRefusal | null;
}) {
  const fieldDefinitions = useMemo(
    () => suites.find((suite) => suite.id === draft.testSuiteId)?.fields ?? [],
    [suites, draft.testSuiteId],
  );
  const existingParameters: ScenarioParameterDefinition[] = useMemo(
    () => parseScenarioParameterDefinitions(scenario?.parameters),
    [scenario?.parameters],
  );
  const inlineDeclarations = useMemo(
    () =>
      inlineDeclarationsOf({
        text: draft.situation,
        parameters: definitionsFromDraft({
          draft: draft.parameters,
          existing: existingParameters,
        }),
      }),
    [draft.situation, draft.parameters, existingParameters],
  );
  const parameterProblems = [
    ...draftProblems({
      draft: draft.parameters,
      fixtureTypes: fixtureTypes.map(({ type }) => type),
    }),
    ...refusalProblems({ refusal: parameterRefusal, draft: draft.parameters }),
  ];
  const parametersJsonProblem = parametersJsonProblemOf(draft.parametersJson);
  const problem = useCaseProblem({
    draft,
    inlineDeclarations,
    parameterProblem: parametersJsonProblem ?? parameterProblems[0]?.message,
  });
  return {
    fieldDefinitions,
    existingParameters,
    inlineDeclarations,
    problem,
    parameterProblems,
    parametersJsonProblem,
  };
}

/** Rereads the scenario, seeds the draft from it, and clears the stale flag. */
function useCaseReload<T extends { data: Scenario | undefined }>({
  refetchScenario,
  seedFrom,
  setStaleVersion,
}: {
  refetchScenario: () => Promise<T>;
  seedFrom: (stored: Scenario) => void;
  setStaleVersion: (value: number | null) => void;
}) {
  return useCallback(() => {
    void (async () => {
      const reread = await refetchScenario();
      if (reread.data) seedFrom(reread.data);
      setStaleVersion(null);
    })();
  }, [refetchScenario, seedFrom, setStaleVersion]);
}

export function useCaseEditor({
  open,
  projectId,
  scenarioId,
  testSuiteId,
  suites,
  onSaved,
}: {
  open: boolean;
  projectId: string;
  /** The scenario being edited, or nothing for a new one. */
  scenarioId: string | null;
  /** The suite a new scenario starts in. */
  testSuiteId: string | null;
  /** The test suites of the project, for the fields the draft's suite declares. */
  suites: TestSuiteEntry[];
  onSaved: (saved: Scenario, options: { shouldRunAfterSave: boolean }) => void;
}): CaseEditorState {
  // Which button started the save. The answer of the mutation is read by a
  // callback built on an earlier render, so this cannot be state.
  const runAfterSave = useRef(false);

  const { scenario, isScenarioLoading, refetchScenario } = useCaseScenarioQuery({
    open,
    projectId,
    scenarioId,
  });

  const {
    draft,
    setDraft: setDraftState,
    version,
    seedCount,
    seedFrom,
  } = useCaseDraft({
    open,
    scenarioId,
    testSuiteId,
    scenario,
  });

  const { data: agents } = useAgents({ projectId, enabled: open });
  const fixtureTypes = declaredFixtureTypesOf(agents ?? []);

  const {
    createMutation,
    updateMutation,
    staleVersion,
    setStaleVersion,
    fieldsError,
    setFieldsError,
    parameterRefusal,
    setParameterRefusal,
  } = useCaseWrites({ projectId, onSaved, runAfterSave });

  // An edit of the parameters answers the server's refusal of them, so it stops being shown.
  const setDraft = (update: Partial<CaseDraft>) => {
    if (update.parameters !== undefined) setParameterRefusal(null);
    setDraftState(update);
  };

  const {
    fieldDefinitions,
    existingParameters,
    inlineDeclarations,
    problem,
    parameterProblems,
    parametersJsonProblem,
  } = useCaseDerived({ suites, draft, scenario, fixtureTypes, parameterRefusal });

  const customize = useCaseCustomizeBlocks({
    seedCount,
    draft,
    setDraft,
    hasInlineParameters: inlineDeclarations.length > 0,
  });

  useCaseErrorReset({ open, scenarioId, setStaleVersion, setFieldsError, setParameterRefusal });

  const save = useCaseSave({
    problem,
    projectId,
    draft,
    existingParameters,
    fieldDefinitions,
    scenarioId,
    version,
    runAfterSave,
    createMutation,
    updateMutation,
  });

  const reloadStale = useCaseReload({
    refetchScenario,
    seedFrom,
    setStaleVersion,
  });

  return {
    draft,
    setDraft,
    fieldDefinitions,
    fieldsError,
    isLoading: open && !!scenarioId && (isScenarioLoading || !scenario),
    isSaving: createMutation.isPending || updateMutation.isPending,
    version,
    staleVersion,
    reloadStale,
    problem,
    save,
    customize,
    inlineDeclarations,
    redTeam: scenario?.kind === "red_team" ? (scenario.redTeam ?? null) : null,
    parameterProblems,
    parametersJsonProblem,
    fixtureTypes,
    existingParameters,
  };
}
