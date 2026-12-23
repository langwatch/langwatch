/**
 * @vitest-environment jsdom
 * A save refused with no field named (here ADR-220's email_confirmation_required) shows in the
 * drawer's whole-form slot, in the registry's words, and raises no toast beside it. The client,
 * the browser host and the drawer are real; only the network answers from the test.
 */
import {
  UiHostServicesContextProvider,
  type UiFailureNotice,
} from "@langwatch/browser-host/capabilities";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { setUiFeedbackHost } from "@langwatch/browser-host/toaster";
import {
  createUiScopeHost,
  UiScopeHostProvider,
} from "@langwatch/browser-host/use-organization-team-project";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  type UiProcedureCall,
  UiProcedureRefusal,
} from "@langwatch/browser/testing-transport";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { evaluatorClient } from "@langwatch/evaluator-client";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { evaluatorApi } from "../../../../behavior/evaluator-api.ts";
import { EvaluatorEditorDrawer } from "../evaluator-editor-drawer.tsx";

const PROJECT = { id: "p1", slug: "p1", name: "Project one" };

/** The server: no default model is resolved, and every save is refused for the address. */
function server(calls: UiProcedureCall[]) {
  return async (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    switch (call.path) {
      case "modelProvider.getResolvedDefault":
        return null;
      case "modelProvider.listAllForProjectForFrontend":
        return [];
      case "evaluators.create":
        throw new UiProcedureRefusal("email_confirmation_required", 403);
      default:
        throw new Error(`No test answer for ${call.path}`);
    }
  };
}

/** The drawer as the shell mounts it: a router, host services, the scope and both clients. */
function renderDrawer({ calls, toasts }: { calls: UiProcedureCall[]; toasts: UiFailureNotice[] }) {
  const ignore = () => undefined;
  setUiFeedbackHost({
    succeeded: ignore,
    warned: ignore,
    informed: ignore,
    failed: (failure) => void toasts.push(failure),
  });
  const services = createUiHostServicesFromHost({
    route: () => ({ params: {}, query: {} }),
    navigate: ignore,
  });
  const scope = createUiScopeHost({
    project: () => PROJECT,
    organization: () => ({ id: "org1" }),
    team: () => ({ id: "team1" }),
  });
  const transport = answeringUiTransport(server(calls));
  const queryClient = createUiQueryClient({ onMutationError: ignore });

  return renderWithDesignSystem(
    <MemoryRouter>
      <UiHostServicesContextProvider value={services}>
        <UiScopeHostProvider value={scope}>
          <evaluatorClient.Provider client={transport} queryClient={queryClient}>
            <evaluatorApi.Provider client={transport} queryClient={queryClient}>
              <EvaluatorEditorDrawer open evaluatorType="langevals/exact_match" />
            </evaluatorApi.Provider>
          </evaluatorClient.Provider>
        </UiScopeHostProvider>
      </UiHostServicesContextProvider>
    </MemoryRouter>,
  );
}

describe("EvaluatorEditorDrawer", () => {
  afterEach(() => {
    cleanup();
    setUiFeedbackHost(undefined);
  });

  describe("when the server refuses the save with no field named", () => {
    /** @scenario "Saving an evaluator while the email address is unconfirmed says what to do" */
    it("shows the registry's headline and the Settings > Security pointer in the drawer", async () => {
      const calls: UiProcedureCall[] = [];
      const toasts: UiFailureNotice[] = [];
      const user = userEvent.setup();
      renderDrawer({ calls, toasts });

      const input = await screen.findByTestId("evaluator-name-input");
      await waitFor(() => expect(input).toHaveValue("Exact Match Evaluator"));
      await user.click(screen.getByTestId("save-evaluator-button"));

      const slot = await screen.findByRole("alert");
      expect(slot).toHaveTextContent("Confirm your email address to continue");
      expect(slot).toHaveTextContent("Settings > Security");
      expect(calls.map((call) => call.path)).toContain("evaluators.create");
      expect(toasts).toEqual([]);
    });
  });
});
