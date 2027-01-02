import {
  httpAgentTestInputSchema,
  type HttpAuth,
  type HttpHeader,
  type HttpMethod,
} from "@langwatch/agent-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { scenarioClient } from "@langwatch/scenario-client";

import { useOrganizationTeamProject } from "../../studio-host/use-organization-team-project.ts";

export function useHttpTest({
  url,
  method,
  headers,
  auth,
  outputPath,
  bodyTemplate,
  timeoutMs,
  agentId,
}: {
  url: string;
  method: HttpMethod;
  headers: HttpHeader[];
  auth: HttpAuth | undefined;
  outputPath: string;
  bodyTemplate: string;
  timeoutMs?: number;
  /** A saved agent's id, so the server fills its stored credentials for the test. */
  agentId?: string;
}) {
  const { project } = useOrganizationTeamProject();
  const mutation = scenarioClient.scenarios.testHttpAgent.useMutation();

  const handleTest = async (templateVariables: Record<string, unknown>) => {
    if (!project?.id) {
      return { success: false, error: "No project selected" };
    }

    const variables = httpAgentTestInputSchema.shape.templateVariables.safeParse(templateVariables);
    if (!variables.success) {
      return { success: false, error: "Template variables must be valid JSON values" };
    }

    try {
      const result = await mutation.mutateAsync({
        projectId: project.id,
        agentId,
        url,
        method,
        headers: headers.map((header) => ({
          key: header.key,
          value: header.value,
        })),
        auth,
        bodyTemplate,
        templateVariables: variables.data,
        outputPath,
        timeoutMs,
      });

      return {
        success: result.success,
        response: result.response,
        extractedOutput: result.extractedOutput,
        error: result.error,
        errorCode: result.errorCode,
        status: result.status,
        statusText: result.statusText,
        duration: result.duration,
        responseHeaders: result.responseHeaders,
        renderedBody: result.renderedBody,
        warnings: result.warnings,
      };
    } catch (error) {
      // A refusal with a code is worded by the test panel, from the registry.
      const refusal = readHandledError(error);
      if (refusal) return { success: false, errorCode: refusal.code, errorMeta: refusal.meta };
      return {
        success: false,
        error: error instanceof Error ? error.message : "Test request failed",
      };
    }
  };

  return { handleTest, isPending: mutation.isPending };
}
