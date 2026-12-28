import {
  workflowAgentConfigSchema,
  type AgentInputBinding,
  type Field,
  type WorkflowAgentConfig,
} from "@langwatch/agent-contract";
import { isScenarioMappingValid } from "@langwatch/scenario-contract";
import { useEffect, useReducer, useRef } from "react";

import {
  editedRunParameterRows,
  NO_RUN_PARAMETERS,
  runParameterRowsFrom,
  runParametersToSave,
  type RunParameterRow,
  type RunParameterRows,
} from "../model/run-parameter-rows.ts";

/** The workflow agent agent's workflow editor edits, and what it saves. */
export type WorkflowAgentEditorOptions = {
  open: boolean;
  agent?: { id: string; name: string; config: unknown };
  isLoading: boolean;
  isSaving: boolean;
  workflowInputs: Field[];
  workflowOutputs: Field[];
  defaultMappings: Record<string, AgentInputBinding>;
  onUpdate: (input: { id: string; name: string; config: WorkflowAgentConfig }) => void;
  onClose: () => void;
};

interface WorkflowDraft {
  name: string;
  mappings: Record<string, AgentInputBinding>;
  outputField?: string;
  runParameters: RunParameterRows;
  dirty: boolean;
}

type DraftChange =
  | {
      type: "initialize";
      agent: { name: string; config: unknown };
      defaults: Record<string, AgentInputBinding>;
    }
  | { type: "name"; value: string }
  | { type: "output"; value: string | undefined }
  | { type: "runParameters"; rows: RunParameterRow[] }
  | { type: "mapping"; identifier: string; value: AgentInputBinding | undefined };

function updateDraft(draft: WorkflowDraft, change: DraftChange): WorkflowDraft {
  switch (change.type) {
    case "initialize": {
      const config = workflowAgentConfigSchema.parse(change.agent.config);
      const mappings = config.scenarioMappings ?? {};
      return {
        name: change.agent.name,
        mappings: Object.keys(mappings).length > 0 ? mappings : change.defaults,
        outputField: config.scenarioOutputField,
        runParameters: runParameterRowsFrom({ stored: config.runParameters }),
        dirty: false,
      };
    }
    case "name":
      return { ...draft, name: change.value, dirty: true };
    case "output":
      return { ...draft, outputField: change.value, dirty: true };
    case "runParameters":
      return {
        ...draft,
        runParameters: editedRunParameterRows({ rows: change.rows }),
        dirty: true,
      };
    case "mapping": {
      const mappings = { ...draft.mappings };
      if (change.value) mappings[change.identifier] = change.value;
      else delete mappings[change.identifier];
      return { ...draft, mappings, dirty: true };
    }
  }
}

export function useWorkflowAgentEditor(options: WorkflowAgentEditorOptions) {
  const [draft, dispatch] = useReducer(updateDraft, {
    name: "",
    mappings: {},
    runParameters: NO_RUN_PARAMETERS,
    dirty: false,
  });
  const { name, mappings, outputField } = draft;
  const initializedAgent = useRef("");

  useEffect(() => {
    if (!options.open) {
      initializedAgent.current = "";
      return;
    }
    if (!options.agent || options.isLoading || initializedAgent.current === options.agent.id)
      return;

    dispatch({ type: "initialize", agent: options.agent, defaults: options.defaultMappings });
    initializedAgent.current = options.agent.id;
  }, [options.agent, options.defaultMappings, options.isLoading, options.open]);

  const isValid =
    !options.isLoading &&
    name.trim().length > 0 &&
    options.workflowInputs.length > 0 &&
    options.workflowOutputs.length > 0 &&
    isScenarioMappingValid({ mappings });
  const runParameters = runParametersToSave({ state: draft.runParameters });

  function save() {
    if (!options.agent || !isValid || !runParameters.ok || options.isSaving) return;

    const config = workflowAgentConfigSchema.parse(options.agent.config);
    options.onUpdate({
      id: options.agent.id,
      name: name.trim(),
      config: {
        ...config,
        name: name.trim(),
        scenarioMappings: mappings,
        scenarioOutputField: outputField,
        ...runParameters.patch,
      },
    });
  }

  function close() {
    if (draft.dirty && !window.confirm("You have unsaved changes. Are you sure you want to close?"))
      return;
    options.onClose();
  }

  return {
    name,
    mappings,
    outputField,
    isValid,
    runParameters: draft.runParameters.rows,
    runParameterErrors: runParameters.ok ? void 0 : runParameters.errors,
    save,
    close,
    changeMapping: (identifier: string, value: AgentInputBinding | undefined) => {
      dispatch({ type: "mapping", identifier, value });
    },
    changeName(value: string) {
      dispatch({ type: "name", value });
    },
    changeOutputField: (value: string | undefined) => {
      dispatch({ type: "output", value });
    },
    changeRunParameters: (rows: RunParameterRow[]) => {
      dispatch({ type: "runParameters", rows });
    },
  };
}
