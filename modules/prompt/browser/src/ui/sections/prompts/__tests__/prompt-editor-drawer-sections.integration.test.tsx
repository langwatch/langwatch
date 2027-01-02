/**
 * @vitest-environment jsdom
 * The two editing sections of the prompt editor, rendered headless with
 * only the host seams stubbed, so the composition under test is the real one.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({
    closeDrawer: vi.fn(),
    openDrawer: vi.fn(),
    canGoBack: false,
    goBack: vi.fn(),
  }),
  useDrawerParams: () => ({}),
  getComplexProps: () => ({}),
  getFlowCallbacks: () => void 0,
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project-1", defaultModel: "openai/gpt-5-mini" },
    organization: { id: "organization-1" },
    team: { id: "team-1" },
  }),
}));

vi.mock("@langwatch/browser-host/lent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLentHooks: () => ({ openLiteMemberRestriction: vi.fn() }),
}));

vi.mock("../../../../features/model-selection/behavior/use-model-providers-settings.ts", () => ({
  useModelProvidersSettings: () => ({
    modelMetadata: {
      "openai/gpt-5-mini": {
        name: "gpt-5-mini",
        contextLength: 128000,
        maxCompletionTokens: 16384,
      },
    },
    isLoading: false,
  }),
}));

vi.mock("../../../../behavior/use-prompt-project.ts", () => ({
  usePromptProject: () => ({
    project: { id: "project-1", slug: "demo" },
    projectId: "project-1",
    organizationId: "organization-1",
    teamId: "team-1",
    hasPermission: () => true,
  }),
}));

vi.mock("../../../../features/model-selection/behavior/use-model-limits.ts", () => ({
  useModelLimits: () => ({ limits: null }),
}));

vi.mock("../../../elements/workflow/studio-drawer-footer.tsx", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRegisterDrawerFooter: () => void 0,
}));

// The model control the sticky header carries, stubbed to something nameable:
// what the header scenario is about is where the control sits, not which models
// the project has configured.
vi.mock("../../prompt-studio/fields/model-select-field-mini.tsx", () => ({
  ModelSelectFieldMini: () => <button data-testid="model-select">gpt-5-mini</button>,
}));

vi.mock("../../../../behavior/use-latest-prompt-version.ts", () => ({
  useLatestPromptVersion: () => ({ data: void 0, isLoading: false }),
}));

const idleQuery = { data: void 0, isLoading: false, error: null, refetch: vi.fn() };
const idleMutation = () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false });

vi.mock("../../../../behavior/prompt-api.ts", () => ({
  promptApi: {
    useUtils: () => ({ prompts: { getByIdOrHandle: { invalidate: vi.fn() } } }),
    modelProvider: {
      getResolvedDefault: { useQuery: () => idleQuery },
      getAllForProject: { useQuery: () => idleQuery },
      listAllForProjectForFrontend: { useQuery: () => idleQuery },
    },
    llmModelCost: { getModelLimits: { useQuery: () => idleQuery } },
  },
}));
vi.mock("@langwatch/prompt-client", () => ({
  PromptEditorDrawerToken: { key: "promptEditor" },
  promptClient: {
    useUtils: () => ({ prompts: { getByIdOrHandle: { invalidate: vi.fn() } } }),
    prompts: {
      getByIdOrHandle: { useQuery: () => idleQuery },
      create: { useMutation: idleMutation },
      update: { useMutation: idleMutation },
      updateHandle: { useMutation: idleMutation },
    },
  },
}));

const { PromptEditorDrawer } = await import("../prompt-editor-drawer.tsx");

function renderEditor(props: Partial<ComponentProps<typeof PromptEditorDrawer>> = {}) {
  return renderWithDesignSystem(<PromptEditorDrawer headless {...props} />);
}

afterEach(() => {
  cleanup();
});

describe("given a prompt open in the prompt editor", () => {
  describe("when the editor renders", () => {
    /** @scenario "Outputs section renders below the inputs section" */
    it("puts the Outputs section below the inputs, where the response is shaped", () => {
      renderEditor();

      const variables = screen.getByText("Variables");
      const outputs = screen.getByText("Outputs");

      expect(
        variables.compareDocumentPosition(outputs) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    /**
     * @scenario "The model selector header stays opaque above scrolling messages"
     *
     * The model selector rides in a sticky header over the messages. Without a
     * solid background the messages scrolled through it and the two read as one
     * smear. jsdom resolves no custom property, so what is pinned here is that
     * the header is sticky, holds the selector, and carries a background token
     * at all — deleting the prop leaves the rule unset and fails this.
     */
    it("pins the model selector in a sticky header that paints its own background", () => {
      renderEditor();

      const header = screen.getByTestId("prompt-editor-sticky-header");

      expect(header).toContainElement(screen.getByTestId("model-select"));
      const style = getComputedStyle(header);
      expect(style.position).toBe("sticky");
      expect((style.background || "").trim()).toMatch(/var\(--chakra-colors-/);
    });

    /** @scenario "Inputs section shows the Add button in the prompt editor" */
    it("offers an Add button on the inputs section, so adding is one click away", () => {
      renderEditor();

      expect(screen.getByTestId("add-variable-button")).toBeTruthy();
    });
  });

  describe("when an input is added through the Add button", () => {
    /** @scenario "Input added via the Add button is usable in the template" */
    it("lands a typed variable in the section, ready to name in the template", async () => {
      const user = userEvent.setup();
      renderEditor();

      await user.click(screen.getByTestId("add-variable-button"));
      await user.click(await screen.findByRole("menuitem", { name: /Text/ }));

      // The default "input" variable already exists, so the new one dedupes
      // to input_1 and opens with its name field in edit, ready to rename.
      expect(await screen.findByTestId("variable-name-input-input_1")).toHaveValue("input_1");
    });
  });
});

describe("given a studio node whose library prompt is not in this project", () => {
  describe("when the prompt drawer is opened for the node", () => {
    /** @scenario "A node whose library prompt is missing shows its inline config" */
    it("opens on the node's own inline config rather than an empty new prompt", async () => {
      // The prompt read answers nothing for this id — the imported-workflow
      // case. Without the fallback the author met a blank form and the node's
      // real prompt was one save away from being overwritten with it.
      renderEditor({
        promptId: "missing-prompt",
        inlineConfigFallback: {
          llm: { model: "openai/gpt-5-mini" },
          messages: [{ role: "system", content: "INLINE-FALLBACK-CONTENT" }],
          inputs: [{ identifier: "question", type: "str" }],
          outputs: [{ identifier: "answer", type: "str" }],
        },
      });

      expect(await screen.findByDisplayValue("INLINE-FALLBACK-CONTENT")).toBeTruthy();
      expect(await screen.findByText("question")).toBeTruthy();
      expect(await screen.findByText("answer")).toBeTruthy();
    });
  });
});

describe("given a prompt whose template names a variable it does not declare", () => {
  describe("when the variable is created from the warning", () => {
    it("clears the undefined-variables warning", async () => {
      const user = userEvent.setup();
      renderEditor({
        promptId: "missing-prompt",
        inlineConfigFallback: {
          llm: { model: "openai/gpt-5-mini" },
          messages: [{ role: "system", content: "Answer {{question}}" }],
          inputs: [],
          outputs: [{ identifier: "answer", type: "str" }],
        },
      });

      const banner = await screen.findByTestId("undefined-variables-banner");
      expect(banner).toHaveTextContent("Undefined variables: question");

      await user.click(screen.getByTestId("create-missing-variable-button"));

      expect(screen.queryByTestId("undefined-variables-banner")).toBeNull();
    });
  });
});
