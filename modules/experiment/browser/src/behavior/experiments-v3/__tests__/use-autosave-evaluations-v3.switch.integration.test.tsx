/**
 * Leaving an experiment while its save is in flight or its edits are still waiting out the
 * debounce: the save is acknowledged or refused on the experiment it was sent for, and the
 * pending edits are saved to it before the editor is cleared for the next one.
 * @see specs/experiments-v3/experiment-replicate.feature
 * @vitest-environment jsdom
 */

import { markHandledGlobally } from "@langwatch/browser-host/errors";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useWorkbenchAccessRefusal } from "../use-workbench-access.ts";

const AUTOSAVE_DEBOUNCE_MS = 1500;

type Row = {
  id: string;
  slug: string;
  version: number;
  workbenchState: Record<string, unknown> | null;
};

const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  fetch: vi.fn(),
  rows: new Map<string, unknown>(),
  route: { slug: "" },
  replace: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("../../experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({
      experiments: {
        getEvaluationsV3BySlug: { invalidate: vi.fn(), reset: vi.fn(), fetch: mocks.fetch },
      },
    }),
    experiments: {
      saveEvaluationsV3: {
        useMutation: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
      },
      getEvaluationsV3BySlug: {
        useQuery: (
          input: { experimentSlug: string },
          options: { enabled?: boolean } | undefined,
        ) => ({
          data:
            options?.enabled === false ? undefined : (mocks.rows.get(input.experimentSlug) ?? null),
          isLoading: false,
        }),
      },
    },
  },
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { slug: mocks.route.slug }, push: vi.fn(), replace: mocks.replace }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1", slug: "project" } }),
}));
vi.mock("@langwatch/browser-host/toaster", () => ({ toaster: { create: mocks.toast } }));
vi.mock("../../../model/posthog-error-capture.ts", () => ({
  captureException: vi.fn(),
  toError: vi.fn((e) => (e instanceof Error ? e : new Error(String(e)))),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useAutosaveEvaluationsV3 } from "../use-autosave-evaluations-v3.ts";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const Harness = () => {
  useAutosaveEvaluationsV3();
  return <div />;
};
// A fresh element each time: rerendering an identical element would bail out.
const tree = () => (
  <QueryClientProvider client={queryClient}>
    <Harness />
  </QueryClientProvider>
);

const dataset = (rows: number) => ({
  id: "ds-1",
  name: "Inline",
  type: "inline",
  columns: [{ id: "input", name: "input", type: "string" }],
  inline: {
    columns: [{ id: "input", name: "input", type: "string" }],
    records: { input: Array(rows).fill("x") },
  },
});
const baseState = (over: Record<string, unknown> = {}) => ({
  name: "Original",
  datasets: [dataset(2)],
  activeDatasetId: "ds-1",
  evaluators: [],
  targets: [],
  ...over,
});
/** A row the way the server returns it. A pre-fix copy still embeds the source's identity. */
const row = (id: string, slug: string, state: Record<string, unknown>, version = 1): Row => ({
  id,
  slug,
  version,
  workbenchState: state,
});

const settle = () => act(async () => void vi.advanceTimersByTime(50));
const wait = () => act(async () => void vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS + 100));
const open = async (slug: string) => {
  mocks.route.slug = slug;
  const view = renderWithDesignSystem(tree());
  await settle();
  return view;
};

type Save = { resolve: (v: unknown) => void; reject: (e: unknown) => void; input: any };
const saves: Save[] = [];
const staleRefusal = {
  data: {
    error: {
      code: "experiment_stale_workbench_state",
      httpStatus: 409,
      message: "experiment_stale_workbench_state",
      meta: { currentVersion: 9 },
    },
  },
};
/** Answers a save and lets everything chained on the answer run. */
const answer = async (index: number, how: "resolve" | "reject", value: unknown) => {
  await act(async () => saves[index]![how](value));
  await settle();
};
const store = Object.assign(() => useEvaluationsV3Store.getState(), {
  subscribe: useEvaluationsV3Store.subscribe,
});
/** The route moves to another slug; the new row is in the cache unless held back. */
const goTo = async (view: { rerender: (ui: React.ReactElement) => void }, slug: string) => {
  mocks.route.slug = slug;
  view.rerender(tree());
  await settle();
};
/** Opens A, edits it and lets the debounced save go out, left unanswered. */
const openAWithSaveInFlight = async () => {
  mocks.rows.set("a-slug", row("a-id", "a-slug", baseState({ name: "A" }), 3));
  mocks.rows.set("b-slug", row("b-id", "b-slug", baseState({ name: "B" }), 7));
  const view = await open("a-slug");
  act(() => store().setName("A edited"));
  await wait();
  expect(saves).toHaveLength(1);
  return view;
};

describe("leaving an experiment with a save in flight or edits pending", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    queryClient.clear();
    mocks.rows.clear();
    saves.length = 0;
    mocks.mutateAsync.mockImplementation(
      (input) => new Promise((resolve, reject) => saves.push({ resolve, reject, input })),
    );
    store().reset();
    useWorkbenchAccessRefusal.getState().reset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  describe("when the save of the first experiment is acknowledged after the next one loaded", () => {
    /** @scenario "A save of the previous experiment that lands after the next one loads is not taken in" */
    it("keeps the next experiment's id, slug and version, and saves it to itself", async () => {
      const view = await openAWithSaveInFlight();
      await goTo(view, "b-slug");
      expect(store().experimentId).toBe("b-id");
      const seen: (string | undefined)[] = [];
      const unsubscribe = store.subscribe((state) => seen.push(state.experimentId));

      await answer(0, "resolve", { id: "a-id", slug: "a-slug", version: 4, name: "A" });
      unsubscribe();

      // Never visible, not even for a moment: the URL would follow it.
      expect(seen).not.toContain("a-id");
      expect(mocks.replace).not.toHaveBeenCalled();
      expect(store().experimentId).toBe("b-id");
      expect(store().experimentSlug).toBe("b-slug");
      expect(store().workbenchVersion).toBe(7);
      expect(store().name).toBe("B");

      act(() => store().setName("B edited"));
      await wait();
      const last = saves.at(-1)!.input;
      expect(last.experimentId).toBe("b-id");
      expect(last.expectedVersion).toBe(7);
      expect(last.state.name).toBe("B edited");
    });
  });

  describe("when the save is acknowledged before the next experiment loads", () => {
    /** @scenario "A save of the previous experiment that lands after the next one loads is not taken in" */
    it("takes the acknowledgement on the first, then loads the next over it", async () => {
      const view = await openAWithSaveInFlight();
      mocks.route.slug = "b-slug";
      mocks.rows.delete("b-slug");
      view.rerender(tree());
      await settle();
      expect(store().experimentId).toBe("a-id");

      await answer(0, "resolve", { id: "a-id", slug: "a-slug", version: 4, name: "A" });
      expect(store().workbenchVersion).toBe(4);

      mocks.rows.set("b-slug", row("b-id", "b-slug", baseState({ name: "B" }), 7));
      view.rerender(tree());
      await settle();
      expect(store().experimentId).toBe("b-id");
      expect(store().workbenchVersion).toBe(7);
    });
  });

  describe("when the first experiment is opened again after the next one", () => {
    /** @scenario "A save of the previous experiment that lands after the next one loads is not taken in" */
    it("shows the first experiment's own id and slug", async () => {
      const view = await openAWithSaveInFlight();
      await goTo(view, "b-slug");
      await goTo(view, "a-slug");
      // The first is opened once its save has landed, so what is shown is not out of date.
      expect(store().experimentId).toBe("b-id");

      await answer(0, "resolve", { id: "a-id", slug: "a-slug", version: 4, name: "A" });
      expect(store().experimentId).toBe("a-id");
      expect(store().experimentSlug).toBe("a-slug");
    });
  });

  describe("when the save of the first experiment is refused as out of date after the switch", () => {
    /** @scenario "A refused save of the previous experiment leaves the next one clean" */
    it("shows no out-of-date notice on the next experiment and does not retry", async () => {
      const view = await openAWithSaveInFlight();
      await goTo(view, "b-slug");

      await answer(0, "reject", staleRefusal);

      expect(store().staleWorkbench).toBeUndefined();
      expect(store().workbenchVersion).toBe(7);
      expect(store().ui.autosaveStatus.evaluation).not.toBe("error");
      expect(saves).toHaveLength(1);
    });
  });

  describe("when the plan refused the save of the first experiment before the switch", () => {
    /** @scenario "A plan-refused save is not sent again when the experiment is left" */
    it("sends nothing again and shows no second error", async () => {
      const view = await openAWithSaveInFlight();
      const refusal = Object.assign(new Error("plan_limit"), {
        data: { error: { code: "plan_limit_exceeded", httpStatus: 403, meta: {} } },
      });
      markHandledGlobally(refusal);
      await answer(0, "reject", refusal);
      mocks.toast.mockClear();

      await goTo(view, "b-slug");
      await settle();

      expect(saves).toHaveLength(1);
      expect(mocks.toast).not.toHaveBeenCalled();
    });
  });

  describe("when the save of the first experiment failed with a passing error before the switch", () => {
    /** @scenario "A save that failed with a passing error is sent again when the experiment is left" */
    it("sends its edits again for a handled 503 that may clear", async () => {
      const view = await openAWithSaveInFlight();
      await answer(0, "reject", {
        data: {
          httpStatus: 503,
          error: { code: "upgrade_in_progress", httpStatus: 503, message: "upgrading", meta: {} },
        },
      });

      await goTo(view, "b-slug");

      expect(saves).toHaveLength(2);
      expect(saves[1]!.input.experimentId).toBe("a-id");
    });
  });

  describe("when the save of the first experiment failed before the switch", () => {
    /** @scenario "Edits of a failed save are sent again when the experiment is left" */
    it("sends its edits again, as the experiment is left", async () => {
      const view = await openAWithSaveInFlight();
      await answer(0, "reject", new Error("network down"));
      expect(saves).toHaveLength(1);

      await goTo(view, "b-slug");

      expect(saves).toHaveLength(2);
      expect(saves[1]!.input.experimentId).toBe("a-id");
      expect(saves[1]!.input.state.name).toBe("A edited");
    });
  });

  describe("when edits were made in the last debounce window before opening another experiment", () => {
    /** @scenario "Edits made just before opening another experiment are saved to the first" */
    it("saves them with the first experiment's id and version, and leaves the next alone", async () => {
      mocks.rows.set("a-slug", row("a-id", "a-slug", baseState({ name: "A" }), 3));
      mocks.rows.set("b-slug", row("b-id", "b-slug", baseState({ name: "B" }), 7));
      const view = await open("a-slug");
      act(() => store().setName("A late edit"));
      await act(async () => void vi.advanceTimersByTime(300));
      expect(saves).toHaveLength(0);

      await goTo(view, "b-slug");

      expect(saves).toHaveLength(1);
      expect(saves[0]!.input.experimentId).toBe("a-id");
      expect(saves[0]!.input.expectedVersion).toBe(3);
      expect(saves[0]!.input.state.name).toBe("A late edit");
      expect(store().experimentId).toBe("b-id");
      expect(store().name).toBe("B");

      await answer(0, "resolve", { id: "a-id", slug: "a-slug", version: 4, name: "A" });
      expect(store().experimentId).toBe("b-id");
      expect(store().workbenchVersion).toBe(7);
      await wait();
      expect(saves).toHaveLength(1);
    });

    /** @scenario "Edits made just before opening another experiment are saved to the first" */
    it("sends the version the earlier save of that experiment was acknowledged at", async () => {
      const view = await openAWithSaveInFlight();
      act(() => store().setName("A edited again"));
      await goTo(view, "b-slug");
      expect(saves).toHaveLength(1);

      await answer(0, "resolve", { id: "a-id", slug: "a-slug", version: 4, name: "A" });
      await act(async () => void vi.advanceTimersByTime(50));

      expect(saves).toHaveLength(2);
      expect(saves[1]!.input.experimentId).toBe("a-id");
      expect(saves[1]!.input.expectedVersion).toBe(4);
      expect(saves[1]!.input.state.name).toBe("A edited again");
      expect(store().experimentId).toBe("b-id");
      expect(store().workbenchVersion).toBe(7);
    });

    /** @scenario "Edits made just before opening another experiment are saved to the first" */
    it("sends nothing when nothing changed", async () => {
      mocks.rows.set("a-slug", row("a-id", "a-slug", baseState({ name: "A" }), 3));
      mocks.rows.set("b-slug", row("b-id", "b-slug", baseState({ name: "B" }), 7));
      const view = await open("a-slug");
      await goTo(view, "b-slug");
      expect(saves).toHaveLength(0);
    });
  });
});
