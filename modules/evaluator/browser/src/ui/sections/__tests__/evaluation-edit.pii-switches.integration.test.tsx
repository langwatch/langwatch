// @vitest-environment jsdom

/**
 * The legacy check edit page opens an old PII check with the switches its checks run with.
 * The tRPC boundary is stubbed as in check-config-form.retired-evaluator.integration.test.tsx.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "proj-1", slug: "proj-1" },
  }),
}));

// The mapping editor mounts the whole trace host; what the form does with a
// definition it cannot resolve is decided before any mapping is drawn.
vi.mock("../../../behavior/lent-peers.tsx", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  EvaluatorTracesMapping: () => null,
}));

// The drawer navigator reads a react-router location this package never
// mounts; only `openDrawer` is reachable from the form's "Try it out" panel.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({ openDrawer: vi.fn(), closeDrawer: vi.fn(), goBack: vi.fn() }),
}));

// The manual-integration panel mints a token through the api-key client's own tRPC.
vi.mock("@langwatch/api-key-client", () => ({
  useMintPersonalToken: () => ({
    token: void 0,
    isMinting: false,
    scopeNote: "",
    mint: async () => void 0,
  }),
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({
    pathname: "/[project]/evaluations/[id]/edit",
    query: { project: "proj-1", id: "monitor-1" },
    push: vi.fn(),
    replace: vi.fn(),
    asPath: "/proj-1/evaluations/monitor-1/edit",
    isReady: true,
  }),
}));

// tRPC is the boundary. The form's subtree reaches dozens of procedures that
// say nothing about which evaluator definition it resolved, so every procedure
// answers with an empty, settled result and the few that steer the render are
// named explicitly below.
vi.mock("../../../behavior/evaluator-api.ts", () => {
  const emptyQuery = () => ({
    data: void 0,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: () => void 0,
  });
  const emptyMutation = () => ({
    mutate: () => void 0,
    mutateAsync: async () => ({}),
    isLoading: false,
    isPending: false,
  });

  const hooks: Record<string, () => unknown> = {
    useQuery: emptyQuery,
    useInfiniteQuery: emptyQuery,
    useMutation: emptyMutation,
    // `useAvailableEvaluators` returns undefined until this settles, and
    // undefined short-circuits the guard under test, so it has to be a loaded
    // empty list rather than a pending one.
    "evaluations.availableCustomEvaluators.useQuery": () => ({
      data: [],
      isLoading: false,
    }),
    "monitors.getById.useQuery": () => ({
      data: {
        id: "monitor-1",
        name: "Old PII check",
        checkType: "presidio/pii_detection",
        sample: 1,
        preconditions: [],
        parameters: { entities: { email_address: true, in_aadhaar: false, in_pan: false } },
        mappings: null,
        executionMode: "ON_MESSAGE",
      },
      isLoading: false,
      isError: false,
    }),
    "monitors.isNameAvailable.useMutation": () => ({
      mutateAsync: async () => ({ available: true }),
    }),
    "modelProvider.listAllForProjectForFrontend.useQuery": () => ({
      data: [],
      isLoading: false,
    }),
  };

  // A mutation nobody configured fails by name when the screen calls it.
  const unconfiguredMutation = (path: string) => () => ({
    ...emptyMutation(),
    mutate: () => {
      throw new Error(`unconfigured mutation ${path}`);
    },
    mutateAsync: async () => {
      throw new Error(`unconfigured mutation ${path}`);
    },
  });

  const stub = (path: string): unknown =>
    new Proxy(() => [], {
      get: (_target, prop: string) => {
        const next = path ? `${path}.${prop}` : prop;
        if (!hooks[next] && prop === "useMutation") return unconfiguredMutation(path);
        return hooks[next] ?? hooks[prop] ?? stub(next);
      },
      apply: () => [],
    });

  return { evaluatorApi: stub("") };
});

import EditTraceCheck from "../evaluation-edit.screen.tsx";

afterEach(() => cleanup());

function switchInput(path: string): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(`input[name="${path}"]`);
  if (!input) throw new Error(`no switch for ${path}`);
  return input;
}

describe("<EditTraceCheck/>", () => {
  describe("when a PII check saved before the CPF switch is opened", () => {
    /** @scenario "The legacy check edit page opens a check saved before the CPF switch as it runs" */
    it("shows Aadhaar, CPF and the national IDs on, and the switches it turned off off", async () => {
      renderWithDesignSystem(<EditTraceCheck />);

      await waitFor(() => expect(switchInput("settings.entities.in_aadhaar").checked).toBe(true));
      expect(switchInput("settings.entities.br_cpf").checked).toBe(true);
      expect(switchInput("settings.entities.es_nif").checked).toBe(true);
      expect(switchInput("settings.entities.in_pan").checked).toBe(false);
    });
  });
});
