/**
 * @vitest-environment jsdom
 * A save refused with no field named (here ADR-210's email_confirmation_required) shows in the
 * drawer's whole-form slot, in the registry's words, and raises no toast beside it.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const { refusal, toasts } = vi.hoisted(() => ({
  refusal: {
    data: {
      error: {
        code: "email_confirmation_required",
        httpStatus: 403,
        fault: "customer",
        meta: {},
      },
    },
  },
  toasts: [] as unknown[],
}));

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
vi.mock("@langwatch/browser-host/errors", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  showErrorToast: (options: unknown) => void toasts.push(options),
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
      getById: { useQuery: () => ({ data: undefined, isLoading: false }) },
      create: {
        useMutation: ({ onError }: { onError: (error: unknown) => void }) => ({
          mutate: () => onError(refusal),
          isPending: false,
        }),
      },
      update: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
    },
  },
}));

import { EvaluatorEditorDrawer } from "../evaluator-editor-drawer.tsx";

describe("EvaluatorEditorDrawer", () => {
  afterEach(() => {
    cleanup();
    toasts.length = 0;
  });

  describe("when the server refuses the save with no field named", () => {
    /** @scenario "Saving an evaluator while the email address is unconfirmed says what to do" */
    it("shows the registry's headline and the Settings > Security pointer in the drawer", async () => {
      const user = userEvent.setup();
      renderWithDesignSystem(<EvaluatorEditorDrawer open evaluatorType="langevals/exact_match" />);

      const input = await screen.findByTestId("evaluator-name-input");
      await waitFor(() => expect(input).toHaveValue("Exact Match Evaluator"));
      await user.click(screen.getByTestId("save-evaluator-button"));

      const slot = await screen.findByRole("alert");
      expect(slot).toHaveTextContent("Confirm your email address to continue");
      expect(slot).toHaveTextContent("Settings > Security");
      expect(toasts).toEqual([]);
    });
  });
});
