/**
 * @vitest-environment jsdom
 * @see modules/agent/specs/scenario-connector-agent.feature
 * @see modules/agent/specs/agent-editor-width.feature
 */

import type { ConnectorInputSchemaDerivation } from "@langwatch/agent-contract";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock(
  "../../../../../behavior/agent-api.ts",
  async () => (await import("./connector-editor-doubles.test-helpers.tsx")).agentApiDouble,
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
const { connectorState, createMock, deriveMock, refetchAgentMock, updateMock, SAVED_CONNECTOR } =
  await import("./connector-editor-doubles.test-helpers.tsx");
const { renderConnectorDrawer, resetConnectorState } =
  await import("./connector-editor.test-helpers.tsx");
// After the reset, so a second editor shares the connector drawer's remembered widths.
const { AgentCodeEditorDrawer } =
  await import("../../../../../ui/sections/agent-code-editor-drawer.tsx");
const { renderWithDesignSystem } = await import("@langwatch/design-system/testing");

const SETUP_CODE =
  'class Code:\n    def __call__(self, input: dict):\n        return {"state": {"id": 1}}\n';
const TEARDOWN_CODE = "class Code:\n    def __call__(self, input: dict):\n        return {}\n";
const CALL_CODE =
  'class Code:\n    def __call__(self, input: dict):\n        return {"reply": "hi"}\n';

const TITLE_BY_KIND = { setup: "Setup", call: "Call", teardown: "Teardown" } as const;

/** Opens a block's code editor, replaces its code and closes the editor again. */
function writeBlock(kind: "setup" | "call" | "teardown", code: string) {
  const block = screen.getByTestId(`connector-block-${kind}`);
  fireEvent.click(within(block).getByRole("button", { name: `Edit ${TITLE_BY_KIND[kind]}` }));
  expect(screen.getByTestId("code-editor-title")).toHaveTextContent(`${kind}.py`);
  fireEvent.change(screen.getByRole("textbox", { name: "Block code" }), {
    target: { value: code },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close editor" }));
}

/** The Parameters section, where the editor lists what the code declares. */
function parametersSection() {
  return within(screen.getByTestId("connector-parameters-section"));
}

/** The tier row: its name and default, its options and the blocks that use it in the info label. */
async function expectTierRow(section: ReturnType<typeof parametersSection>) {
  const tier = within(await section.findByTestId("input-schema-row-tier"));
  expect(tier.getByTestId("input-schema-name-tier")).toHaveTextContent("tier");
  expect(tier.getByText("free")).toBeInTheDocument();
  expect(
    tier.getByRole("button", { name: "One of free, gold. Used by Setup, Call." }),
  ).toBeInTheDocument();
}

/** A tier the blocks' code types as Literal["free", "gold"] = "free", used by setup and call. */
const TIER_SCHEMA = {
  type: "object",
  properties: { tier: { type: "string", enum: ["free", "gold"], default: "free" } },
};
const TIER_USED_BY: Record<string, ("setup" | "call" | "teardown")[]> = { tier: ["setup", "call"] };
const TIER_DERIVED: ConnectorInputSchemaDerivation = {
  status: "derived",
  blocks: {},
  inputSchema: TIER_SCHEMA,
  usedBy: TIER_USED_BY,
};

const TYPED_CALL_CODE = `from typing import Literal


class Code:
    def __call__(self, input: dict, tier: Literal["free", "gold"] = "free"):
        return {"reply": tier}
`;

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
      writeBlock("setup", SETUP_CODE);
      writeBlock("teardown", TEARDOWN_CODE);
      await user.click(screen.getByRole("checkbox", { name: "SHOP_ADMIN_KEY" }));
      await user.type(screen.getByTestId("connector-timeout-input"), "30");
      await user.click(screen.getByTestId("save-agent-button"));

      expect(createMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        name: "Shop connector",
        type: "connector",
        config: {
          call: { language: "python", code: CALL_CODE },
          setup: { language: "python", code: SETUP_CODE },
          teardown: { language: "python", code: TEARDOWN_CODE },
          secretNames: ["SHOP_ADMIN_KEY"],
          timeoutMs: 30_000,
        },
      });
    });

    it("starts the call block with code that names the input it receives", async () => {
      const user = userEvent.setup();
      renderConnectorDrawer();

      const call = await screen.findByTestId("connector-block-call");
      expect(call).toHaveTextContent("input: CallInput");
      expect(call).toHaveTextContent('return {"reply"');

      await user.click(
        within(call).getByRole("button", { name: /^Show \d+ lines above in call code$/ }),
      );
      expect(call).toHaveTextContent("message: str");
    });

    /** @scenario "An untouched setup or teardown does not run" */
    it("saves only the call block while setup and teardown are untouched", async () => {
      const user = userEvent.setup();
      renderConnectorDrawer();

      await user.type(await screen.findByTestId("connector-agent-name-input"), "Shop connector");
      writeBlock("call", CALL_CODE);
      await user.click(screen.getByTestId("save-agent-button"));

      expect(createMock).toHaveBeenCalledExactlyOnceWith({
        projectId: "test-project",
        name: "Shop connector",
        type: "connector",
        config: { call: { language: "python", code: CALL_CODE }, secretNames: [] },
      });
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
      expect(screen.getByText("Edit scenario connector")).toBeInTheDocument();
      expect(screen.getByTestId("connector-block-setup")).toHaveTextContent("# make the account");
      expect(screen.getByTestId("connector-block-call")).toHaveTextContent("# call the shop");
      expect(screen.getByTestId("connector-block-teardown")).toHaveTextContent(
        "# remove the account",
      );
      expect(screen.getByRole("checkbox", { name: "SHOP_ADMIN_KEY" })).toBeChecked();
      expect(screen.getByRole("checkbox", { name: "OTHER_KEY" })).not.toBeChecked();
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

  describe("given a saved connector with a written setup and no teardown block", () => {
    /** @scenario "Every block collapses to its title, Call open by default" */
    it("opens call and the written setup, keeps teardown collapsed, and collapses on demand", async () => {
      const user = userEvent.setup();
      const { teardown: _teardown, ...config } = SAVED_CONNECTOR.config;
      await openSaved({ ...SAVED_CONNECTOR, config } as typeof SAVED_CONNECTOR);

      const setup = within(screen.getByTestId("connector-block-setup"));
      const call = within(screen.getByTestId("connector-block-call"));
      const teardown = within(screen.getByTestId("connector-block-teardown"));
      const callTrigger = call.getByRole("button", { name: "Collapse Call" });
      const teardownTrigger = teardown.getByRole("button", { name: "Expand Teardown" });
      expect(setup.getByText("1")).toBeVisible();
      expect(setup.getByText("Creates test data before the run")).toBeVisible();
      expect(setup.getByRole("button", { name: "Edit Setup" })).toHaveTextContent("Edit");
      expect(setup.getByText(/# make the account/)).toBeVisible();
      expect(call.getByText("Sends each message to your agent")).toBeVisible();
      expect(callTrigger).toHaveAttribute("aria-expanded", "true");
      expect(call.getByText(/# call the shop/)).toBeVisible();
      expect(teardownTrigger).toHaveAttribute("aria-expanded", "false");

      await user.click(teardownTrigger);
      expect(teardownTrigger).toHaveAttribute("aria-expanded", "true");
      expect(teardown.getByText(/Remove what setup made/)).toBeVisible();

      await user.click(callTrigger);
      await waitFor(() => expect(callTrigger).toHaveAttribute("aria-expanded", "false"));
      expect(call.getByText(/# call the shop/)).not.toBeVisible();
    });

    /** @scenario "Setup and teardown are always there as pass-throughs" */
    it("shows the pass-through starter for the missing teardown, with Edit and no Add or Remove", async () => {
      const { teardown: _teardown, ...config } = SAVED_CONNECTOR.config;
      await openSaved({ ...SAVED_CONNECTOR, config } as typeof SAVED_CONNECTOR);

      const teardown = within(screen.getByTestId("connector-block-teardown"));
      expect(teardown.getByText("Cleans up after the run")).toBeInTheDocument();
      expect(teardown.getByRole("button", { name: "Edit Teardown" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Add / })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
      expect(teardown.getByText(/Remove what setup made/)).toBeInTheDocument();
    });
  });

  describe("given a saved connector whose call block is longer than its preview", () => {
    const LONG_CALL_CODE = [
      "import os",
      "import json",
      "",
      "class Code:",
      "    def __call__(self, input: dict):",
      ...Array.from({ length: 8 }, (_, index) => `        step_${index + 1}()`),
    ].join("\n");
    const LONG_CONNECTOR = {
      ...SAVED_CONNECTOR,
      config: { ...SAVED_CONNECTOR.config, call: { language: "python", code: LONG_CALL_CODE } },
    };
    const callBlock = () => within(screen.getByTestId("connector-block-call"));

    /** @scenario "A trimmed preview says how many lines are hidden and expands in place" */
    it("says how many lines are hidden each side and opens each side in place", async () => {
      const user = userEvent.setup();
      await openSaved(LONG_CONNECTOR);

      const above = callBlock().getByRole("button", { name: "Show 4 lines above in call code" });
      const below = callBlock().getByRole("button", { name: "Show 4 more lines in call code" });
      expect(above).toHaveTextContent("Show 4 lines above");
      expect(below).toHaveTextContent("Show 4 more lines");
      expect(callBlock().queryByText(/import os/)).not.toBeInTheDocument();
      expect(callBlock().queryByText(/step_8/)).not.toBeInTheDocument();

      await user.click(above);
      expect(callBlock().getByText(/import os/)).toBeInTheDocument();
      expect(callBlock().queryByRole("button", { name: /lines above/ })).not.toBeInTheDocument();
      expect(callBlock().getByRole("button", { name: /Show 4 more lines/ })).toBeInTheDocument();

      await user.click(callBlock().getByRole("button", { name: /Show 4 more lines/ }));
      expect(callBlock().getByText(/step_8/)).toBeInTheDocument();
      expect(callBlock().queryByRole("button", { name: /Show \d+/ })).not.toBeInTheDocument();

      await user.click(callBlock().getByRole("button", { name: "Show fewer lines in call code" }));
      expect(callBlock().queryByText(/import os/)).not.toBeInTheDocument();
      expect(callBlock().getByRole("button", { name: /Show 4 lines above/ })).toBeInTheDocument();
      expect(callBlock().queryByRole("button", { name: /Show fewer/ })).not.toBeInTheDocument();
    });

    /** @scenario "A trimmed preview says how many lines are hidden and expands in place" */
    it("shows no expand row for a block that fits its preview", async () => {
      await openSaved(SAVED_CONNECTOR);

      expect(screen.queryByRole("button", { name: /Show \d+/ })).not.toBeInTheDocument();
    });

    /** @scenario "A trimmed preview says how many lines are hidden and expands in place" */
    it("folds back to the trimmed window when the block's code changes", async () => {
      const user = userEvent.setup();
      await openSaved(LONG_CONNECTOR);
      await user.click(callBlock().getByRole("button", { name: /lines above/ }));
      expect(callBlock().getByText(/import os/)).toBeInTheDocument();

      writeBlock("call", `${LONG_CALL_CODE}\n        step_9()`);

      expect(callBlock().queryByText(/import os/)).not.toBeInTheDocument();
      expect(callBlock().getByRole("button", { name: /Show 4 lines above/ })).toBeInTheDocument();
    });

    /** @scenario "Clicking a block's code opens its editor" */
    it("opens the block's editor on a click in its code, but not on Copy", async () => {
      const user = userEvent.setup();
      await openSaved(LONG_CONNECTOR);

      await user.click(callBlock().getByRole("button", { name: /^Copy/ }));
      expect(screen.queryByRole("textbox", { name: "Block code" })).not.toBeInTheDocument();

      await user.click(screen.getByTestId("connector-block-code-call"));
      expect(screen.getByRole("textbox", { name: "Block code" })).toHaveValue(LONG_CALL_CODE);
    });

    /** @scenario "Clicking a block's code opens its editor" */
    it("does not open the editor when the click ends a text selection", async () => {
      await openSaved(LONG_CONNECTOR);
      const code = screen.getByTestId("connector-block-code-call");
      window.getSelection()?.selectAllChildren(code);

      fireEvent.click(code);

      expect(screen.queryByRole("textbox", { name: "Block code" })).not.toBeInTheDocument();
      window.getSelection()?.removeAllRanges();
    });
  });

  describe("when a user types a parameter in the blocks' code", () => {
    /** @scenario "Parameters show read-only from the code with Used by" */
    it("derives the unsaved blocks on closing the code editor and lists tier with its blocks", async () => {
      renderConnectorDrawer();
      await screen.findByTestId("connector-block-setup");
      connectorState.derivation = TIER_DERIVED;

      writeBlock("call", TYPED_CALL_CODE);

      await waitFor(() =>
        expect(deriveMock).toHaveBeenLastCalledWith({
          projectId: "test-project",
          call: { language: "python", code: TYPED_CALL_CODE },
        }),
      );
      const section = parametersSection();
      await expectTierRow(section);
      expect(
        section.getByText("Defaults come from your code; override per scenario."),
      ).toBeVisible();
      expect(section.queryByRole("textbox")).not.toBeInTheDocument();
      expect(section.queryByRole("combobox")).not.toBeInTheDocument();
    });
  });

  describe("given a saved typed connector whose call code stops parsing", () => {
    const TYPED_CONNECTOR = {
      ...SAVED_CONNECTOR,
      config: {
        ...SAVED_CONNECTOR.config,
        inputSchema: TIER_SCHEMA,
        inputSchemaUsedBy: TIER_USED_BY,
      },
    };

    /** @scenario "A code error shows at the block it names, with its line" */
    it("shows the error at the call block with its line, still listing tier", async () => {
      connectorState.derivation = TIER_DERIVED;
      await openSaved(TYPED_CONNECTOR);
      await waitFor(() => expect(deriveMock).toHaveBeenCalledOnce());
      connectorState.derivation = {
        status: "failed",
        issue: {
          reason: "code_error",
          block: "call",
          line: 3,
          message: "SyntaxError: invalid syntax",
        },
      };

      writeBlock("call", "class Code:\n    def __call__(self, input: dict\n        return {}\n");

      const error = await within(screen.getByTestId("connector-block-call")).findByRole("alert");
      expect(error).toHaveTextContent("Line 3: SyntaxError: invalid syntax.");
      expect(
        within(screen.getByTestId("connector-block-call")).getByRole("button", {
          name: "Fix Call in editor",
        }),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("connector-parameters-issue")).not.toBeInTheDocument();
      expect(parametersSection().getByTestId("connector-parameters-stale")).toHaveTextContent(
        "Showing the last parameters read.",
      );
      await expectTierRow(parametersSection());
    });

    /** @scenario "A block's error opens it once, then the reader's toggle wins" */
    it("opens a collapsed block when its error appears, then lets the reader collapse it", async () => {
      const user = userEvent.setup();
      connectorState.derivation = TIER_DERIVED;
      await openSaved(TYPED_CONNECTOR);
      await waitFor(() => expect(deriveMock).toHaveBeenCalledOnce());
      await user.click(screen.getByRole("button", { name: "Collapse Teardown" }));
      connectorState.derivation = {
        status: "failed",
        issue: { reason: "code_error", block: "teardown", line: 2, message: "NameError: x" },
      };

      writeBlock("teardown", "class Code:\n    def __call__(self, input: dict):\n        x\n");

      const trigger = await screen.findByRole("button", { name: "Collapse Teardown" });
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      await user.click(trigger);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Expand Teardown" })).toHaveAttribute(
          "aria-expanded",
          "false",
        ),
      );
    });
  });

  describe("given a new connector whose code has an error and no parameters were read before", () => {
    /** @scenario "A code error with no earlier parameters says only the error" */
    it("says only the error, with no last-parameters sentence and no empty hint", async () => {
      renderConnectorDrawer();
      await screen.findByTestId("connector-block-setup");
      connectorState.derivation = {
        status: "failed",
        issue: {
          reason: "code_error",
          block: "setup",
          line: 71,
          message: "NameError: name 'Missing' is not defined",
        },
      };

      writeBlock("setup", "class Code:\n    def __call__(self, input: dict):\n        Missing\n");

      const error = await within(screen.getByTestId("connector-block-setup")).findByRole("alert");
      expect(error).toHaveTextContent("Line 71: NameError: name 'Missing' is not defined.");
      expect(screen.queryByTestId("connector-parameters-stale")).not.toBeInTheDocument();
      expect(
        parametersSection().queryByTestId("connector-parameters-empty"),
      ).not.toBeInTheDocument();
    });
  });

  describe("given a new connector whose blocks declare no parameters", () => {
    /** @scenario "No hand-written schema editor" */
    it("offers nothing to add or edit a parameter with, only how to declare one in code", async () => {
      renderConnectorDrawer();

      const section = within(await screen.findByTestId("connector-parameters-section"));
      expect(section.getByTestId("connector-parameters-empty")).toHaveTextContent(
        'def __call__(self, input: dict, tier: Literal["free", "gold"] = "free")',
      );
      expect(section.queryByRole("button")).not.toBeInTheDocument();
      expect(section.queryByRole("textbox")).not.toBeInTheDocument();
      expect(section.queryByRole("combobox")).not.toBeInTheDocument();
      expect(screen.queryByText(/What one of these is/)).not.toBeInTheDocument();
      expect(screen.queryByTestId("add-connector-parameter-button")).not.toBeInTheDocument();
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
