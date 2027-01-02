import type { HttpAuth, HttpHeader, HttpMethod } from "@langwatch/agent-contract";
import type { HttpTestResult } from "@langwatch/agent-contract/http-test";
import { ContentTabs } from "@langwatch/design-system/content-tabs";
import { Box, Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import { explainTestError } from "../../model/http-test-error.ts";
import { AuthConfigSection } from "../elements/http-auth-config-section.tsx";
import { BodyTemplateEditor } from "../elements/http-body-template-editor.tsx";
import { HeadersConfigSection } from "../elements/http-headers-config-section.tsx";
import { HttpMethodSelector } from "../elements/http-method-selector.tsx";
import { OutputPathInput } from "../elements/http-output-path-input.tsx";
import { HttpTestPanel } from "./http-test-panel.tsx";

export type HttpConfigEditorProps = {
  url: string;
  onUrlChange: (url: string) => void;
  method: HttpMethod;
  onMethodChange: (method: HttpMethod) => void;
  bodyTemplate: string;
  onBodyTemplateChange: (body: string) => void;
  outputPath: string;
  onOutputPathChange: (path: string) => void;
  auth: HttpAuth | undefined;
  onAuthChange: (auth: HttpAuth | undefined) => void;
  headers: HttpHeader[];
  onHeadersChange: (headers: HttpHeader[]) => void;
  onTest: (templateVariables: Record<string, unknown>) => Promise<HttpTestResult>;
  /** Horizontal padding for the endpoint and tab content areas. Defaults to 4. */
  paddingX?: number | string;
  /** The saved agent's credentials are shown as "Stored on the agent" and cannot be edited. */
  credentialsReadOnly?: boolean;
};

/**
 * The HTTP agent's configuration editor: endpoint and method, with Body, Auth,
 * Headers and Test tabs. Published as a surface so the studio's HTTP and Agent
 * properties panels compose it rather than owning a second implementation.
 */
export function HttpConfigEditor({
  url,
  onUrlChange,
  method,
  onMethodChange,
  bodyTemplate,
  onBodyTemplateChange,
  outputPath,
  onOutputPathChange,
  auth,
  onAuthChange,
  headers,
  onHeadersChange,
  onTest,
  paddingX = 4,
  credentialsReadOnly = false,
}: HttpConfigEditorProps) {
  const [activeTab, setActiveTab] = useState("body");

  return (
    <>
      {/* URL + Method */}
      <Box paddingX={paddingX}>
        <VStack align="stretch" gap={2} width="full">
          <Text fontWeight="medium" fontSize="sm">
            Endpoint
          </Text>
          <HStack gap={2}>
            <HttpMethodSelector value={method} onChange={onMethodChange} />
            <Input
              flex={1}
              value={url}
              onChange={(e) => onUrlChange(e.target.value)}
              placeholder="https://api.example.com/endpoint"
              textStyle="mono"
              size="sm"
            />
          </HStack>
        </VStack>
      </Box>

      <ContentTabs
        label="HTTP agent"
        value={activeTab}
        onValueChange={({ value }) => setActiveTab(value)}
        inset={paddingX === 0 || paddingX === "0" ? "none" : "sm"}
        body="flush"
        mount="all"
        items={[
          {
            value: "body",
            label: "Body",
            content: (
              <Box paddingY={3}>
                <VStack gap={4} align="stretch">
                  <Field.Root>
                    <Field.Label fontSize="sm">Request Body Template</Field.Label>
                    <BodyTemplateEditor value={bodyTemplate} onChange={onBodyTemplateChange} />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label fontSize="sm">Output Path (JSONPath)</Field.Label>
                    <OutputPathInput value={outputPath} onChange={onOutputPathChange} />
                  </Field.Root>
                </VStack>
              </Box>
            ),
          },
          {
            value: "auth",
            label: "Auth",
            content: (
              <Box paddingY={3}>
                <AuthConfigSection
                  value={auth}
                  onChange={onAuthChange}
                  readOnly={credentialsReadOnly}
                />
              </Box>
            ),
          },
          {
            value: "headers",
            label: "Headers",
            content: (
              <Box paddingY={3}>
                <HeadersConfigSection
                  value={headers}
                  onChange={onHeadersChange}
                  readOnly={credentialsReadOnly}
                />
              </Box>
            ),
          },
          {
            value: "test",
            label: "Test",
            content: (
              <Box paddingY={3}>
                <HttpTestPanel
                  onTest={onTest}
                  url={url}
                  method={method}
                  headers={headers}
                  outputPath={outputPath}
                  bodyTemplate={bodyTemplate}
                  explainError={explainTestError}
                />
              </Box>
            ),
          },
        ]}
      />
    </>
  );
}
