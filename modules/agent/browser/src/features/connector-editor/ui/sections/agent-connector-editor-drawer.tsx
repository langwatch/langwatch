/**
 * The Scenario Connector editor: the call, setup and teardown code LangWatch stores and runs, the
 * parameters that code declares (read only, ADR-226) and the secrets the blocks may read (ADR-194).
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import { Drawer, type DrawerFooterProps } from "@langwatch/design-system/drawer";
import { Text } from "@langwatch/design-system/primitives";

import { AGENT_EDITOR_WIDTH_KEY } from "../../../../model/get-agent-editor-drawer.ts";
import {
  useConnectorAgentEditor,
  type AgentConnectorEditorDrawerProps,
  type ConnectorAgentEditor,
} from "../../behavior/use-connector-agent-editor.ts";
import { ConnectorAgentForm } from "../blocks/connector-agent-form.tsx";

export function AgentConnectorEditorDrawer(props: AgentConnectorEditorDrawerProps) {
  const editor = useConnectorAgentEditor(props);

  return (
    <Drawer
      open={editor.isOpen}
      onClose={editor.close}
      onBack={editor.canGoBack ? editor.goBack : void 0}
      backButtonTestId="back-button"
      size="lg"
      resizable
      widthKey={AGENT_EDITOR_WIDTH_KEY}
      title={editor.agentId ? "Edit scenario connector" : "New scenario connector"}
      body={editor.isEnabled && !editor.readError ? "flush" : "padded"}
      bodyScroll={editor.isEnabled && !editor.readError ? "content" : "frame"}
      loading={editor.isEnabled && editor.isLoading}
      {...(editor.isEnabled && editor.readError ? { error: editor.readError } : {})}
      busy={editor.isSaving}
      footer={editor.isEnabled ? footerOf(editor) : void 0}
    >
      {!editor.isEnabled && (
        <Text data-testid="connector-agents-disabled-message">
          Scenario Connector agents are not enabled for this project.
        </Text>
      )}
      {editor.isEnabled && (
        <ConnectorAgentForm
          form={editor.form}
          errors={editor.errors}
          onChange={editor.change}
          parameters={editor.parameters}
          isDerivingParameters={editor.isDerivingParameters}
          onBlocksSettled={editor.blocksSettled}
          projectId={editor.projectId}
          projectSecretNames={editor.projectSecretNames}
        />
      )}
    </Drawer>
  );
}

/** No Save while the stored config failed to load: saving the starters would overwrite it. */
function footerOf(editor: ConnectorAgentEditor): DrawerFooterProps {
  const cancel = { onClick: editor.close };
  if (editor.readError) return { cancel };
  return {
    cancel,
    primaryAction: {
      label: editor.agentId ? "Save connector" : "Create connector",
      onClick: editor.save,
      loading: editor.isSaving,
      "data-testid": "save-agent-button",
    },
  };
}
