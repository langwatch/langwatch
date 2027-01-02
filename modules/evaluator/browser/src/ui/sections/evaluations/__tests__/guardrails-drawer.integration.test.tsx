/**
 * @vitest-environment jsdom
 * @see specs/monitors/guardrails-drawer.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { Evaluator } from "@langwatch/evaluator-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearGuardrailsDrawerState, GuardrailsDrawer } from "../guardrails-drawer.tsx";

const mockCloseDrawer = vi.fn();
const mockOpenDrawer = vi.fn();
const mockGoBack = vi.fn();
let registeredOnSelect: ((evaluator: Evaluator) => void) | undefined;

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    closeDrawer: mockCloseDrawer,
    openDrawer: mockOpenDrawer,
    canGoBack: false,
    goBack: mockGoBack,
  }),
  setFlowCallbacks: (_key: string, callbacks: { onSelect: (evaluator: Evaluator) => void }) => {
    registeredOnSelect = callbacks.onSelect;
  },
}));

let editorFlag = false;
let blockFlag = false;
const FLAGS: Record<string, () => boolean> = {
  release_online_evaluations_editor: () => editorFlag,
  release_guardrails_block_unjudged: () => blockFlag,
};
vi.mock("@langwatch/browser-host/feature-flag", () => ({
  useUiFlags: () => ({
    flag: ({ name }: { name: string }) => FLAGS[name]?.(),
  }),
}));

const PII_CHECK: Evaluator = {
  id: "evaluator-1",
  projectId: "test-project-id",
  name: "PII Check",
  slug: "pii-check-abc12",
  type: "evaluator",
  config: { evaluatorType: "langevals/pii_detection" },
  workflowId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: new Date("2025-01-10T10:00:00Z"),
  updatedAt: new Date("2025-01-15T10:00:00Z"),
};

const selectEvaluator = async (user: ReturnType<typeof userEvent.setup>, evaluator: Evaluator) => {
  await user.click(screen.getByText("Select Evaluator"));
  expect(registeredOnSelect).toBeDefined();
  registeredOnSelect!(evaluator);
};

describe("GuardrailsDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearGuardrailsDrawerState();
    registeredOnSelect = undefined;
    editorFlag = false;
    blockFlag = false;
  });

  afterEach(() => {
    cleanup();
  });

  const renderDrawer = () => renderWithDesignSystem(<GuardrailsDrawer open={true} />);

  describe("given the evaluator list is open for guardrail setup", () => {
    describe("when I select an evaluator with a slug", () => {
      /** @scenario "Select existing evaluator for guardrail" */
      it("shows code integration referencing that evaluator's slug", async () => {
        const user = userEvent.setup();
        renderDrawer();

        await selectEvaluator(user, PII_CHECK);

        await waitFor(() => {
          expect(document.body.textContent).toContain('"evaluators/pii-check-abc12"');
        });
      });
    });
  });

  describe("given the guardrails code block is displayed", () => {
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      user = userEvent.setup();
      renderDrawer();
      await selectEvaluator(user, PII_CHECK);
    });

    /** @scenario "Python code shows async by default" */
    it("shows the Python async SDK usage by default", async () => {
      await waitFor(() => {
        expect(screen.getByText("Python (async)")).toBeInTheDocument();
      });
      // The highlighter splits a line over several elements once it has loaded.
      expect(document.body).toHaveTextContent(/async_evaluate/);
      expect(document.body).toHaveTextContent(/async def llm_step/);
    });

    /** @scenario "Copy code to clipboard" */
    it("copies the code to the clipboard when the copy button is clicked", async () => {
      const copyButton = await screen.findByRole("button", { name: "Copy code" });
      await user.click(copyButton);

      await waitFor(async () => {
        expect(await navigator.clipboard.readText()).toContain("pii-check-abc12");
      });
    });

    /** @scenario "Project-specific API endpoint" */
    it("draws the cURL tab in the shared Shiki window with this install's own base URL", async () => {
      const container = document.body;
      await screen.findByText("Python (async)");
      await user.selectOptions(container.querySelector("select")!, "bash");

      await waitFor(() => expect(container.querySelector("pre.shiki")).not.toBeNull());
      expect(container.textContent).toContain(
        `${window.location.origin}/api/evaluations/evaluators/pii-check-abc12/evaluate`,
      );
      expect(container.textContent).not.toContain("app.langwatch.ai");
    });

    /** @scenario "Every snippet language calls the saved evaluator path" */
    it.each([
      ["python-async", '"evaluators/pii-check-abc12"'],
      ["python", '"evaluators/pii-check-abc12"'],
      ["typescript", '"evaluators/pii-check-abc12"'],
      ["go", "/api/evaluations/evaluators/pii-check-abc12/evaluate"],
      ["bash", "/api/evaluations/evaluators/pii-check-abc12/evaluate"],
    ])("calls the saved evaluator path in the %s snippet", async (language, expected) => {
      const container = document.body;
      await screen.findByText("Python (async)");
      await user.selectOptions(container.querySelector("select")!, language);

      await waitFor(() => expect(container.textContent).toContain(expected));
      expect(container.textContent).not.toMatch(/evaluations\/pii-check-abc12\//);
      expect(container.textContent).not.toContain('"pii-check-abc12"');
    });

    /** @scenario "API key placeholder in code" */
    it("includes a placeholder for the API key rather than a literal secret", async () => {
      await waitFor(() => {
        expect(screen.getByText("LANGWATCH_API_KEY")).toBeInTheDocument();
      });
    });
  });

  describe("given the guardrails code is displayed", () => {
    describe("when I click Close", () => {
      /** @scenario "Close without saving" */
      it("closes the drawer without creating a monitor", async () => {
        const user = userEvent.setup();
        renderDrawer();
        await selectEvaluator(user, PII_CHECK);

        const closeButtons = screen.getAllByRole("button", { name: "Close" });
        await user.click(closeButtons[closeButtons.length - 1]!);

        expect(mockCloseDrawer).toHaveBeenCalledOnce();
      });
    });
  });

  describe("given release_online_evaluations_editor is on", () => {
    const judgeAsking = (prompt: string): Evaluator => ({
      ...PII_CHECK,
      name: "Refund policy",
      slug: "refund-policy",
      config: { evaluatorType: "langevals/llm_boolean", settings: { prompt } },
    });

    const open = async (evaluator: Evaluator) => {
      editorFlag = true;
      const user = userEvent.setup();
      renderDrawer();
      await selectEvaluator(user, evaluator);
      return user;
    };

    /** @scenario "The snippets send the variables the evaluator reads" */
    it.each(["python-async", "python", "typescript", "go", "bash"])(
      "sends the variables the prompt names in the %s snippet",
      async (language) => {
        const user = await open(judgeAsking("Is {{output}} right for {{order}}?"));
        await screen.findByText("Python (async)");
        await user.selectOptions(document.body.querySelector("select")!, language);

        await waitFor(() => expect(document.body.textContent).toMatch(/"?order"?: /));
        expect(document.body.textContent).toMatch(/"?output"?: /);
      },
    );

    /** @scenario "An evaluator that reads the conversation is sent a thread" */
    it("sends the thread's id for a prompt that names the conversation", async () => {
      blockFlag = true;
      await open(judgeAsking("Did the agent help? {{conversation}}"));

      await waitFor(() => expect(document.body.textContent).toContain("thread_id=thread_id"));
      expect(document.body.textContent).not.toContain('"conversation"');
      expect(document.body.textContent).toContain('"input": user_input');
    });

    /** @scenario "Without the blocking rule the snippets send the conversation itself" */
    it("sends the conversation where the route reads no thread", async () => {
      await open(judgeAsking("Did the agent help? {{conversation}}"));

      await waitFor(() =>
        expect(document.body.textContent).toContain('"conversation": conversation'),
      );
      expect(document.body.textContent).not.toContain("thread_id");
    });

    /** @scenario "With only the blocking flag on the snippets send the variables too" */
    it("names the variables with the editor off where an unsent one blocks", async () => {
      blockFlag = true;
      const user = userEvent.setup();
      renderDrawer();
      await selectEvaluator(user, judgeAsking("Is {{output}} polite?"));

      await waitFor(() => expect(document.body.textContent).toMatch(/"output": /));
      expect(document.body.textContent).not.toMatch(/"input": /);
    });

    /** @scenario "A Deterministic evaluator shows why it cannot be a guardrail" */
    it("shows the reason and no code for a Deterministic evaluator", async () => {
      await open({ ...PII_CHECK, config: { evaluatorType: "langwatch/query" } });

      expect(await screen.findByText("This evaluator cannot be a guardrail")).toBeInTheDocument();
      expect(screen.queryByText("Integration Code")).not.toBeInTheDocument();
    });
  });
});
