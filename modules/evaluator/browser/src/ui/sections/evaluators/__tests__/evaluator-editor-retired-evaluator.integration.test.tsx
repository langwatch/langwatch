/**
 * @vitest-environment jsdom
 * A language check the upgrade has not moved can keep its settings at the top level of its config.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "p1", slug: "p1" } }),
}));
vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getComplexProps: () => ({}),
  getDrawerStack: () => [],
  getFlowCallbacks: () => undefined,
  useDrawer: () => ({ closeDrawer: vi.fn(), canGoBack: false, goBack: vi.fn() }),
  useDrawerParams: () => ({}),
}));
vi.mock("../../../../behavior/use-new-judge-fallback-model.ts", () => ({
  useNewJudgeFallbackModel: () => ({ fallbackModel: "openai/gpt-5", isLoading: false }),
}));
vi.mock("../../../../behavior/evaluator-api.ts", () => ({
  evaluatorApi: {
    modelProvider: {
      getResolvedDefault: { useQuery: () => ({ data: null, isLoading: false }) },
    },
  },
}));
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    useUtils: () => ({
      evaluators: { getAll: { invalidate: vi.fn() }, getById: { invalidate: vi.fn() } },
    }),
    evaluators: {
      getById: {
        useQuery: () => ({
          data: {
            id: "evaluator_old_language",
            name: "Answers in French",
            type: "evaluator",
            config: { evaluatorType: "lingua/language_detection", expected_language: "FR" },
          },
          isLoading: false,
        }),
      },
      create: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      update: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
    },
  },
}));

import { EvaluatorEditorDrawer } from "../evaluator-editor-drawer.tsx";

describe("EvaluatorEditorDrawer", () => {
  afterEach(cleanup);

  describe("when a language check with its settings at the top level is opened", () => {
    /** @scenario "The evaluator drawer shows the language a check keeps at the top level of its config" */
    it("shows the language it was saved with", async () => {
      renderWithDesignSystem(<EvaluatorEditorDrawer open evaluatorId="evaluator_old_language" />);

      await waitFor(() =>
        expect(
          document.querySelector<HTMLSelectElement>('[name="settings.expected_language"]')?.value,
        ).toBe("FR"),
      );
    });
  });
});
