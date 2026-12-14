import { useDrawer } from "@langwatch/browser-host/drawer";

import { agentApi } from "../../../behavior/agent-api.ts";
import type { AgentBrowser } from "../../../model/agent-client.ts";
import { useAgentManagementHost } from "../../../model/agent-management-host.ts";
import { SCENARIO_CONNECTOR_FLAG_KEY } from "../model/connector-form.ts";
import { connectorParametersView } from "../model/connector-parameters.ts";
import { useConnectorFormState } from "./use-connector-form-state.ts";
import { useConnectorInputSchema, useDeriveWhenSettled } from "./use-connector-input-schema.ts";
import { useSaveConnectorAgent } from "./use-save-connector-agent.ts";

/** What the routed drawer receives: its address-bar params plus the flow callbacks. */
export type AgentConnectorEditorDrawerProps = {
  open?: boolean | string;
  agentId?: string;
  onClose?: () => void;
  onSave?: (agent: AgentBrowser) => void;
};

const NO_NAMES: readonly string[] = [];

export function useConnectorAgentEditor(props: AgentConnectorEditorDrawerProps) {
  const host = useAgentManagementHost();
  const { closeDrawer, canGoBack, goBack } = useDrawer();
  const projectId = host.project()?.id ?? "";
  const agentId = props.agentId;
  const isOpen = props.open !== false && props.open !== void 0;
  const isEnabled = host.isFeatureEnabled(SCENARIO_CONNECTOR_FLAG_KEY);
  const canRead = Boolean(projectId) && isOpen && isEnabled;
  const onClose = props.onClose ?? closeDrawer;

  const agentQuery = agentApi.agents.getById.useQuery(
    { id: agentId ?? "", projectId },
    { enabled: Boolean(agentId) && canRead },
  );
  const secretsQuery = agentApi.secrets.list.useQuery({ projectId }, { enabled: canRead });
  // Declared before the form state: its session reset must run before the seeded form's derive.
  const inputSchema = useConnectorInputSchema({ projectId, agentId, isOpen });
  const { form, change } = useConnectorFormState({
    agent: agentQuery.data,
    agentId,
    isOpen,
    onSeeded: inputSchema.derive,
  });
  const blocksSettled = useDeriveWhenSettled({ form, derive: inputSchema.derive });
  const saving = useSaveConnectorAgent({
    projectId,
    agentId,
    isOpen,
    form,
    onSave: props.onSave,
    onClose,
    onFailure: (failure) => host.failed(failure),
  });
  // Without the stored config the form holds starters, and saving it would overwrite the connector.
  const readError =
    agentId && agentQuery.isError
      ? {
          title: host.describeFailure({
            error: agentQuery.error,
            fallbackTitle: "Couldn't load this connector",
          }),
          description:
            "Its saved config is not shown until it loads, so nothing here can replace it.",
          onRetry: () => void agentQuery.refetch(),
        }
      : undefined;

  return {
    isEnabled,
    projectId,
    agentId,
    isOpen,
    canGoBack,
    goBack,
    close: onClose,
    form,
    change,
    /** Re-reads the parameters once an edit to the blocks is done. */
    blocksSettled,
    parameters: connectorParametersView({
      savedConfig: agentId ? agentQuery.data?.config : void 0,
      reading: inputSchema.reading,
    }),
    isDerivingParameters: inputSchema.isDeriving,
    projectSecretNames: secretsQuery.data?.map((secret) => secret.name) ?? NO_NAMES,
    isLoading: Boolean(agentId) && agentQuery.isLoading,
    readError,
    ...saving,
  };
}

export type ConnectorAgentEditor = ReturnType<typeof useConnectorAgentEditor>;
