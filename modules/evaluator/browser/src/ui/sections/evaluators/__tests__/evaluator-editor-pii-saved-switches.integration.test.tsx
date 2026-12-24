/**
 * @vitest-environment jsdom
 * A PII evaluator saved before the CPF and national ID switches opens with the switches the
 * checks run with, so saving it again keeps Aadhaar on.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const { update } = vi.hoisted(() => ({ update: vi.fn() }));

/** The entities a PII check saved before the br_cpf switch carried: Aadhaar off by that default. */
const OLD_SAVED_ENTITIES = {
  credit_card: true,
  crypto: true,
  email_address: true,
  iban_code: true,
  ip_address: true,
  location: false,
  person: false,
  phone_number: true,
  medical_license: true,
  in_aadhaar: false,
  in_pan: false,
};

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
            id: "evaluator_old_pii",
            name: "Old PII check",
            type: "evaluator",
            config: {
              evaluatorType: "presidio/pii_detection",
              settings: { entities: OLD_SAVED_ENTITIES, min_threshold: 0.5 },
            },
          },
          isLoading: false,
        }),
      },
      create: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      update: { useMutation: () => ({ mutate: update, isPending: false }) },
    },
  },
}));

import { EvaluatorEditorDrawer } from "../evaluator-editor-drawer.tsx";

function switchInput(path: string): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(`input[name="${path}"]`);
  if (!input) throw new Error(`no switch for ${path}`);
  return input;
}

describe("EvaluatorEditorDrawer", () => {
  afterEach(cleanup);

  describe("when a PII evaluator saved before the CPF switch is opened", () => {
    /** @scenario "The evaluator editor opens a check saved before the CPF switch as it runs" */
    it("shows Aadhaar, CPF and the national IDs on, as its checks run", async () => {
      renderWithDesignSystem(<EvaluatorEditorDrawer open evaluatorId="evaluator_old_pii" />);

      await waitFor(() => expect(switchInput("settings.entities.in_aadhaar").checked).toBe(true));
      expect(switchInput("settings.entities.br_cpf").checked).toBe(true);
      expect(switchInput("settings.entities.es_nif").checked).toBe(true);
      expect(switchInput("settings.entities.in_pan").checked).toBe(false);
    });

    /** @scenario "The evaluator editor opens a check saved before the CPF switch as it runs" */
    it("shows an unsaved draft from before the CPF switch with Aadhaar and CPF on", async () => {
      renderWithDesignSystem(
        <EvaluatorEditorDrawer
          open
          evaluatorId="evaluator_old_pii"
          initialLocalConfig={{ name: "Draft", settings: { entities: OLD_SAVED_ENTITIES } }}
        />,
      );

      await waitFor(() => expect(switchInput("settings.entities.in_aadhaar").checked).toBe(true));
      expect(switchInput("settings.entities.br_cpf").checked).toBe(true);
      expect(switchInput("settings.entities.in_pan").checked).toBe(false);
    });

    /** @scenario "Saving a check saved before the CPF switch stores the switches the editor showed" */
    it("saves the switches it shows when it is saved again", async () => {
      const user = userEvent.setup();
      renderWithDesignSystem(<EvaluatorEditorDrawer open evaluatorId="evaluator_old_pii" />);

      const name = await screen.findByTestId("evaluator-name-input");
      await waitFor(() => expect(name).toHaveValue("Old PII check"));
      await user.type(name, " v2");
      await user.click(screen.getByTestId("save-evaluator-button"));

      await waitFor(() => expect(update).toHaveBeenCalled());
      const saved = update.mock.calls[0]?.[0] as {
        config: { settings: { entities: Record<string, boolean> } };
      };
      expect(saved.config.settings.entities).toMatchObject({
        in_aadhaar: true,
        br_cpf: true,
        in_pan: false,
      });
    });
  });
});
