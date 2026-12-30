import type {
  AgentInputBinding as FieldMapping,
  Field as Variable,
  HttpAuth,
  HttpAuthType,
  HttpHeader,
  HttpMethod,
} from "@langwatch/agent-contract";
import type { HttpTestErrorExplanation, HttpTestResult } from "@langwatch/agent-contract/http-test";
import { ContentTabs } from "@langwatch/design-system/content-tabs";
import { Box, Field, Text, VStack } from "@langwatch/design-system/primitives";
import { type ReactNode, useCallback, useState } from "react";

import { knownResponseShape, responseShape } from "../../model/known-response-shapes.ts";
import type { RunParameterErrors, RunParameterRow } from "../../model/run-parameter-rows.ts";
import { RunParametersEditor } from "../blocks/run-parameters-editor.tsx";
import { AuthConfigSection } from "../elements/http-auth-config-section.tsx";
import { BodyTemplateEditor } from "../elements/http-body-template-editor.tsx";
import { HeadersConfigSection } from "../elements/http-headers-config-section.tsx";
import { OUTPUT_PATH_INPUT_ID, OutputPathInput } from "../elements/http-output-path-input.tsx";
import { SessionPathInput } from "../elements/http-session-path-input.tsx";
import { HttpTestPanel } from "./http-test-panel.tsx";

export interface RenderScenarioMappingsInput {
  inputs: Variable[];
  mappings: Record<string, FieldMapping>;
  onMappingChange(identifier: string, mapping: FieldMapping | undefined): void;
}

export interface RenderAgentVariablesInput {
  variables: Variable[];
  mappings: Record<string, FieldMapping>;
  onChange(variables: Variable[]): void;
  onMappingChange(identifier: string, mapping: FieldMapping | undefined): void;
  missingMappingIds: Set<string>;
  lockedVariableIds: Set<string>;
}

export type AgentHttpEditorTabsProps = {
  activeTab: string;
  onActiveTabChange: (tab: string) => void;
  showVariablesTab: boolean;
  bodyTemplate: string;
  onBodyTemplateChange: (value: string) => void;
  outputPath: string;
  onOutputPathChange: (value: string) => void;
  sessionPath: string;
  onSessionPathChange: (value: string) => void;
  variables: Variable[];
  scenarioMappings: Record<string, FieldMapping>;
  onScenarioMappingChange: (identifier: string, mapping: FieldMapping | undefined) => void;
  auth: HttpAuth | undefined;
  onAuthChange: (auth: HttpAuth | undefined) => void;
  headers: HttpHeader[];
  onHeadersChange: (headers: HttpHeader[]) => void;
  stored?: { authType: HttpAuthType | undefined; headerKeys: string[] };
  method: HttpMethod;
  url: string;
  localMappings: Record<string, FieldMapping>;
  onVariablesChange: (variables: Variable[]) => void;
  onMappingChange: (identifier: string, mapping: FieldMapping | undefined) => void;
  missingMappingIds: Set<string>;
  fixedVariableIds: Set<string>;
  hasAtLeastOneMapping: boolean;
  onTest: (variables: Record<string, unknown>) => Promise<HttpTestResult>;
  runParameters: readonly RunParameterRow[];
  onRunParametersChange: (rows: RunParameterRow[]) => void;
  runParameterErrors: RunParameterErrors | undefined;
  /** Where Save moves focus when a run parameter row has a problem. */
  runParametersFocusId: string;
  renderScenarioMappings: (input: RenderScenarioMappingsInput) => ReactNode;
  renderVariables: (input: RenderAgentVariablesInput) => ReactNode;
  explainTestError: HttpTestErrorExplanation;
};

export function AgentHttpEditorTabs({
  activeTab,
  onActiveTabChange,
  showVariablesTab,
  bodyTemplate,
  onBodyTemplateChange,
  outputPath,
  onOutputPathChange,
  sessionPath,
  onSessionPathChange,
  variables,
  scenarioMappings,
  onScenarioMappingChange,
  auth,
  onAuthChange,
  headers,
  onHeadersChange,
  stored,
  method,
  url,
  localMappings,
  onVariablesChange,
  onMappingChange,
  missingMappingIds,
  fixedVariableIds,
  hasAtLeastOneMapping,
  onTest,
  runParameters,
  onRunParametersChange,
  runParameterErrors,
  runParametersFocusId,
  renderScenarioMappings,
  renderVariables,
  explainTestError,
}: AgentHttpEditorTabsProps) {
  const [lastResponse, setLastResponse] = useState<unknown>(undefined);
  const testedShape = responseShape({ response: lastResponse });
  const shape = testedShape ?? knownResponseShape({ url });

  const editOutputPath = useCallback(() => {
    onActiveTabChange("body");
    // The Body tab may not be mounted until the switch lands.
    setTimeout(() => document.getElementById(OUTPUT_PATH_INPUT_ID)?.focus(), 0);
  }, [onActiveTabChange]);

  const items = [
    {
      value: "body",
      label: "Body",
      content: (
        <VStack gap={6} align="stretch">
          <Field.Root>
            <Field.Label>Request Body Template</Field.Label>
            <Text fontSize="sm" color="fg.muted" marginBottom={2}>
              JSON body with mustache variables. Variables are replaced at runtime.
            </Text>
            <BodyTemplateEditor
              value={bodyTemplate}
              onChange={onBodyTemplateChange}
              headers={headers}
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Output Path (JSONPath)</Field.Label>
            <OutputPathInput
              value={outputPath}
              onChange={onOutputPathChange}
              shape={shape}
              shapeIsSample={testedShape === undefined}
            />
          </Field.Root>
          <SessionPathInput value={sessionPath} onChange={onSessionPathChange} />
          {renderScenarioMappings({
            inputs: variables,
            mappings: scenarioMappings,
            onMappingChange: onScenarioMappingChange,
          })}
          <Box data-agent-focus={runParametersFocusId} tabIndex={-1} outline="none">
            <RunParametersEditor
              rows={runParameters}
              onChange={onRunParametersChange}
              errors={runParameterErrors}
            />
          </Box>
        </VStack>
      ),
    },
    ...(showVariablesTab
      ? [
          {
            value: "variables",
            label: "Variables",
            content: (
              <VStack gap={4} align="stretch">
                <Text fontSize="sm" color="fg.muted">
                  Define variables to use in your body template (e.g.,{" "}
                  <Text as="span" fontFamily="mono" bg="bg.subtle" paddingX={1}>
                    {"{{input}}"}
                  </Text>{" "}
                  ) and map them to your evaluation dataset. At least one variable must be mapped.
                </Text>
                {renderVariables({
                  variables,
                  onChange: onVariablesChange,
                  mappings: localMappings,
                  onMappingChange,
                  missingMappingIds,
                  lockedVariableIds: fixedVariableIds,
                })}
                {!hasAtLeastOneMapping && (
                  <Text data-testid="at-least-one-mapping-error" color="fg.error" fontSize="sm">
                    At least one variable must be mapped
                  </Text>
                )}
              </VStack>
            ),
          },
        ]
      : []),
    {
      value: "auth",
      label: "Auth",
      content: (
        <AuthConfigSection
          value={auth}
          onChange={onAuthChange}
          {...(stored?.authType ? { storedType: stored.authType } : {})}
        />
      ),
    },
    {
      value: "headers",
      label: "Headers",
      content: (
        <HeadersConfigSection
          value={headers}
          onChange={onHeadersChange}
          {...(stored ? { storedKeys: stored.headerKeys } : {})}
        />
      ),
    },
    {
      value: "test",
      label: "Test",
      content: (
        <HttpTestPanel
          onTest={onTest}
          url={url}
          method={method}
          headers={headers}
          outputPath={outputPath}
          bodyTemplate={bodyTemplate}
          explainError={explainTestError}
          onResult={(result) => setLastResponse(result.response)}
          onEditOutputPath={editOutputPath}
          shape={shape}
          shapeIsSample={testedShape === undefined}
        />
      ),
    },
  ];

  return (
    <ContentTabs
      label="HTTP agent"
      value={activeTab}
      onValueChange={({ value }) => onActiveTabChange(value)}
      items={items}
      inset="md"
      scroll="panel"
      mount="all"
    />
  );
}
