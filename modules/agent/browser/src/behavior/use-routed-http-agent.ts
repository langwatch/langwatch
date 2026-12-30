import { httpAgentTestInputSchema } from "@langwatch/agent-contract";
import type { HttpTestResult } from "@langwatch/agent-contract/http-test";
import { getDrawerStack } from "@langwatch/browser-host/drawer";
import { scenarioClient } from "@langwatch/scenario-client";
import { useRef } from "react";

import type { AgentBrowser } from "../model/agent-client.ts";
import { useAgentManagementHost } from "../model/agent-management-host.ts";
import { explainTestError, failedTestResult } from "../model/http-test-error.ts";
import { agentApi } from "./agent-api.ts";
import type { HttpAgentEditorOptions } from "./use-http-agent-editor.ts";
import { useRefreshSavedAgent } from "./use-refresh-saved-agent.ts";

/**
 * What the HTTP agent editor reads and writes when the address opened it (main's editor). A save
 * returns to the drawer that opened it, unless that is the type selector (a chooser, not a
 * caller); any other close ends the stack.
 */
export function useRoutedHttpAgent({
  agentId,
  onSave,
  close,
  goBack,
}: {
  agentId?: string;
  onSave?: (agent: AgentBrowser) => void;
  close: () => void;
  goBack?: () => void;
}) {
  const saved = useRef(false);
  const host = useAgentManagementHost();
  const projectId = host.project()?.id ?? "";
  const refreshSavedAgent = useRefreshSavedAgent({ projectId });
  const agentQuery = agentApi.agents.getById.useQuery(
    { id: agentId ?? "", projectId },
    { enabled: Boolean(agentId && projectId) },
  );
  const create = agentApi.agents.create.useMutation();
  const update = agentApi.agents.update.useMutation();
  const test = scenarioClient.scenarios.testHttpAgent.useMutation();

  const options: HttpAgentEditorOptions = {
    open: true,
    ...(agentId ? { agentId } : {}),
    agent: agentQuery.data ?? null,
    isLoadingAgent: agentQuery.isLoading,
    isSaving: create.isPending || update.isPending,
    projectId,
    onClose: () => (saved.current && goBack && !openedFromChooser() ? goBack() : close()),
    onSave: (agent) => {
      saved.current = true;
      onSave?.(agent);
    },
    onCreate: async (input) => {
      const agent = await create.mutateAsync({ ...input, type: "http" });
      await refreshSavedAgent({ agentId: agent.id });
      return agent;
    },
    onUpdate: async (input) => {
      const agent = await update.mutateAsync(input);
      await refreshSavedAgent({ agentId: agent.id });
      return agent;
    },
    onTest: async ({ templateVariables, ...request }): Promise<HttpTestResult> => {
      try {
        return await test.mutateAsync({
          ...request,
          projectId,
          templateVariables:
            httpAgentTestInputSchema.shape.templateVariables.parse(templateVariables),
        });
      } catch (error) {
        return failedTestResult({ error });
      }
    },
    onSaveError: (failure) => host.failed(failure),
  };
  return { options, explainTestError };
}

function openedFromChooser(): boolean {
  const stack = getDrawerStack();
  return stack[stack.length - 2]?.drawer === "agentTypeSelector";
}
