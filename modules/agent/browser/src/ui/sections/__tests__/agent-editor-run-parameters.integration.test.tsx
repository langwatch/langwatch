/**
 * @vitest-environment jsdom
 * The run parameters section of the HTTP, code and workflow agent editors.
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import type { AgentRunParameterDefinition } from "@langwatch/agent-contract";
import { buildCodeConfig } from "@langwatch/agent-contract/code-config";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentBrowser } from "../../../model/agent-client.ts";
import {
  AgentCodeEditorDrawer,
  type AgentCodeEditorDrawerProps,
} from "../agent-code-editor-drawer.tsx";
import {
  AgentHttpEditorDrawer,
  type AgentHttpEditorDrawerProps,
} from "../agent-http-editor-drawer.tsx";
import {
  AgentWorkflowEditorDrawer,
  type AgentWorkflowEditorDrawerProps,
} from "../agent-workflow-editor-drawer.tsx";

const scenarioMappings = {
  message: { type: "source" as const, sourceId: "scenario", path: ["input"] },
};
const world: AgentRunParameterDefinition = { name: "world", type: "string" };

function workflowEditor(runParameters?: AgentRunParameterDefinition[]) {
  const onUpdate = vi.fn<AgentWorkflowEditorDrawerProps["onUpdate"]>();
  const props: AgentWorkflowEditorDrawerProps = {
    open: true,
    agent: {
      id: "agent-1",
      name: "Workflow agent",
      config: {
        workflow_id: "workflow-1",
        scenarioMappings,
        ...(runParameters ? { runParameters } : {}),
      },
    },
    isLoading: false,
    isSaving: false,
    workflowInputs: [{ identifier: "message", type: "str" }],
    workflowOutputs: [{ identifier: "result", type: "str" }],
    defaultMappings: {},
    renderMappings: () => null,
    onUpdate,
    onClose: vi.fn(),
  };
  renderWithDesignSystem(<AgentWorkflowEditorDrawer {...props} />);
  return { onUpdate, savedConfig: () => onUpdate.mock.calls[0]?.[0].config };
}

function agentRow(fields: Pick<AgentBrowser, "id" | "type" | "config">): AgentBrowser {
  return {
    projectId: "project_1",
    name: "Saved agent",
    workflowId: null,
    copiedFromAgentId: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    inputFields: [],
    outputFields: [],
    fieldsResolved: true,
    ...fields,
  } as AgentBrowser;
}

const saveButton = () => screen.getByTestId("save-agent-button");

async function openSection(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Run parameters/ }));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the workflow agent editor's run parameters", () => {
  describe("given an agent declaring no run parameters", () => {
    /** @scenario "An agent editor adds a run parameter and saves it" */
    it("saves the parameter the user adds", async () => {
      const user = userEvent.setup();
      const { savedConfig } = workflowEditor();
      await waitFor(() =>
        expect(screen.getByTestId("agent-name-input")).toHaveValue("Workflow agent"),
      );

      await openSection(user);
      await user.click(await screen.findByTestId("add-run-parameter-button"));
      await user.type(screen.getByTestId("run-parameter-name-0"), "world");
      await user.click(saveButton());

      expect(savedConfig()?.runParameters).toEqual([world]);
    });

    /** @scenario "An agent editor shows a run parameter name outside the grammar on its row and does not save" */
    it("shows the name's problem on its row and saves nothing", async () => {
      const user = userEvent.setup();
      const { onUpdate } = workflowEditor();
      await waitFor(() =>
        expect(screen.getByTestId("agent-name-input")).toHaveValue("Workflow agent"),
      );

      await openSection(user);
      await user.click(await screen.findByTestId("add-run-parameter-button"));
      await user.type(screen.getByTestId("run-parameter-name-0"), "my-world");
      await user.click(saveButton());

      expect(screen.getByTestId("run-parameter-error-0")).toHaveTextContent(
        "Parameter names start with a letter or underscore",
      );
      expect(onUpdate).not.toHaveBeenCalled();
    });

    /** @scenario "An agent editor saves a number parameter's options and default as numbers" */
    it("saves a number parameter's options and default as numbers", async () => {
      const user = userEvent.setup();
      const { savedConfig } = workflowEditor();
      await waitFor(() =>
        expect(screen.getByTestId("agent-name-input")).toHaveValue("Workflow agent"),
      );

      await openSection(user);
      await user.click(await screen.findByTestId("add-run-parameter-button"));
      await user.type(screen.getByTestId("run-parameter-name-0"), "max_items");
      await user.selectOptions(screen.getByTestId("run-parameter-type-0"), "number");
      await user.type(screen.getByTestId("run-parameter-options-0"), "5, 10");
      await user.type(screen.getByTestId("run-parameter-default-0"), "10");
      await user.click(saveButton());

      expect(savedConfig()?.runParameters).toEqual([
        { name: "max_items", type: "number", options: [5, 10], defaultValue: 10 },
      ]);
    });
  });

  describe("given an agent declaring world", () => {
    /** @scenario "An agent editor saves a run parameter's type, options, default, required flag and description" */
    it("saves every field the user sets", async () => {
      const user = userEvent.setup();
      const { savedConfig } = workflowEditor([world]);
      await waitFor(() => expect(screen.getByTestId("run-parameter-name-0")).toHaveValue("world"));

      await user.type(screen.getByTestId("run-parameter-options-0"), "empty, busy");
      await user.type(screen.getByTestId("run-parameter-default-0"), "busy");
      await user.click(screen.getByRole("checkbox", { name: "Parameter 1 required" }));
      await user.type(screen.getByTestId("run-parameter-description-0"), "Which project state");
      await user.click(saveButton());

      expect(savedConfig()?.runParameters).toEqual([
        {
          name: "world",
          type: "string",
          options: ["empty", "busy"],
          defaultValue: "busy",
          required: true,
          description: "Which project state",
        },
      ]);
    });

    /** @scenario "Removing every run parameter in an agent editor saves an empty list" */
    it("saves an empty list once the user removes it", async () => {
      const user = userEvent.setup();
      const { savedConfig } = workflowEditor([world]);
      await waitFor(() => expect(screen.getByTestId("run-parameter-name-0")).toHaveValue("world"));

      await user.click(screen.getByTestId("remove-run-parameter-0"));
      await user.click(saveButton());

      expect(savedConfig()?.runParameters).toEqual([]);
    });

    /** @scenario "Saving an agent editor without touching its run parameters keeps the stored list" */
    it("saves the stored list unchanged when only the name changes", async () => {
      const user = userEvent.setup();
      const stored = [{ name: "world", options: ["empty", "busy"], defaultValue: "busy" }];
      const { savedConfig } = workflowEditor(stored);
      await waitFor(() => expect(screen.getByTestId("run-parameter-name-0")).toHaveValue("world"));

      await user.clear(screen.getByTestId("agent-name-input"));
      await user.type(screen.getByTestId("agent-name-input"), "Renamed");
      await user.click(saveButton());

      expect(savedConfig()?.runParameters).toEqual(stored);
    });
  });
});

describe("the HTTP and code agent editors", () => {
  /** @scenario "The HTTP, code, workflow and Scenario Connector editors each save the run parameters they show" */
  it("saves the parameter the user adds in the HTTP editor", async () => {
    const user = userEvent.setup();
    const agent = agentRow({
      id: "agent-http",
      type: "http",
      config: { name: "HTTP", url: "https://example.com/agent", method: "POST" },
    });
    const onUpdate = vi.fn<AgentHttpEditorDrawerProps["onUpdate"]>(async () => agent);
    renderWithDesignSystem(
      <AgentHttpEditorDrawer
        open
        agent={agent}
        agentId={agent.id}
        projectId="project_1"
        onClose={vi.fn()}
        onCreate={async () => agent}
        onUpdate={onUpdate}
        onTest={async () => ({ success: true })}
        renderScenarioMappings={() => null}
        renderVariables={() => null}
        renderTestPanel={() => null}
        explainTestError={() => ({ title: "Request failed" })}
        onSaveError={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("agent-name-input")).toHaveValue("Saved agent"));

    await openSection(user);
    await user.click(await screen.findByTestId("add-run-parameter-button"));
    await user.type(screen.getByTestId("run-parameter-name-0"), "world");
    await user.click(saveButton());

    await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
    expect(onUpdate.mock.calls[0]?.[0].config.runParameters).toEqual([world]);
  });

  /** @scenario "The HTTP, code, workflow and Scenario Connector editors each save the run parameters they show" */
  it("saves the parameter the user adds in the code editor", async () => {
    const user = userEvent.setup();
    const agent = agentRow({
      id: "agent-code",
      type: "code",
      config: buildCodeConfig({
        code: "def run(message):\n    return message",
        inputs: [{ identifier: "message", type: "str" }],
        outputs: [{ identifier: "output", type: "str" }],
        scenarioMappings,
      }),
    });
    const onUpdate = vi.fn<AgentCodeEditorDrawerProps["onUpdate"]>(async () => agent);
    renderWithDesignSystem(
      <AgentCodeEditorDrawer
        open
        agent={agent}
        agentId={agent.id}
        projectId="project_1"
        onClose={vi.fn()}
        onCreate={async () => agent}
        onUpdate={onUpdate}
        onError={vi.fn()}
        renderCodeEditor={() => null}
        renderCodeModal={() => null}
        renderInputs={() => null}
        renderOutputs={() => null}
        renderMappings={() => null}
        renderTestPanel={() => null}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("agent-name-input")).toHaveValue("Saved agent"));

    await openSection(user);
    await user.click(await screen.findByTestId("add-run-parameter-button"));
    await user.type(screen.getByTestId("run-parameter-name-0"), "world");
    await user.click(saveButton());

    await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
    expect(onUpdate.mock.calls[0]?.[0].config.runParameters).toEqual([world]);
  });
});
