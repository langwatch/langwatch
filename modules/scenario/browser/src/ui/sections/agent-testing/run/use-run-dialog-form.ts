/**
 * @see specs/features/agent-testing/run-dialog.feature
 * @see specs/features/agent-testing/comparison-mode.feature
 * @see specs/suites/run-notes.feature
 */

import type { Agent as TypedAgent } from "@langwatch/agent-contract";
import { useDrawer } from "@langwatch/browser-host/drawer";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { declaredDefaults } from "@langwatch/suite-contract";
import { useCallback, useMemo, useRef, useState } from "react";

import { useAgents } from "../../../../behavior/agents/use-agents.ts";
import { useSession } from "../../../../behavior/auth-session.ts";
import { useAllPromptsForProject } from "../../../../behavior/prompts/use-all-prompts-for-project.ts";
import { useFilteredAgents } from "../../../../behavior/scenarios/use-filtered-scenario-targets.ts";
import { useScenarios } from "../../../../behavior/scenarios/use-scenarios.ts";
import {
  type DeclaredParameter,
  type ParameterDeclaringScenario,
  unionParameterDefinitions,
} from "../../../../behavior/suites/use-run-suite.ts";
import { useTestSuites } from "../../../../behavior/suites/use-test-suites.ts";
import {
  formatParameterLine,
  formatStoredParameterLine,
  lineWithMissingDefaults,
  toLineRunParameters,
} from "../../../../model/agent-testing/run/parameter-line.ts";
import {
  canCollapseRows,
  lineFromRows,
  missingSecretRowNames,
  type ParameterRow,
  rowsFromLine,
  storableSecretRowNames,
  toRowsRunParameters,
  toStorableRowParameters,
} from "../../../../model/agent-testing/run/parameter-rows.ts";
import type { TargetValue } from "../../../../model/scenario-target.ts";
import type { CustomizeChip } from "../../../elements/agent-testing/shared/customize-chips.tsx";
import {
  type CompareRow,
  compareRowParameters,
  type ParameterDefaults,
} from "../run-compare/compare-rows.ts";
import { useCompareRows } from "../run-compare/use-compare-rows.ts";
import { useRunEvaluators } from "../run-evaluators/use-run-evaluators.ts";
import type { ParameterFieldError } from "../run-parameters/parameter-suggestions.ts";
import {
  lineWithoutUndeclared,
  undeclaredNamesOnLine,
  undeclaredNamesOnRows,
  undeclaredParameterMessage,
} from "../run-parameters/undeclared-parameters.ts";
import { applyConfigurationTo } from "./apply-configuration.ts";
import type { PromptEntry } from "./prompt-picker.tsx";
import { normaliseRunScope, type RunScope } from "./run-configuration.ts";
import type { RunDialogMode, RunDialogSubject, RunTarget } from "./run-dialog-types.ts";
import { type ScopeScenario, scenariosInScope } from "./run-scope-section.tsx";
import type { RunDialogAgent } from "./run-target-picker.tsx";
import { useRunConfigurationHistory } from "./use-run-configuration-history.ts";
import { useRunHistorySeed } from "./use-run-history-seed.ts";
import { buildTargetLabels, scopeLabelOf, useRunName } from "./use-run-name.ts";
import { type RunPlanFields, useRunPlanFields } from "./use-run-plan-fields.ts";

/** One key per subject the dialog can be open on, "closed" when it is not. */
export function subjectKeyOf(subject: RunDialogSubject | null): string {
  if (!subject) return "closed";
  if (subject.kind === "plan") return "plan";
  if (subject.kind === "all") return "all";
  if (subject.kind === "suite") return `suite:${subject.suiteId}`;
  return `case:${subject.scenarioId}`;
}

/** The scenarios a run of this subject covers. */
function scenarioIdsOfSubject(
  subject: RunDialogSubject | null,
  allScenarios: readonly { id: string }[],
): string[] {
  if (!subject) return [];
  if (subject.kind === "case") return [subject.scenarioId];
  if (subject.kind === "suite") return subject.scenarioIds;
  return allScenarios.map((scenario) => scenario.id);
}

/** The scenarios in the dialog's scope, which only New run plan can narrow. */
function scopedScenarioIds({
  subject,
  scope,
  scenarios,
  allScenarios,
}: {
  subject: RunDialogSubject | null;
  scope: RunScope;
  scenarios: readonly ScopeScenario[];
  allScenarios: readonly { id: string }[];
}): string[] {
  if (subject?.kind === "plan") {
    return scenariosInScope({ scope, scenarios });
  }
  return scenarioIdsOfSubject(subject, allScenarios);
}

/**
 * The parameter overrides the subject remembers, as the line the dialog
 * opens on. Nothing remembered means the parameter block stays folded away.
 */
function rememberedParameterLine(subject: RunDialogSubject | null): string {
  if (subject?.kind !== "suite") return "";
  const values = subject.persistedTarget?.runParameters;
  if (!values || Object.keys(values).length === 0) return "";
  return formatStoredParameterLine(values);
}

/**
 * The secret rows the subject remembers, by name and with no value.
 */
function rememberedSecretRows(subject: RunDialogSubject | null): ParameterRow[] {
  if (subject?.kind !== "suite") return [];
  const names = subject.persistedTarget?.runSecretParameterNames ?? [];
  return names.map((name) => ({ name, value: "", secret: true }));
}

/** The parameter block as the subject remembers it, block by block. */
function rememberedParameters(subject: RunDialogSubject | null) {
  const line = rememberedParameterLine(subject);
  const secretRows = rememberedSecretRows(subject);
  const hasSecretRows = secretRows.length > 0;
  return {
    show: line !== "" || hasSecretRows,
    line,
    rowsRequested: hasSecretRows,
    rows: hasSecretRows ? [...rowsFromLine(line), ...secretRows] : null,
  };
}

/** The state of the parameter block: its line, its rows and its secrets. */
function useParameterFieldsState(remembered: ReturnType<typeof rememberedParameters>) {
  const [parameterLine, setHeldParameterLine] = useState(remembered.line);
  // False while the line is the one the dialog wrote itself, from what the
  // subject remembers or from a stored configuration. Only a line the dialog
  // wrote may be shortened when the agent cannot read what is on it.
  const [parameterLineTyped, setParameterLineTyped] = useState(false);
  // The line the parameters chip wrote from the declared defaults; while the line is still that,
  // it follows the defaults of whatever the run declares now. Any other write lets go of it.
  const [defaultsLine, setDefaultsLine] = useState<string | null>(null);
  const setParameterLine = (line: string) => {
    setHeldParameterLine(line);
    setDefaultsLine(null);
  };
  const fillParameterLineWithDefaults = (line: string) => {
    setHeldParameterLine(line);
    setDefaultsLine(line);
    setParameterLineTyped(false);
  };
  // Null while the line is what the block holds: the rows are read off the
  // line until something is typed into one of them.
  const [parameterRows, setParameterRows] = useState<ParameterRow[] | null>(remembered.rows);
  const [rowsRequested, setRowsRequested] = useState(remembered.rowsRequested);
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});

  return {
    parameterLine,
    setParameterLine,
    parameterLineTyped,
    setParameterLineTyped,
    defaultsLine,
    fillParameterLineWithDefaults,
    parameterRows,
    setParameterRows,
    rowsRequested,
    setRowsRequested,
    secretValues,
    setSecretValues,
  };
}

/** The fields of the dialog, opened on the values of the subject it is mounted for. */
function useRunDialogFields(subject: RunDialogSubject | null) {
  const initialTarget = subject?.initialTarget ?? null;
  const remembered = rememberedParameters(subject);
  const [target, setTarget] = useState<TargetValue>(initialTarget);
  const [mode, setMode] = useState<RunDialogMode>(
    initialTarget?.type === "prompt" ? "prompts" : "agents",
  );
  // The note is the one field a run never remembers: it says what this run
  // is for, so it starts empty every time.
  const [showNote, setShowNote] = useState(false);
  const [note, setNote] = useState("");
  const [showParams, setShowParams] = useState(remembered.show);
  const parameterFields = useParameterFieldsState(remembered);
  const [inlineError, setInlineError] = useState<unknown>(null);
  // A refusal that names one parameter reads under the field that holds it.
  const [parameterError, setParameterError] = useState<ParameterFieldError | null>(null);
  const [missingProvider, setMissingProvider] = useState(false);
  const agentTargetBeforePrompt = useRef<TargetValue>(null);

  return {
    target,
    setTarget,
    mode,
    setMode,
    showNote,
    setShowNote,
    note,
    setNote,
    showParams,
    setShowParams,
    ...parameterFields,
    inlineError,
    setInlineError,
    parameterError,
    setParameterError,
    missingProvider,
    setMissingProvider,
    agentTargetBeforePrompt,
  };
}

export type RunDialogFields = ReturnType<typeof useRunDialogFields>;

/** The agents, the published prompts and the scenarios the project holds. */
function useRunDialogChoices(subject: RunDialogSubject | null) {
  const { project } = useOrganizationTeamProject();
  // Who is looking: a development agent of another person is theirs to run.
  const { data: session } = useSession();
  const viewerUserId = session?.user?.id ?? null;
  const projectId = project?.id ?? "";
  const isDialogOpen = !!project && !!subject;

  const { data: agents } = useAgents({ projectId, enabled: isDialogOpen });
  const scenarioAgents = useFilteredAgents({
    agents,
    searchValue: "",
    viewerUserId,
  });
  const { data: prompts } = useAllPromptsForProject();
  const { data: allScenarios } = useScenarios({
    projectId,
    enabled: isDialogOpen,
  });
  // Only the New run plan entry point names test suites, but the run name of
  // every entry point can read one, so the list is read whenever it is open.
  const { data: testSuites } = useTestSuites({
    projectId,
    enabled: isDialogOpen,
  });

  const publishedPrompts: PromptEntry[] = useMemo(
    () =>
      (prompts ?? [])
        .filter((prompt) => prompt.version > 0)
        .map((prompt) => ({
          id: prompt.id,
          handle: prompt.handle,
          version: prompt.version,
        })),
    [prompts],
  );

  const scopeScenarios: ScopeScenario[] = useMemo(
    () =>
      (allScenarios ?? []).map((scenario) => ({
        id: scenario.id,
        name: scenario.name,
        testSuiteId: scenario.testSuiteId ?? null,
        labels: scenario.labels ?? [],
      })),
    [allScenarios],
  );

  return {
    scenarioAgents,
    publishedPrompts,
    allScenarios,
    testSuites: testSuites ?? [],
    scopeScenarios,
    /**
     * Whether the two reads that hold every declaration have answered. Until
     * they do, a name the dialog cannot find is not an unknown name.
     */
    areChoicesLoaded: agents !== undefined && allScenarios !== undefined,
  };
}

/**
 * The declared default of every plain parameter the run can carry.
 */
function useParameterDefaults(definitions: readonly DeclaredParameter[]): ParameterDefaults {
  return useMemo(() => declaredDefaults(definitions), [definitions]);
}

/**
 * The agents the run goes against right now: the one chosen, or the agents
 * of the comparison rows. A prompt declares no parameter and is left out.
 */
function targetAgentIdsOf({
  target,
  compareRows,
}: {
  target: TargetValue;
  compareRows: readonly CompareRow[];
}): string[] {
  const targets = compareRows.length > 0 ? compareRows.map((row) => row.target) : [target];
  const ids = targets.flatMap((entry) => (entry && entry.type !== "prompt" ? [entry.id] : []));
  return [...new Set(ids)].toSorted();
}

/**
 * The parameters in scope: what the scenarios of the run declare plus what the
 * agents it goes against declare, and the secrets among them.
 */
function useDeclaredParameters({
  scenarioIds,
  allScenarios,
  agents,
  targetAgentIds,
}: {
  scenarioIds: string[];
  allScenarios: readonly ParameterDeclaringScenario[] | undefined;
  agents: readonly RunDialogAgent[];
  /** The ids of the agents the run goes against, sorted. */
  targetAgentIds: readonly string[];
}) {
  const targetAgentKey = targetAgentIds.join(",");
  const parameterDefinitions = useMemo(() => {
    const inRun = new Set(targetAgentKey.split(","));
    return unionParameterDefinitions({
      scenarioIds,
      scenarios: allScenarios ?? [],
      agents: agents.filter((agent) => inRun.has(agent.id)),
    });
  }, [scenarioIds, allScenarios, agents, targetAgentKey]);

  /** The declared parameters of the run against one agent alone. */
  const declaredParametersOf = useCallback(
    (agentId: string): DeclaredParameter[] =>
      unionParameterDefinitions({
        scenarioIds,
        scenarios: allScenarios ?? [],
        agents: agents.filter((agent) => agent.id === agentId),
      }),
    [scenarioIds, allScenarios, agents],
  );

  // The line a single input can carry, and the secrets that cannot ride on it.
  const secretDefinitions = useMemo(
    () => parameterDefinitions.filter((definition) => definition.secret === true),
    [parameterDefinitions],
  );

  return { parameterDefinitions, declaredParametersOf, secretDefinitions };
}

/** The agent the run goes against, as the dialog names it. */
function targetLabelOf({
  target,
  agents,
}: {
  target: TargetValue;
  agents: readonly RunDialogAgent[];
}): string | null {
  if (!target || target.type === "prompt") return null;
  const agent = agents.find((candidate) => candidate.id === target.id);
  if (!agent) return null;
  return agent.label ?? agent.name;
}

/**
 * The block as shown: the chip's line follows the declared defaults, and a remembered line drops
 * what nothing declares and gains the defaults it lacks, so a picked agent fills in its own; left
 * empty, the block folds away. Only a line the dialog wrote may change, never one typed.
 */
function shownParameterBlock({
  fields,
  definitions,
  hasDeclaredSecrets,
  isLoaded,
  isCompare,
}: {
  fields: RunDialogFields;
  definitions: readonly DeclaredParameter[];
  hasDeclaredSecrets: boolean;
  isLoaded: boolean;
  isCompare: boolean;
}): { parameterLine: string; showParams: boolean } {
  const { parameterLine, parameterLineTyped, defaultsLine, showParams, rowsRequested } = fields;
  if (!isLoaded || !showParams || isCompare || parameterLineTyped) {
    return { parameterLine, showParams };
  }
  const shown =
    parameterLine === defaultsLine
      ? formatParameterLine(definitions)
      : lineWithMissingDefaults({
          line: lineWithoutUndeclared({ line: parameterLine, definitions }),
          definitions,
        });
  const foldsAway = shown === "" && parameterLine !== "" && !rowsRequested && !hasDeclaredSecrets;
  return { parameterLine: shown, showParams: !foldsAway };
}

/**
 * The plain overrides the block holds that nothing in the run declares.
 */
function useUndeclaredParameters({
  fields,
  definitions,
  rows,
  showParameterRows,
  agents,
  isLoaded,
  isCompare,
}: {
  /** The fields with the block as shown, see `shownParameterBlock`. */
  fields: RunDialogFields;
  definitions: readonly DeclaredParameter[];
  rows: readonly ParameterRow[];
  showParameterRows: boolean;
  agents: readonly RunDialogAgent[];
  /** Whether the reads that hold the declarations have answered. */
  isLoaded: boolean;
  isCompare: boolean;
}): ParameterFieldError | null {
  const { parameterLine, showParams, target } = fields;
  // A comparison keeps its plain values on the rows of its targets, each one
  // read against its own agent, so this block holds the secrets alone.
  const isActive = isLoaded && showParams && !isCompare;

  const names = useMemo(() => {
    if (!isActive) return [];
    return showParameterRows
      ? undeclaredNamesOnRows({ rows, definitions })
      : undeclaredNamesOnLine({ line: parameterLine, definitions });
  }, [isActive, showParameterRows, rows, parameterLine, definitions]);

  return useMemo(() => {
    const [first] = names;
    if (first === undefined) return null;
    return {
      name: first,
      message: undeclaredParameterMessage({
        names,
        targetLabel: targetLabelOf({ target, agents }),
      }),
    };
  }, [names, target, agents]);
}

/**
 * The secrets of the block: their values, whether the run still waits for one, and
 * whether the block may fold back into its single line.
 */
function useSecretParameterFields({
  fields,
  secretDefinitions,
  rows,
  showParameterRows,
  isCompare,
}: {
  fields: RunDialogFields;
  secretDefinitions: readonly DeclaredParameter[];
  rows: ParameterRow[];
  showParameterRows: boolean;
  isCompare: boolean;
}) {
  const { showParams, secretValues, setSecretValues } = fields;

  const setSecretValue = useCallback(
    (name: string, value: string) => {
      setSecretValues((previous) => ({ ...previous, [name]: value }));
    },
    [setSecretValues],
  );

  const isCollecting = showParams || isCompare;
  const declaredWithoutValue = secretDefinitions.some(
    (definition) => (secretValues[definition.name] ?? "") === "",
  );
  const rowWithoutValue =
    (showParameterRows || isCompare) && missingSecretRowNames(rows).length > 0;

  return {
    setSecretValue,
    hasMissingSecrets: isCollecting && (declaredWithoutValue || rowWithoutValue),
    /** Whether the block may fold back into the single line it started on. */
    canLeaveParameterRows: secretDefinitions.length === 0 && canCollapseRows(rows),
  };
}

/**
 * The overrides the run can carry, and the fields that collect them.
 */
function useRunDialogParameters({
  subject,
  allScenarios,
  agents,
  targetAgentIds,
  fields,
  isCompare,
  areChoicesLoaded,
}: {
  subject: RunDialogSubject | null;
  allScenarios: readonly ParameterDeclaringScenario[] | undefined;
  agents: readonly RunDialogAgent[];
  /** The ids of the agents the run goes against, sorted. */
  targetAgentIds: readonly string[];
  fields: RunDialogFields;
  isCompare: boolean;
  /** Whether the reads that hold the declarations have answered. */
  areChoicesLoaded: boolean;
}) {
  const { secretValues } = fields;

  const scenarioIds = useMemo(
    () => scenarioIdsOfSubject(subject, allScenarios ?? []),
    [subject, allScenarios],
  );

  const { parameterDefinitions, declaredParametersOf, secretDefinitions } = useDeclaredParameters({
    scenarioIds,
    allScenarios,
    agents,
    targetAgentIds,
  });

  // A declared secret cannot ride on the line, so the block that holds one
  // opens on its rows and stays there.
  const hasDeclaredSecrets = secretDefinitions.length > 0;
  const showParameterRows = fields.rowsRequested || hasDeclaredSecrets;

  const { parameterLine, showParams } = shownParameterBlock({
    fields,
    definitions: parameterDefinitions,
    hasDeclaredSecrets,
    isLoaded: areChoicesLoaded,
    isCompare,
  });
  const shownFields = { ...fields, parameterLine, showParams };

  // The line is what the block holds until a row is touched; after that the
  // rows are, and the line is written back from them.
  const parameterRows = useMemo(
    () => fields.parameterRows ?? rowsFromLine(parameterLine),
    [fields.parameterRows, parameterLine],
  );

  const { showParameters, hideParameters } = useParameterBlockToggle({
    fields,
    parameterDefinitions,
  });

  const rowActions = useParameterRowActions({
    fields,
    rows: parameterRows,
    shownLine: parameterLine,
  });

  const secrets = useSecretParameterFields({
    fields: shownFields,
    secretDefinitions,
    rows: parameterRows,
    showParameterRows,
    isCompare,
  });

  const values = resolveParameterValues({
    showParams: showParams || isCompare,
    showParameterRows: showParameterRows || isCompare,
    rows: isCompare ? parameterRows.filter((row) => row.secret) : parameterRows,
    line: parameterLine,
    secretValues,
    storesPlainValues: !isCompare,
    definitions: parameterDefinitions,
  });

  const parameterDefaults = useParameterDefaults(parameterDefinitions);

  const undeclaredError = useUndeclaredParameters({
    fields: shownFields,
    definitions: parameterDefinitions,
    rows: parameterRows,
    showParameterRows,
    agents,
    isLoaded: areChoicesLoaded,
    isCompare,
  });

  return {
    parameterDefinitions,
    declaredParametersOf,
    parameterDefaults,
    secretDefinitions,
    parameterLine,
    showParams,
    parameterRows,
    showParameterRows,
    ...rowActions,
    showParameters,
    hideParameters,
    ...secrets,
    ...values,
    // A refusal the server named wins: it read the whole run, and this one is
    // only what the dialog can see of the same rule.
    parameterError: fields.parameterError ?? undeclaredError,
  };
}

/** The chip that opens the parameter block, and the x that takes it away. */
function useParameterBlockToggle({
  fields,
  parameterDefinitions,
}: {
  fields: RunDialogFields;
  parameterDefinitions: DeclaredParameter[];
}) {
  const { setShowParams, setParameterLine, fillParameterLineWithDefaults } = fields;
  const { setParameterRows, setRowsRequested, setSecretValues } = fields;

  /** Opens the overrides on the values the scenarios declare. */
  const showParameters = () => {
    fillParameterLineWithDefaults(formatParameterLine(parameterDefinitions));
    setParameterRows(null);
    setRowsRequested(false);
    setShowParams(true);
  };

  const hideParameters = useCallback(() => {
    setShowParams(false);
    setParameterLine("");
    setParameterRows(null);
    setRowsRequested(false);
    setSecretValues({});
  }, [setShowParams, setParameterLine, setParameterRows, setRowsRequested, setSecretValues]);

  return { showParameters, hideParameters };
}

/** Writing on the line, moving between the two modes, and editing the rows. */
function useParameterRowActions({
  fields,
  rows,
  shownLine,
}: {
  fields: RunDialogFields;
  rows: ParameterRow[];
  /** The line as shown, to tell rows that were edited from rows only looked at. */
  shownLine: string;
}) {
  const { setParameterLine, setParameterRows, setRowsRequested } = fields;
  const { setParameterError, setParameterLineTyped } = fields;

  /** Typing on the line makes the line what the rows are read from again. */
  const editParameterLine = useCallback(
    (line: string) => {
      setParameterLine(line);
      setParameterLineTyped(true);
      setParameterRows(null);
      setParameterError(null);
    },
    [setParameterLine, setParameterLineTyped, setParameterRows, setParameterError],
  );

  const setParameterRowsMode = useCallback(
    (wanted: boolean) => {
      // The rows stay read off the line until one is edited, so they follow the agent too.
      if (wanted) {
        setRowsRequested(true);
        return;
      }
      // Edited rows fold back as a typed line; rows only looked at leave the line as it was.
      const line = lineFromRows(rows);
      if (line !== shownLine) {
        setParameterLine(line);
        setParameterLineTyped(true);
      }
      setParameterRows(null);
      setRowsRequested(false);
    },
    [rows, shownLine, setParameterLine, setParameterLineTyped, setParameterRows, setRowsRequested],
  );

  const updateParameterRow = useCallback(
    (index: number, patch: Partial<ParameterRow>) => {
      setParameterRows(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
      setParameterError(null);
    },
    [rows, setParameterRows, setParameterError],
  );

  const addParameterRow = useCallback(() => {
    setParameterRows([...rows, { name: "", value: "", secret: false }]);
  }, [rows, setParameterRows]);

  /** A comparison shares its secrets, so the block there adds a secret row. */
  const addSecretParameterRow = useCallback(() => {
    setParameterRows([...rows, { name: "", value: "", secret: true }]);
  }, [rows, setParameterRows]);

  const removeParameterRow = useCallback(
    (index: number) => {
      setParameterRows(rows.filter((_, at) => at !== index));
    },
    [rows, setParameterRows],
  );

  return {
    editParameterLine,
    setParameterRowsMode,
    updateParameterRow,
    addParameterRow,
    addSecretParameterRow,
    removeParameterRow,
  };
}

/**
 * What the run carries, and the part of it the suite may remember.
 */
function resolveParameterValues({
  showParams,
  showParameterRows,
  rows,
  line,
  secretValues,
  storesPlainValues,
  definitions,
}: {
  showParams: boolean;
  showParameterRows: boolean;
  rows: ParameterRow[];
  line: string;
  secretValues: Record<string, string>;
  /**
   * False in a comparison, where the plain values belong to the targets and
   * the block remembers nothing of its own.
   */
  storesPlainValues: boolean;
  /** The declarations in scope, for the type each value is read as. */
  definitions: readonly DeclaredParameter[];
}) {
  if (!showParams) {
    return {
      runParameters: undefined,
      storableRunParameters: undefined,
      storableSecretNames: undefined,
    };
  }

  if (!showParameterRows) {
    return {
      runParameters: toLineRunParameters({ line, secretValues, definitions }),
      storableRunParameters: toLineRunParameters({
        line,
        secretValues: {},
        definitions,
      }),
      storableSecretNames: undefined,
    };
  }

  return {
    runParameters: toRowsRunParameters({ rows, secretValues, definitions }),
    storableRunParameters: storesPlainValues
      ? toStorableRowParameters({ rows, definitions })
      : undefined,
    storableSecretNames: storableSecretRowNames(rows),
  };
}

/** Moving between the agent blocks, the prompt picker and the agent setup. */
function useRunDialogTargeting({
  fields,
  publishedPrompts,
}: {
  fields: RunDialogFields;
  publishedPrompts: PromptEntry[];
}) {
  const { target, setTarget, setMode, agentTargetBeforePrompt } = fields;
  const { openDrawer, setFlowCallbacks } = useDrawer();

  const selectPrompts = useCallback(() => {
    agentTargetBeforePrompt.current = target?.type === "prompt" ? null : target;
    setMode("prompts");
    const first = publishedPrompts[0];
    if (first) setTarget({ type: "prompt", id: first.id });
  }, [target, publishedPrompts, setMode, setTarget, agentTargetBeforePrompt]);

  const removePromptPicker = useCallback(() => {
    setMode("agents");
    setTarget(agentTargetBeforePrompt.current);
  }, [setMode, setTarget, agentTargetBeforePrompt]);

  const handleSetupAgent = useCallback(() => {
    const onAgentSaved = (agent: Pick<TypedAgent, "id" | "name" | "type">) => {
      const targetType = agent.type as NonNullable<TargetValue>["type"];
      setTarget({ type: targetType, id: agent.id });
    };
    setFlowCallbacks("agentHttpEditor", { onSave: onAgentSaved });
    setFlowCallbacks("agentCodeEditor", { onSave: onAgentSaved });
    setFlowCallbacks("agentVoiceEditor", { onSave: onAgentSaved });
    setFlowCallbacks("workflowSelector", { onSave: onAgentSaved });
    openDrawer("agentTypeSelector");
  }, [openDrawer, setFlowCallbacks, setTarget]);

  return { selectPrompts, removePromptPicker, handleSetupAgent };
}

/**
 * The chips that add the optional parts of a run, in one fixed order.
 */
function buildCustomizeRunChips({
  fields,
  planFields,
  hasParameterDefinitions,
  hasAgents,
  hasPublishedPrompts,
  showEvaluatorsSection,
  onAddParameters,
  onCompareAgents,
  onRunAgainstPrompt,
  onAddEvaluators,
}: {
  fields: RunDialogFields;
  planFields: RunPlanFields;
  hasParameterDefinitions: boolean;
  hasAgents: boolean;
  hasPublishedPrompts: boolean;
  /** True while the evaluators block stands, which is when no chip offers it. */
  showEvaluatorsSection: boolean;
  onAddParameters: () => void;
  onCompareAgents: () => void;
  onRunAgainstPrompt: () => void;
  onAddEvaluators: () => void;
}): CustomizeChip[] {
  const chips: CustomizeChip[] = [];
  // A comparison holds its parameters on its rows, so the block has no chip.
  if (!fields.showParams && !planFields.showCompare && hasParameterDefinitions) {
    chips.push({
      key: "params",
      label: "Add parameters",
      onAdd: onAddParameters,
    });
  }
  if (!planFields.showCompare && fields.mode === "agents" && hasAgents) {
    chips.push({
      key: "compare",
      label: "Compare agents",
      onAdd: onCompareAgents,
    });
  }
  if (!fields.showNote) {
    chips.push({
      key: "note",
      label: "Add a note",
      onAdd: () => fields.setShowNote(true),
    });
  }
  if (fields.mode === "agents" && hasPublishedPrompts) {
    chips.push({
      key: "prompt",
      label: "Run against a prompt",
      onAdd: onRunAgainstPrompt,
    });
  }
  if (!planFields.showModels) {
    chips.push({
      key: "models",
      label: "Custom simulation models",
      onAdd: () => planFields.setShowModels(true),
    });
  }
  if (!planFields.showRepeat) {
    chips.push({
      key: "repeat",
      label: "Run multiple times",
      onAdd: () => planFields.setShowRepeat(true),
    });
  }
  if (!planFields.showMaxParallel) {
    chips.push({
      key: "max-parallel",
      label: "Max parallel runs",
      // Opens on one at a time, the limit a plan sharing test data most often needs.
      onAdd: () => {
        planFields.setShowMaxParallel(true);
        planFields.setMaxParallel("1");
      },
    });
  }
  if (!showEvaluatorsSection) {
    chips.push({
      key: "evaluators",
      label: "Add evaluators",
      onAdd: onAddEvaluators,
    });
  }
  return chips;
}

/**
 * How many scenarios a run of this subject covers, or nothing while the scenario
 * list a "run everything" subject needs is still on its way.
 */
function caseCountOf(
  subject: RunDialogSubject | null,
  allScenarios: readonly { id: string }[] | undefined,
  scopedIds: readonly string[],
): number | null {
  if (!subject) return null;
  if (subject.kind === "plan") return scopedIds.length;
  if (subject.kind === "case") return 1;
  if (subject.kind === "suite") return subject.scenarioIds.length;
  return allScenarios?.length ?? null;
}

/**
 * The targets the run goes against: the rows of a comparison, each with its own
 * overrides, or the one agent.
 */
function runTargetsOf({
  target,
  compareRows,
  defaults,
  definitions,
}: {
  target: TargetValue;
  compareRows: readonly CompareRow[];
  defaults: ParameterDefaults;
  definitions: readonly DeclaredParameter[];
}): RunTarget[] {
  if (compareRows.length > 0) {
    return compareRows.map((row) => {
      const runParameters = compareRowParameters({
        row,
        defaults,
        definitions,
      });
      return { ...row.target, ...(runParameters ? { runParameters } : {}) };
    });
  }
  return target ? [target] : [];
}

/**
 * The name of the run, and the configurations this scope already ran with.
 */
function useRunDialogNaming({
  subject,
  subjectKey,
  choices,
  fields,
  planFields,
  runTargets,
}: {
  subject: RunDialogSubject | null;
  subjectKey: string;
  choices: ReturnType<typeof useRunDialogChoices>;
  fields: RunDialogFields;
  planFields: RunPlanFields;
  runTargets: RunTarget[];
}) {
  const targetLabels = useMemo(
    () =>
      buildTargetLabels({
        agents: choices.scenarioAgents,
        prompts: choices.publishedPrompts,
      }),
    [choices.scenarioAgents, choices.publishedPrompts],
  );

  const runScope = useMemo(
    () =>
      normaliseRunScope({
        scope: planFields.scope,
        allTestSuiteIds: choices.testSuites.map((testSuite) => testSuite.id),
      }),
    [planFields.scope, choices.testSuites],
  );

  const history = useRunConfigurationHistory({
    scope: subject ? runScope : null,
    isEnabled: !!subject,
  });
  const historyEntries = history.entries;

  const name = useRunName({
    subjectKey,
    // A stored run plan opens on its own name; every other subject derives one.
    planName: subject?.kind === "suite" ? (subject.planName ?? null) : null,
    scopeLabel: subject
      ? scopeLabelOf({
          subject,
          scope: planFields.scope,
          testSuites: choices.testSuites,
          scenarios: choices.scopeScenarios,
        })
      : "",
    targets: runTargets,
    targetLabels,
    entries: historyEntries,
  });

  const applyConfiguration = useCallback(
    (key: string) => {
      const entry = historyEntries.find((candidate) => candidate.key === key);
      if (!entry) return;
      applyConfigurationTo({
        entry,
        fields,
        planFields,
        pinRunName: name.pinRunName,
      });
    },
    [historyEntries, fields, planFields, name.pinRunName],
  );

  useRunHistorySeed({
    subject,
    subjectKey,
    entries: historyEntries,
    isLoaded: history.isLoaded,
    fields,
    planFields,
  });

  return { name, runScope, applyConfiguration };
}

/**
 * What the dialog derives once its fields and its choices are known: the
 * targets the run goes against, its name, the scenarios in scope, and the
 * chips that add what is still folded away.
 */
function useDerivedRunDialogState({
  subject,
  subjectKey,
  choices,
  fields,
  planFields,
  parameters,
  targeting,
  comparing,
}: {
  subject: RunDialogSubject | null;
  subjectKey: string;
  choices: ReturnType<typeof useRunDialogChoices>;
  fields: RunDialogFields;
  planFields: RunPlanFields;
  parameters: ReturnType<typeof useRunDialogParameters>;
  targeting: ReturnType<typeof useRunDialogTargeting>;
  comparing: ReturnType<typeof useCompareRows>;
}) {
  const runTargets = runTargetsOf({
    target: fields.target,
    compareRows: planFields.compareRows,
    defaults: parameters.parameterDefaults,
    definitions: parameters.parameterDefinitions,
  });
  const naming = useRunDialogNaming({
    subject,
    subjectKey,
    choices,
    fields,
    planFields,
    runTargets,
  });

  const scopedIds = scopedScenarioIds({
    subject,
    scope: planFields.scope,
    scenarios: choices.scopeScenarios,
    allScenarios: choices.allScenarios ?? [],
  });

  const evaluators = useRunEvaluators({
    scope: planFields.scope,
    scopedScenarioIds: scopedIds,
    scopeScenarios: choices.scopeScenarios,
    testSuites: choices.testSuites,
    extras: planFields.evaluators,
    setExtras: planFields.setEvaluators,
    showExtras: planFields.showEvaluators,
    setShowExtras: planFields.setShowEvaluators,
    isOpen: !!subject,
  });

  const chips = buildCustomizeRunChips({
    fields,
    planFields,
    hasParameterDefinitions: parameters.parameterDefinitions.length > 0,
    hasAgents: choices.scenarioAgents.length > 0,
    hasPublishedPrompts: choices.publishedPrompts.length > 0,
    showEvaluatorsSection: evaluators.showEvaluatorsSection,
    onAddParameters: parameters.showParameters,
    onCompareAgents: comparing.enterCompare,
    onRunAgainstPrompt: targeting.selectPrompts,
    onAddEvaluators: evaluators.showEvaluatorsBlock,
  });

  return {
    ...naming.name,
    ...evaluators,
    applyConfiguration: naming.applyConfiguration,
    /** The scope the run goes out with, folded the way the server folds it. */
    runScope: naming.runScope,
    runTargets,
    scopedScenarioIds: scopedIds,
    chips,
    caseCount: caseCountOf(subject, choices.allScenarios, scopedIds),
  };
}

/** Everything an open run dialog holds and offers. */
export function useRunDialogForm(subject: RunDialogSubject | null) {
  const subjectKey = subjectKeyOf(subject);
  const choices = useRunDialogChoices(subject);
  const heldFields = useRunDialogFields(subject);
  const planFields = useRunPlanFields({ subject, subjectKey });
  const targetAgentIds = targetAgentIdsOf({
    target: heldFields.target,
    compareRows: planFields.compareRows,
  });
  const parameters = useRunDialogParameters({
    subject,
    allScenarios: choices.allScenarios,
    agents: choices.scenarioAgents,
    targetAgentIds,
    fields: heldFields,
    isCompare: planFields.showCompare,
    areChoicesLoaded: choices.areChoicesLoaded,
  });
  // Everything below reads the block as shown, not as held.
  const fields = {
    ...heldFields,
    parameterLine: parameters.parameterLine,
    showParams: parameters.showParams,
  };
  const targeting = useRunDialogTargeting({
    fields,
    publishedPrompts: choices.publishedPrompts,
  });
  const comparing = useCompareRows({
    fields,
    planFields,
    agents: choices.scenarioAgents,
    defaults: parameters.parameterDefaults,
    definitions: parameters.parameterDefinitions,
  });

  const derived = useDerivedRunDialogState({
    subject,
    subjectKey,
    choices,
    fields,
    planFields,
    parameters,
    targeting,
    comparing,
  });

  return {
    ...fields,
    ...choices,
    ...parameters,
    ...targeting,
    ...comparing,
    ...planFields,
    ...derived,
  };
}

export type RunDialogForm = ReturnType<typeof useRunDialogForm>;
