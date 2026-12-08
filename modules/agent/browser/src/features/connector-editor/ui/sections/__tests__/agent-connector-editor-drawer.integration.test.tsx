/**
 * @vitest-environment jsdom
 * @see modules/agent/specs/scenario-connector-agent.feature
 * @see modules/agent/specs/agent-editor-width.feature
 */

import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock(
  "../../../../../behavior/agent-api.ts",
  async () => (await import("./connector-editor-doubles.test-helpers.tsx")).agentApiDouble,
);
vi.mock(
  "../../../../../ui/elements/http-body-code-editor.tsx",
  async () => (await import("./connector-editor-doubles.test-helpers.tsx")).schemaEditorDouble,
);
vi.mock(
  "@langwatch/browser-host/drawer",
  async () =>
    (
      await import("../../../../voice-editor/ui/sections/__tests__/voice-editor-doubles.test-helpers.tsx")
    ).drawerDouble,
);
vi.mock(
  "../../../../../ui/elements/workflow/code/workflow-code-editor.tsx",
  async () => (await import("./connector-editor-doubles.test-helpers.tsx")).codeEditorDouble,
);
vi.mock(
  "@langwatch/design-system/code-preview",
  async () => (await import("./connector-editor-doubles.test-helpers.tsx")).codePreviewDouble,
);

// This package runs without isolation: start from fresh modules, and leave none behind.
vi.resetModules();
afterAll(() => {
  vi.resetModules();
});
const { connectorState, createMock, refetchAgentMock, updateMock, SAVED_CONNECTOR } =
  await import("./connector-editor-doubles.test-helpers.tsx");
const { renderConnectorDrawer, resetConnectorState } =
  await import("./connector-editor.test-helpers.tsx");
const { CALL_STARTER, SETUP_STARTER, TEARDOWN_STARTER } =
  await import("../../../model/connector-starters.ts");
// After the reset, so a second editor shares the connector drawer's remembered widths.
const { AgentCodeEditorDrawer } =
  await import("../../../../../ui/sections/agent-code-editor-drawer.tsx");
const { renderWithDesignSystem } = await import("@langwatch/design-system/testing");

const CALL_CODE =
  'class Code:\n    def __call__(self, input: dict):\n        return {"reply": "hi"}\n';

/** Opens a block's code editor, replaces its code and closes the editor again. */
function writeBlock(kind: "setup" | "call" | "teardown", code: string) {
  const block = screen.getByTestId(`connector-block-${kind}`);
  fireEvent.click(within(block).getByRole("button", { name: `Edit ${kind} code` }));
  fireEvent.change(screen.getByRole("textbox", { name: "Block code" }), {
    target: { value: code },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close editor" }));
}

/** Opens the Parameters section, adds an object parameter and fills its name and schema. */
async function addEntityParameter(
  user: ReturnType<typeof userEvent.setup>,
  { name, schemaText }: { name: string; schemaText: string },
) {
  await user.click(screen.getByRole("button", { name: /Parameters/ }));
  await user.click(await screen.findByTestId("add-connector-parameter-button"));
  await user.selectOptions(screen.getByTestId("connector-parameter-kind-0"), "object");
  await user.type(screen.getByTestId("connector-parameter-name-0"), name);
  fireEvent.change(
    within(screen.getByTestId("connector-parameter-schema-0")).getByRole("textbox", {
      name: "Schema",
    }),
    { target: { value: schemaText } },
  );
}

/** A saved connector with a "tier" run parameter beside its "users" fixture type. */
const TIERED_CONNECTOR = {
  ...SAVED_CONNECTOR,
  config: {
    ...SAVED_CONNECTOR.config,
    runParameters: [{ name: "tier", type: "string", options: ["gold", "silver"] }],
  },
};

/** Opens a saved connector and waits until its form is seeded. */
async function openSaved(agent: typeof SAVED_CONNECTOR) {
  connectorState.agentById = agent;
  renderConnectorDrawer({ agentId: agent.id });
  await waitFor(() =>
    expect(screen.getByTestId<HTMLInputElement>("connector-agent-name-input").value).toBe(
      "Shop connector",
    ),
  );
}

describe("AgentConnectorEditorDrawer", () => {
  beforeEach(resetConnectorState);

  describe("given the release_scenario_connector_steps flag is off", () => {
    /** @scenario "The connector editor says connectors are not enabled while its flag is off" */
    it("shows a disabled message instead of the editor", async () => {
      connectorState.flagOn = false;
      renderConnectorDrawer();

      expect(await screen.findByTestId("connector-agents-disabled-message")).toBeInTheDocument();
      expect(screen.queryByTestId("connector-agent-name-input")).not.toBeInTheDocument();
      expect(screen.queryByTestId("save-agent-button")).not.toBeInTheDocument();
    });
  });

  describe("when a new connector is written and saved", () => {
    /** @scenario "A user writes a connector's blocks, picks its secrets and timeout, and creates it" */
    it("creates a connector agent with the call, setup, teardown, secrets and timeout", async () => {
      const user = userEvent.setup();
      connectorState.secrets = [{ name: "SHOP_ADMIN_KEY" }, { name: "OTHER_KEY" }];
      renderConnectorDrawer();

      await user.type(await screen.findByTestId("connector-agent-name-input"), "Shop connector");
      writeBlock("call", CALL_CODE);
      await user.click(screen.getByRole("button", { name: "Add setup" }));
      await user.click(screen.getByRole("button", { name: "Add teardown" }));
      await user.click(screen.getByRole("checkbox", { name: "SHOP_ADMIN_KEY" }));
      await user.type(screen.getByTestId("connector-timeout-input"), "30");
      await user.click(screen.getByTestId("save-agent-button"));

      expect(createMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        name: "Shop connector",
        type: "connector",
        config: {
          call: { language: "python", code: CALL_CODE },
          setup: { language: "python", code: SETUP_STARTER },
          teardown: { language: "python", code: TEARDOWN_STARTER },
          secretNames: ["SHOP_ADMIN_KEY"],
          timeoutMs: 30_000,
        },
      });
    });

    it("starts the call block with code that names the input it receives", async () => {
      renderConnectorDrawer();

      const call = await screen.findByTestId("connector-block-call");
      expect(call).toHaveTextContent('input["message"]');
      expect(call).toHaveTextContent('return {"reply"');
      expect(screen.getByRole("button", { name: "Add setup" })).toBeInTheDocument();
    });
  });

  describe("given a saved connector is opened", () => {
    /** @scenario "Reopening a connector loads its saved config" */
    it("loads every saved field into the form and saves it back unchanged", async () => {
      const user = userEvent.setup();
      connectorState.agentById = SAVED_CONNECTOR;
      connectorState.secrets = [{ name: "OTHER_KEY" }];
      renderConnectorDrawer({ agentId: SAVED_CONNECTOR.id });

      await waitFor(() =>
        expect(screen.getByTestId<HTMLInputElement>("connector-agent-name-input").value).toBe(
          "Shop connector",
        ),
      );
      expect(screen.getByText("Edit Scenario Connector")).toBeInTheDocument();
      expect(screen.getByTestId("connector-block-setup")).toHaveTextContent("# make the account");
      expect(screen.getByTestId("connector-block-call")).toHaveTextContent("# call the shop");
      expect(screen.getByTestId("connector-block-teardown")).toHaveTextContent(
        "# remove the account",
      );
      expect(screen.getByRole("checkbox", { name: "SHOP_ADMIN_KEY" })).toBeChecked();
      expect(screen.getByRole("checkbox", { name: "OTHER_KEY" })).not.toBeChecked();
      const parameter = screen.getByTestId("connector-parameter-0");
      expect(within(parameter).getByRole("textbox", { name: "Parameter 1 name" })).toHaveValue(
        "users",
      );
      expect(within(parameter).getByRole("combobox", { name: "Parameter 1 kind" })).toHaveValue(
        "list",
      );
      expect(screen.getByTestId<HTMLInputElement>("connector-timeout-input").value).toBe("30");

      await user.click(screen.getByTestId("save-agent-button"));

      expect(createMock).not.toHaveBeenCalled();
      expect(updateMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        id: SAVED_CONNECTOR.id,
        name: "Shop connector",
        config: SAVED_CONNECTOR.config,
      });
    });
  });

  describe("when a user declares a fixture type", () => {
    const schema = {
      type: "object",
      properties: { email: { type: "string" }, role: { type: "string", default: "member" } },
      required: [],
    };

    /** @scenario "A user declares a fixture type in the connector editor" */
    it("creates the connector with the fixture type, its list flag, description and schema", async () => {
      const user = userEvent.setup();
      renderConnectorDrawer();

      await user.type(await screen.findByTestId("connector-agent-name-input"), "Shop connector");
      await addEntityParameter(user, { name: "users", schemaText: JSON.stringify(schema) });
      await user.selectOptions(screen.getByTestId("connector-parameter-kind-0"), "list");
      await user.type(screen.getByTestId("connector-parameter-description-0"), "Shop users");
      await user.click(screen.getByTestId("save-agent-button"));

      expect(createMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        name: "Shop connector",
        type: "connector",
        config: {
          call: { language: "python", code: CALL_STARTER },
          secretNames: [],
          runParameters: [],
          fixtureTypes: [{ name: "users", list: true, description: "Shop users", schema }],
        },
      });
    });

    it("starts a new object parameter with an empty object schema", async () => {
      const user = userEvent.setup();
      renderConnectorDrawer();

      await user.click(await screen.findByRole("button", { name: /Parameters/ }));
      await user.click(await screen.findByTestId("add-connector-parameter-button"));
      await user.selectOptions(screen.getByTestId("connector-parameter-kind-0"), "object");

      expect(
        within(screen.getByTestId("connector-parameter-schema-0")).getByRole("textbox", {
          name: "Schema",
        }),
      ).toHaveValue('{"type":"object","properties":{},"required":[]}');
    });
  });

  describe("given a saved connector stored with a fixtures dataset", () => {
    /** @scenario "The connector editor offers no fixtures dataset, and a saved one is kept on save" */
    it("offers no dataset field and writes the fixturesDatasetId back on save", async () => {
      const user = userEvent.setup();
      const config = { ...SAVED_CONNECTOR.config, fixturesDatasetId: "dataset_orders" };
      connectorState.agentById = { ...SAVED_CONNECTOR, config };
      renderConnectorDrawer({ agentId: SAVED_CONNECTOR.id });

      await waitFor(() =>
        expect(screen.getByTestId<HTMLInputElement>("connector-agent-name-input").value).toBe(
          "Shop connector",
        ),
      );
      expect(screen.queryByText(/dataset/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: /dataset/i })).not.toBeInTheDocument();

      await user.click(screen.getByTestId("save-agent-button"));

      expect(updateMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        id: SAVED_CONNECTOR.id,
        name: "Shop connector",
        config,
      });
    });
  });

  describe("when a fixture type's schema is refused", () => {
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      user = userEvent.setup();
      renderConnectorDrawer();
      await user.type(await screen.findByTestId("connector-agent-name-input"), "Shop connector");
    });

    /** @scenario "An invalid fixture type schema shows its error on the row" */
    it("shows a schema that is not JSON on its row and sends nothing", async () => {
      await addEntityParameter(user, { name: "users", schemaText: '{"type": "object",' });
      await user.click(screen.getByTestId("save-agent-button"));

      expect(screen.getByTestId("connector-parameter-error-0")).toHaveTextContent(
        "The schema is not valid JSON.",
      );
      expect(createMock).not.toHaveBeenCalled();
    });

    /** @scenario "An invalid fixture type schema shows its error on the row" */
    it("shows where the schema breaks the supported keywords and sends nothing", async () => {
      await addEntityParameter(user, {
        name: "users",
        schemaText: JSON.stringify({
          type: "object",
          properties: { email: { type: "string", properties: {} } },
        }),
      });
      await user.click(screen.getByTestId("save-agent-button"));

      expect(screen.getByTestId("connector-parameter-error-0")).toHaveTextContent(
        'At properties.email.properties: Only an object schema ("type": "object") lists properties',
      );
      expect(createMock).not.toHaveBeenCalled();
    });
  });

  describe("given a saved connector with a setup block and no teardown block", () => {
    /** @scenario "Setup and teardown collapse to their title" */
    it("shows setup and teardown collapsed with whether each is added, and opens setup's code", async () => {
      const user = userEvent.setup();
      const { teardown: _teardown, ...config } = SAVED_CONNECTOR.config;
      await openSaved({ ...SAVED_CONNECTOR, config } as typeof SAVED_CONNECTOR);

      const setup = within(screen.getByTestId("connector-block-setup"));
      const teardown = within(screen.getByTestId("connector-block-teardown"));
      const setupTrigger = setup.getByRole("button", { name: /Setup/ });
      expect(setupTrigger).toHaveAttribute("aria-expanded", "false");
      expect(setupTrigger).toHaveTextContent("Added");
      expect(teardown.getByRole("button", { name: /Teardown/ })).toHaveTextContent("Not added");
      expect(setup.getByText(/# make the account/)).not.toBeVisible();
      expect(screen.getByTestId("connector-block-call")).toHaveTextContent("# call the shop");

      await user.click(setupTrigger);

      expect(setupTrigger).toHaveAttribute("aria-expanded", "true");
      expect(setup.getByText(/# make the account/)).toBeVisible();
    });
  });

  describe("given a saved connector with a tier run parameter and a users fixture type", () => {
    /** @scenario "Run parameters and fixture types show as one Parameters section" */
    it("lists tier and users in one Parameters section, with no separate headings", async () => {
      await openSaved(TIERED_CONNECTOR);

      const section = within(screen.getByTestId("connector-parameters-section"));
      expect(section.getByRole("button", { name: /Parameters/ })).toBeInTheDocument();
      expect(section.getByRole("textbox", { name: "Parameter 1 name" })).toHaveValue("users");
      expect(section.getByRole("combobox", { name: "Parameter 1 kind" })).toHaveValue("list");
      expect(section.getByRole("textbox", { name: "Parameter 2 name" })).toHaveValue("tier");
      expect(section.getByRole("combobox", { name: "Parameter 2 kind" })).toHaveValue("text");
      expect(
        section.getByRole("textbox", { name: "Parameter 2 options, comma-separated" }),
      ).toHaveValue("gold, silver");
      expect(screen.queryByText("Fixture types")).not.toBeInTheDocument();
      expect(screen.queryByText("Run parameters")).not.toBeInTheDocument();
    });

    /** @scenario "A default set in the Parameters section is saved where runs read it" */
    it("saves gold as the tier run parameter's default and the fixture types as stored", async () => {
      const user = userEvent.setup();
      await openSaved(TIERED_CONNECTOR);

      await user.selectOptions(
        screen.getByRole("combobox", { name: "Parameter 2 default" }),
        "gold",
      );
      await user.click(screen.getByTestId("save-agent-button"));

      expect(updateMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        id: SAVED_CONNECTOR.id,
        name: "Shop connector",
        config: {
          ...TIERED_CONNECTOR.config,
          runParameters: [
            { name: "tier", type: "string", options: ["gold", "silver"], defaultValue: "gold" },
          ],
        },
      });
    });

    /** @scenario "A connector saved before the merge saves back unchanged" */
    it("saves the fixture types as stored and leaves the run parameters out when untouched", async () => {
      const user = userEvent.setup();
      await openSaved(TIERED_CONNECTOR);

      await user.click(screen.getByTestId("save-agent-button"));

      const { runParameters: _kept, ...config } = TIERED_CONNECTOR.config;
      expect(updateMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        id: SAVED_CONNECTOR.id,
        name: "Shop connector",
        config,
      });
      expect(updateMock.mock.calls[0]?.[0]).toMatchObject({
        config: { fixtureTypes: SAVED_CONNECTOR.config.fixtureTypes },
      });
    });
  });

  describe("given a saved connector whose read fails", () => {
    /** @scenario "A connector whose saved config cannot be read shows the error and nothing to save" */
    it("shows the failure with Try again, and no form or Save", async () => {
      const user = userEvent.setup();
      connectorState.agentByIdError = new Error("read failed");
      renderConnectorDrawer({ agentId: SAVED_CONNECTOR.id });

      expect(await screen.findByText("Couldn't load this connector")).toBeInTheDocument();
      expect(screen.queryByTestId("connector-agent-name-input")).not.toBeInTheDocument();
      expect(screen.queryByTestId("save-agent-button")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Try again" }));

      expect(refetchAgentMock).toHaveBeenCalledOnce();
    });
  });

  describe("given a save is in flight", () => {
    /** @scenario "A connector editor cannot be closed while its save is in flight" */
    it("disables Cancel and the drawer's close button", async () => {
      connectorState.savePending = true;
      renderConnectorDrawer();

      expect(await screen.findByRole("button", { name: "Cancel" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    });
  });

  describe("when a save answers", () => {
    type Saved = { id: string; name: string };

    /** Holds the next update back until the test answers it. */
    function holdUpdate() {
      let answer: (agent: Saved) => void = () => undefined;
      updateMock.mockImplementationOnce(
        () =>
          new Promise<Saved>((resolve) => {
            answer = resolve;
          }),
      );
      return (agent: Saved) => answer(agent);
    }

    let answer: (agent: Saved) => void;
    let onSave: Mock<() => void>;
    let onClose: Mock<() => void>;

    beforeEach(() => {
      answer = holdUpdate();
      onSave = vi.fn<() => void>();
      onClose = vi.fn<() => void>();
    });

    async function saveSavedConnector(props: { onSave: () => void; onClose: () => void }) {
      const user = userEvent.setup();
      connectorState.agentById = SAVED_CONNECTOR;
      const drawer = renderConnectorDrawer({ agentId: SAVED_CONNECTOR.id, ...props });
      await waitFor(() =>
        expect(screen.getByTestId<HTMLInputElement>("connector-agent-name-input").value).toBe(
          "Shop connector",
        ),
      );
      await user.click(screen.getByTestId("save-agent-button"));
      return drawer;
    }

    /** @scenario "A connector save that answers after its editor closed closes nothing" */
    it("calls neither onSave nor onClose when its editor closed first", async () => {
      const drawer = await saveSavedConnector({ onSave, onClose });

      drawer.rerender({ open: false });
      answer(SAVED_CONNECTOR);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(updateMock).toHaveBeenCalledOnce();
      expect(onSave).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    /** @scenario "A connector save that answers after its editor closed closes nothing" */
    it("closes its editor and reports the agent while the editor is still open", async () => {
      await saveSavedConnector({ onSave, onClose });

      answer(SAVED_CONNECTOR);

      await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      expect(onSave).toHaveBeenCalledExactlyOnceWith(SAVED_CONNECTOR);
    });
  });

  describe("when the form would store a config the connector schema refuses", () => {
    /** @scenario "A connector with no call code is not saved" */
    it("shows the call block's error and sends nothing when the call code is empty", async () => {
      const user = userEvent.setup();
      renderConnectorDrawer();

      await user.type(await screen.findByTestId("connector-agent-name-input"), "Shop connector");
      writeBlock("call", "   ");
      await user.click(screen.getByTestId("save-agent-button"));

      expect(
        within(screen.getByTestId("connector-block-call")).getByText(
          "A connector block needs code.",
        ),
      ).toBeInTheDocument();
      expect(createMock).not.toHaveBeenCalled();
    });

    /** @scenario "A connector naming a secret outside the secret name pattern is not saved" */
    it("shows the secrets error and sends nothing when a picked name breaks the pattern", async () => {
      const user = userEvent.setup();
      connectorState.secrets = [{ name: "legacy_token" }];
      renderConnectorDrawer();

      await user.type(await screen.findByTestId("connector-agent-name-input"), "Shop connector");
      await user.click(screen.getByRole("checkbox", { name: "legacy_token" }));
      await user.click(screen.getByTestId("save-agent-button"));

      expect(
        within(screen.getByTestId("connector-secrets-field")).getByText(
          "A secret name is capital letters, digits and underscores, starting with a letter.",
        ),
      ).toBeInTheDocument();
      expect(createMock).not.toHaveBeenCalled();
    });

    it("asks for a name and sends nothing when the name is empty", async () => {
      const user = userEvent.setup();
      renderConnectorDrawer();

      await user.click(await screen.findByTestId("save-agent-button"));

      expect(screen.getByText("Name is required")).toBeInTheDocument();
      expect(createMock).not.toHaveBeenCalled();
    });
  });

  describe("when the reader widens the editor from its left edge", () => {
    /** @scenario "An agent editor drawer can be resized and remembers the shared width" */
    it("widens, and another agent editor drawer opens at that width", async () => {
      renderConnectorDrawer();
      const edge = await screen.findByRole("separator", { name: "Resize drawer" });
      const wider = Number(edge.getAttribute("aria-valuenow")) + 16;

      fireEvent.keyDown(edge, { key: "ArrowLeft" });

      expect(edge).toHaveAttribute("aria-valuenow", String(wider));
      cleanup();
      renderWithDesignSystem(
        <AgentCodeEditorDrawer
          open
          onClose={vi.fn()}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onError={vi.fn()}
          renderCodeEditor={() => null}
          renderCodeModal={() => null}
          renderInputs={() => null}
          renderOutputs={() => null}
          renderMappings={() => null}
          renderTestPanel={() => null}
        />,
      );
      expect(screen.getByRole("separator", { name: "Resize drawer" })).toHaveAttribute(
        "aria-valuenow",
        String(wider),
      );
    });
  });
});
