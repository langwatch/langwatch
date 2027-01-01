/**
 * @vitest-environment jsdom
 *
 * Tests the online evaluations page: live scoring actions and edit destinations.
 * @see modules/monitor/specs/monitor-model-shutdown-notice.feature
 */

import { uiDeclarations, type UiDeclarations } from "@langwatch/browser-host/declarations";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import {
  OnlineEvaluationReplicateNoteToken,
  type OnlineEvaluationReplicateNoteProps,
} from "@langwatch/monitor-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { SetupWithAgentButtonToken } from "@langwatch/trace-client";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { monitorWeb } from "../../../monitor.web.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationsScreen from "../online-evaluations.screen.tsx";

const { state } = vi.hoisted(() => ({
  state: {
    monitors: [] as Record<string, unknown>[],
    terms: { kind: "charged", pausedUntil: null } as {
      kind: string;
      monthlyMaximumNanoUsd?: number | null;
      pausedUntil: number | null;
    },
    piiUnavailable: undefined as Record<string, unknown> | undefined,
    monitorsLoading: false,
    performance: [] as Record<string, unknown>[],
    performanceError: false,
    experiments: [] as Record<string, unknown>[],
    providers: [] as Record<string, unknown>[],
  },
}));

const declarations: { current: UiDeclarations | undefined } = vi.hoisted(() => ({
  current: undefined,
}));

vi.mock("@langwatch/browser-host/capabilities", async (importOriginal) => {
  const { uiDeclarations: none } = await import("@langwatch/browser-host/declarations");
  const nothingLent = none([]);
  return {
    ...(await importOriginal<object>()),
    useUiDeclarations: () => declarations.current ?? nothingLent,
  };
});

const calls = vi.hoisted(() => ({
  performanceQuery: vi.fn(),
  toggle: vi.fn(),
  accept: vi.fn(),
  remove: vi.fn(),
  copy: vi.fn(),
}));

/** The cache writes the list's actions make, and nothing more. */
type ListUtils = {
  monitors: {
    getAllForProject: { setData: () => void; invalidate: () => void };
    getById: { setData: () => void; invalidate: () => void };
    getPiiCheckTerms: { invalidate: () => void; setData: () => void };
  };
  evaluations: {
    getOnlineEvaluationBackfill: { invalidate: () => void };
    availableEvaluators: { invalidate: () => void };
  };
};

vi.mock("../../../behavior/monitor-api.ts", () => {
  const mutation = (spy: (input: unknown) => unknown) => ({
    useMutation: (options?: {
      onSuccess?: (result: unknown, input: unknown) => void;
      onError?: (error: unknown) => void;
    }) => ({
      isPending: false,
      mutate: (input: unknown, perCall?: { onSettled?: () => void }) => {
        spy(input);
        options?.onSuccess?.(undefined, input);
        perCall?.onSettled?.();
      },
      mutateAsync: async (input: unknown) => spy(input),
    }),
  });

  return {
    monitorApi: {
      useUtils: () =>
        createApiFixture<ListUtils>(
          {
            monitors: createApiFixture<ListUtils["monitors"]>(
              {
                getAllForProject: { setData: () => {}, invalidate: () => {} },
                getPiiCheckTerms: { invalidate: () => {}, setData: () => {} },
                getById: { setData: () => {}, invalidate: () => {} },
              },
              "utils.monitors",
            ),
            evaluations: {
              getOnlineEvaluationBackfill: { invalidate: () => {} },
              availableEvaluators: { invalidate: () => {} },
            },
          },
          "utils",
        ),
      plan: { getActivePlan: { useQuery: () => ({ data: undefined }) } },
      currency: {
        billedCurrency: { useQuery: () => ({ data: undefined, isLoading: false }) },
        detectCurrency: { useQuery: () => ({ data: { currency: "USD" }, isLoading: false }) },
      },
      monitors: {
        getAllForProject: {
          useQuery: () => ({
            data: state.monitors,
            isLoading: state.monitorsLoading,
            isError: false,
            isSuccess: true,
            refetch: () => {},
          }),
        },
        getPiiCheckTerms: {
          useQuery: (_input: unknown, { enabled }: { enabled: boolean }) => ({
            data: enabled ? state.terms : undefined,
            isError: false,
          }),
        },
        acceptPiiChecksPrice: {
          useMutation: () => ({ isPending: false, mutateAsync: async () => calls.accept() }),
        },
        toggle: mutation(calls.toggle),
        delete: mutation(calls.remove),
        copy: mutation(calls.copy),
      },
      evaluations: {
        availableEvaluators: {
          useQuery: () => ({
            data: { "presidio/pii_detection": { unavailable: state.piiUnavailable } },
          }),
        },
        listOnlineEvaluationSummaries: {
          useQuery: () => ({ data: undefined, isError: false, refetch: () => {} }),
        },
        getMonitorPerformanceForProject: {
          useQuery: (input: unknown) => {
            calls.performanceQuery(input);
            return {
              data: state.performance,
              isError: state.performanceError,
              refetch: () => {},
            };
          },
        },
      },
      experiments: {
        getAllByProjectId: { useQuery: () => ({ data: state.experiments }) },
      },
      modelProvider: {
        listAllForProjectForFrontend: { useQuery: () => ({ data: state.providers }) },
      },
    },
  };
});

const monitor = (overrides: Record<string, unknown> = {}) => ({
  id: "mon_1",
  name: "Relevancy on production",
  checkType: "langevals/answer_relevancy",
  enabled: true,
  executionMode: "ON_MESSAGE",
  experimentId: null,
  ...overrides,
});

beforeEach(() => {
  state.monitors = [monitor()];
  state.terms = { kind: "charged", pausedUntil: null };
  state.piiUnavailable = undefined;
  state.monitorsLoading = false;
  state.performance = [];
  state.performanceError = false;
  state.experiments = [];
  state.providers = [{ provider: "openai", enabled: true, customModels: null }];
  calls.performanceQuery.mockReset();
  calls.toggle.mockReset();
  calls.accept.mockReset();
  calls.remove.mockReset();
  calls.copy.mockReset();
});

const traceLends = uiDeclarations([
  {
    name: "trace",
    installation: {
      capabilities: {},
      lends: [
        {
          token: SetupWithAgentButtonToken,
          load: async () => ({
            default: ({ surface }: { surface: string }) => (
              <button>Setup via Agent ({surface})</button>
            ),
          }),
        },
      ],
    },
  },
]);

afterEach(() => {
  cleanup();
  declarations.current = undefined;
});

describe("given a project with no online evaluations", () => {
  describe("when the page is opened", () => {
    /** @scenario "Each online evaluation is one row" */
    it("explains what live scoring is for instead of showing an empty table", () => {
      state.monitors = [];
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      expect(
        screen.getByRole("heading", { name: "No online evaluations yet" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("table")).toBeNull();
    });

    /** @scenario Every empty surface offers its own skill */
    it("offers trace's set-up-with-AI control for online evaluations", async () => {
      state.monitors = [];
      declarations.current = traceLends;
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      expect(
        await screen.findByRole("button", { name: "Setup via Agent (onlineEvaluations)" }),
      ).toBeInTheDocument();
    });
  });
});

describe("given a project with online evaluations and a guardrail", () => {
  beforeEach(() => {
    state.monitors = [
      monitor(),
      monitor({
        id: "mon_2",
        name: "Jailbreak shield",
        executionMode: "AS_GUARDRAIL",
        enabled: false,
      }),
    ];
  });

  describe("when the page is opened", () => {
    /** @scenario "Each online evaluation is one row" */
    it("renders one row each and labels the guardrail as one", () => {
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      const rows = screen.getAllByRole("row").slice(1);
      expect(rows).toHaveLength(2);
      expect(within(rows[1]!).getByText("Guardrail")).toBeInTheDocument();
      expect(within(rows[0]!).getByText("Online evaluation")).toBeInTheDocument();
      expect(within(rows[1]!).getByText("Paused")).toBeInTheDocument();
    });

    /** @scenario "The performance is asked for in the reader's own time zone" */
    it("asks for the performance in the reader's own time zone", () => {
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        new FakeMonitorHost({ timeZone: "America/New_York" }),
      );

      expect(calls.performanceQuery).toHaveBeenCalledWith({
        projectId: "proj-1",
        timeZone: "America/New_York",
      });
    });

    /** @scenario "Both ways into a monitor's analytics reach the same filtered destination" */
    it("sends the preview and the row action to the same filtered analytics address", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      const preview = screen.getByRole("link", {
        name: /View analytics for Relevancy on production/,
      });
      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));

      // Two ways in, and the spec asks that they reach the SAME place: a row
      // action that widened to the unfiltered analytics would look identical.
      const destinations = new Set(
        (await screen.findAllByRole("link", { name: /View analytics/ }))
          .map((link) => link.getAttribute("href"))
          .filter((href) => href?.includes("mon_1")),
      );

      expect(destinations).toEqual(new Set(["/web-app/analytics/evaluations?evaluationId=mon_1"]));
      expect(preview.getAttribute("href")).toBe(
        "/web-app/analytics/evaluations?evaluationId=mon_1",
      );
    });
  });

  describe("when one is paused", () => {
    /** @scenario "Each online evaluation is one row" */
    it("sends the state the reader asked for rather than the one on screen", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Disable"));

      expect(calls.toggle).toHaveBeenCalledWith({
        id: "mon_1",
        projectId: "proj-1",
        enabled: false,
      });
    });
  });

  describe("when PII detection that is off is switched on", () => {
    /** @scenario "Switching PII detection on shows its price first" */
    it("shows the price, and switches it on only once confirmed", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.monitors = [monitor({ checkType: "presidio/pii_detection", enabled: false })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Enable"));

      const dialog = await screen.findByTestId("pii-price-dialog");
      expect(dialog).toHaveTextContent("$0.50 per 1M characters");
      expect(calls.toggle).not.toHaveBeenCalled();
      expect(dialog).not.toHaveTextContent("This guardrail checks nothing");
      await user.click(within(dialog).getByRole("button", { name: "Switch on" }));
      expect(calls.toggle).toHaveBeenCalledWith({
        id: "mon_1",
        projectId: "proj-1",
        enabled: true,
      });
    });
  });

  describe("when PII detection is on", () => {
    /** @scenario "PII detection that is on with no accepted price offers the price again" */
    /** @scenario "An organization whose traces LangWatch pays for is asked the price of its checks" */
    it("offers the price in the list, and an admin's yes accepts it", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.monitors = [monitor({ checkType: "presidio/pii_detection", enabled: true })];
      state.terms = {
        kind: "not_accepted",
        monthlyMaximumNanoUsd: 100_000_000_000,
        pausedUntil: null,
      };
      const grants = new Set(["evaluations:view", "evaluations:manage", "organization:manage"]);
      renderWithMonitorHost(<OnlineEvaluationsScreen />, new FakeMonitorHost({ grants }));

      await user.click(screen.getByRole("button", { name: /^Confirm the price of/ }));
      const dialog = await screen.findByTestId("pii-price-dialog");
      expect(dialog).toHaveTextContent("$0.50 per 1M characters");
      await user.click(within(dialog).getByRole("button", { name: "Confirm price" }));

      await waitFor(() => expect(calls.accept).toHaveBeenCalledOnce());
      expect(calls.toggle).not.toHaveBeenCalled();
    });

    /** @scenario "PII detection that is on and checks nothing says so in its status" */
    it("says of a new one without a payer that it is not checking", () => {
      const pii = { checkType: "presidio/pii_detection", enabled: true };
      state.monitors = [monitor({ ...pii, ranPiiBeforePrice: false })];
      state.terms = { kind: "not_accepted", pausedUntil: null };
      state.piiUnavailable = { reason: "Needs a plan.", howToEnable: "Upgrade.", upgrade: true };
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      expect(screen.getByText("Not checking")).toBeInTheDocument();
      expect(screen.queryByText("Active")).toBeNull();
    });

    /** @scenario "The list offers the plan where PII detection needs one" */
    it("offers the plan where it needs one", () => {
      state.monitors = [monitor({ checkType: "presidio/pii_detection", enabled: true })];
      state.terms = { kind: "not_accepted", pausedUntil: null };
      state.piiUnavailable = { reason: "Needs a plan.", howToEnable: "Upgrade.", upgrade: true };
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      expect(screen.getByRole("button", { name: /^Upgrade plan/ })).toBeInTheDocument();
      expect(screen.queryByText("Confirm price")).toBeNull();
    });

    /** @scenario "The list offers the licence on a self-hosted server without one" */
    it("offers the licence on a self-hosted server, in the row and the dialog's title", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.monitors = [monitor({ checkType: "presidio/pii_detection", enabled: true })];
      state.terms = { kind: "licensed", pausedUntil: null };
      state.piiUnavailable = {
        reason: "PII detection needs an Enterprise licence.",
        howToEnable: "Add an Enterprise licence to this server to use it.",
        upgrade: true,
      };
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        new FakeMonitorHost({ isSelfHosted: true }),
      );

      await user.click(screen.getByRole("button", { name: /^Activate a license for/ }));

      const dialog = await screen.findByTestId("pii-price-dialog");
      expect(dialog).toHaveTextContent("Activate a license to use PII detection");
      expect(screen.queryByText(/upgrade/i)).toBeNull();
    });

    /** @scenario "PII detection that is on with no accepted price offers the price again" */
    it("offers nothing once the price is accepted", () => {
      state.monitors = [monitor({ checkType: "presidio/pii_detection", enabled: true })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      expect(screen.queryByTestId("pii-confirm-price")).not.toBeInTheDocument();
    });
  });

  describe("when one is deleted", () => {
    /** @scenario "Deleting an online evaluation asks first and reports afterwards" */
    it("asks first and reports afterwards", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />);

      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Delete"));

      expect(
        await screen.findByText(/Are you sure you want to delete "Relevancy on production"/),
      ).toBeInTheDocument();
      expect(calls.remove).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Delete" }));

      expect(calls.remove).toHaveBeenCalledWith({ id: "mon_1", projectId: "proj-1" });
      await waitFor(() =>
        expect(host.successes.at(-1)).toEqual({ title: "Online evaluation deleted" }),
      );
    });
  });
});

describe("given online evaluations on 10 March 2027", () => {
  const judgedBy = (model: string) => ({
    evaluatorId: "ev_1",
    evaluator: { config: { evaluatorType: "langevals/llm_boolean", settings: { model } } },
    parameters: {},
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T10:00:00Z") });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "An evaluation whose model shuts down within 30 days says so" */
  it("says the day under the evaluation whose model shuts down, and only there", () => {
    state.monitors = [
      monitor(judgedBy("openai/gpt-5.4-nano")),
      monitor({ id: "mon_2", name: "Tone", ...judgedBy("openai/gpt-6-luna") }),
      monitor({ id: "mon_3", name: "No model", evaluatorId: null, parameters: {} }),
    ];

    renderWithMonitorHost(<OnlineEvaluationsScreen />);

    const [notice, ...others] = screen.getAllByTestId("monitor-model-notice");
    expect(others).toEqual([]);
    expect(notice).toHaveTextContent(
      "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.",
    );
    expect(screen.getByTestId("monitor-row-mon_1")).toContainElement(notice!);
  });

  /** @scenario "An evaluation whose model was shut down says so" */
  it("says the model is gone, read from the monitor's own settings", () => {
    state.monitors = [monitor({ evaluatorId: null, parameters: { model: "openai/gpt-5" } })];

    renderWithMonitorHost(<OnlineEvaluationsScreen />);

    expect(screen.getByTestId("monitor-model-notice")).toHaveTextContent(
      "GPT-5 shut down on 11 December 2026. Pick another model.",
    );
  });

  /** @scenario "An evaluation whose model was shut down says so" */
  it("reads the monitor's own settings when its saved evaluator holds none", () => {
    state.monitors = [
      monitor({
        evaluatorId: "ev_1",
        evaluator: { type: "evaluator", config: { evaluatorType: "langevals/llm_boolean" } },
        parameters: { model: "openai/gpt-5" },
      }),
    ];

    renderWithMonitorHost(<OnlineEvaluationsScreen />);

    expect(screen.getByTestId("monitor-model-notice")).toHaveTextContent("GPT-5 shut down");
  });

  /** @scenario "An evaluation on a custom model says nothing" */
  it("still says it when the custom model's own provider is switched off", () => {
    state.monitors = [monitor(judgedBy("openai/gpt-5.4-nano"))];
    state.providers = [
      { provider: "openai", enabled: true, customModels: null },
      {
        provider: "openai",
        enabled: false,
        customModels: [{ modelId: "gpt-5.4-nano", displayName: "gpt-5.4-nano", mode: "chat" }],
      },
    ];

    renderWithMonitorHost(<OnlineEvaluationsScreen />);

    expect(screen.getByTestId("monitor-model-notice")).toBeInTheDocument();
  });

  /** @scenario "An evaluation on a custom model says nothing" */
  it("says nothing about a model an admin added as a custom one", () => {
    state.monitors = [monitor(judgedBy("openai/gpt-5.4-nano"))];
    state.providers = [
      {
        provider: "openai",
        enabled: true,
        customModels: [{ modelId: "gpt-5.4-nano", displayName: "gpt-5.4-nano", mode: "chat" }],
      },
    ];

    renderWithMonitorHost(<OnlineEvaluationsScreen />);

    expect(screen.queryByTestId("monitor-model-notice")).toBeNull();
  });
});

describe("given a reader replicating an online evaluation", () => {
  describe("when Replicate is chosen before a project", () => {
    it("names the missing project, keeps the dialog open and sends nothing", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Replicate to another project"));
      await user.click(await screen.findByRole("button", { name: "Replicate" }));

      expect(await screen.findByText("Choose a project to replicate into.")).toBeInTheDocument();
      expect(calls.copy).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    });
  });

  describe("when a peer lends the prompt a note", () => {
    /** @scenario "The replicate prompt shows the follow-up note once another project is picked" */
    it("shows the lent note only once another project is picked", async () => {
      declarations.current = uiDeclarations([
        {
          name: "automation",
          installation: {
            capabilities: {},
            lends: [
              {
                token: OnlineEvaluationReplicateNoteToken,
                load: async () => ({
                  default: ({ monitorId }: OnlineEvaluationReplicateNoteProps) => (
                    <p data-testid="lent-note">note for {monitorId}</p>
                  ),
                }),
              },
            ],
          },
        },
      ]);
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        new FakeMonitorHost({
          copyTargets: [
            { id: "proj-1", name: "Acme / Web App", canCreate: true },
            { id: "proj-9", name: "Acme / Batch", canCreate: true },
          ],
        }),
      );

      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Replicate to another project"));
      expect(screen.queryByTestId("lent-note")).not.toBeInTheDocument();

      await user.click(screen.getByText("Select project"));
      await user.click(await screen.findByRole("option", { name: "Acme / Web App" }));
      expect(screen.queryByTestId("lent-note")).not.toBeInTheDocument();

      await user.click(screen.getByRole("combobox"));
      await user.click(await screen.findByRole("option", { name: "Acme / Batch" }));

      expect(await screen.findByTestId("lent-note")).toHaveTextContent("note for mon_1");
    });
  });
});

describe("given the performance read failed", () => {
  describe("when the page is opened", () => {
    /** @scenario "An unavailable performance trend says so rather than drawing a flat line" */
    it("says the performance is unavailable rather than drawing a flat line", () => {
      state.performanceError = true;
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      expect(screen.getByText("Performance unavailable")).toBeInTheDocument();
      expect(screen.queryByRole("figure", { name: /Performance trend/ })).toBeNull();
    });
  });
});

describe("given a reader without analytics access", () => {
  describe("when the page is opened", () => {
    /** @scenario "A reader without analytics access is told so rather than shown a dead link" */
    it("says analytics access is required instead of offering a link", () => {
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        new FakeMonitorHost({
          grants: new Set(["evaluations:view", "evaluations:manage"]),
        }),
      );

      expect(screen.getByText("Analytics access required")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /View analytics/ })).toBeNull();
    });
  });
});

describe("given a monitor authored in the retired evaluation wizard", () => {
  beforeEach(() => {
    state.monitors = [monitor({ experimentId: "exp_1" })];
    state.experiments = [
      {
        id: "exp_1",
        slug: "relevancy-wizard",
        workbenchState: { task: "real_time" },
      },
    ];
  });

  describe("when it is edited", () => {
    /** @scenario "Editing a monitor authored in the retired wizard opens the workbench" */
    it("goes to that experiment's workbench rather than to the drawer", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />);

      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Edit"));

      expect(host.navigations).toEqual(["/web-app/experiments/workbench/relevancy-wizard"]);
      expect(host.overlays).toEqual([]);
    });
  });
});

describe("given a monitor that was not authored in the retired wizard", () => {
  describe("when it is edited", () => {
    /** @scenario "Editing any other monitor asks the application for the online evaluation drawer" */
    it("asks the application for the online evaluation drawer, naming the monitor", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />);

      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Edit"));

      expect(host.overlays).toEqual([
        { drawer: "onlineEvaluation", params: { monitorId: "mon_1" } },
      ]);
      expect(host.navigations).toEqual([]);
    });
  });
});

describe("given a reader who may manage evaluations", () => {
  describe("when the header actions are used", () => {
    /** @scenario "Creating an online evaluation and setting up a guardrail are two different requests" */
    it("asks for the online evaluation drawer and the guardrails drawer separately", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />);

      await user.click(screen.getByRole("button", { name: /New online evaluation/ }));
      await user.click(screen.getByRole("button", { name: /Set up guardrail/ }));

      expect(host.overlays).toEqual([{ drawer: "onlineEvaluation" }, { drawer: "guardrails" }]);
    });
  });
});

describe("given a reader who may not manage evaluations", () => {
  describe("when the page is opened", () => {
    /** @scenario "A reader who may not manage evaluations is offered neither create action" */
    it("offers neither create action", () => {
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        new FakeMonitorHost({ grants: new Set(["evaluations:view", "analytics:view"]) }),
      );

      expect(screen.queryByRole("button", { name: /New online evaluation/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /Set up guardrail/ })).toBeNull();
    });
  });
});

describe("given a project with the online evaluation editor on", () => {
  describe("when a reader who may manage evaluations opens the page", () => {
    /** @scenario "The online evaluations page opens the new editor" */
    it("opens the templates from New online evaluation, with no button to the old drawer", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        new FakeMonitorHost({ editorEnabled: true }),
      );

      expect(screen.queryByRole("button", { name: /New editor/ })).toBeNull();
      await user.click(screen.getByRole("button", { name: /New online evaluation/ }));
      expect(screen.queryByRole("button", { name: /More evaluation types/ })).toBeNull();

      expect(host.navigations).toEqual(["/web-app/online-evaluations/templates"]);
      expect(host.overlays).toEqual([]);
    });
  });

  describe("when an evaluation is edited", () => {
    const codeEvaluator = { id: "evaluator_1", type: "code", config: { code: "x = 1" } };
    const editable = {
      query: "SELECT TraceId FROM traces",
      level: "trace",
      evaluatorId: "evaluator_1",
      evaluator: codeEvaluator,
      preconditions: [],
    };

    async function edit() {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const rendered = renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        new FakeMonitorHost({ editorEnabled: true }),
      );
      await user.click(screen.getByRole("button", { name: /Actions for Relevancy on production/ }));
      await user.click(await screen.findByText("Edit"));
      return rendered.host;
    }

    /** @scenario "With the editor on, every evaluation opens in the editor" */
    it("opens a trace-level evaluation with a code judge in the editor", async () => {
      state.monitors = [monitor(editable)];
      const host = await edit();

      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_1/edit"]);
      expect(host.overlays).toEqual([]);
    });

    /** @scenario "With the editor on, every evaluation opens in the editor" */
    it.each([
      ["a conversation-level one set up before queries", { level: "thread", query: null }],
      ["one with a workflow evaluator", { evaluator: { ...codeEvaluator, type: "workflow" } }],
      [
        "one with a specialised model",
        {
          evaluator: {
            ...codeEvaluator,
            type: "evaluator",
            config: { evaluatorType: "azure/content_safety" },
          },
        },
      ],
      ["one set up before queries", { query: null }],
    ])("opens %s in the editor", async (_, overrides) => {
      state.monitors = [monitor({ ...editable, ...overrides })];
      const host = await edit();

      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_1/edit"]);
      expect(host.overlays).toEqual([]);
    });
  });
});

describe("given a project with the online evaluation editor off", () => {
  describe("when the page is opened", () => {
    /** @scenario "Without the flag the page offers only the drawer" */
    it("offers no editor on the page, and the editor's screen needs the flag to exist", () => {
      renderWithMonitorHost(<OnlineEvaluationsScreen />);

      expect(screen.getByRole("button", { name: /New online evaluation/ })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /New editor/ })).toBeNull();

      const editor = monitorWeb.installation.screens["pages/[project]/online-evaluations/new"];
      expect(editor?.flags).toEqual([FrontendFlags.release_online_evaluations_editor]);
    });
  });
});
