/**
 * Coming back to an experiment after opening another: the editor shows what the server
 * holds for it now, edits and version included, through a real query cache and a server
 * that keeps state.
 * @see specs/experiments-v3/experiment-replicate.feature
 * @vitest-environment jsdom
 */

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
  /** The server: one row per slug, saves bump the version and keep the state. */
  rows: new Map<string, Row>(),
  /** Holds saves until released, to keep one in flight. */
  hold: { on: false, release: [] as (() => void)[] },
  saves: [] as { experimentId: string; expectedVersion: number | undefined }[],
  route: { slug: "" },
}));

vi.mock("../../experiment-api.ts", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const bySlug = (slug: string) =>
    [...mocks.rows.values()].find((r) => r.slug === slug) as Row | undefined;
  return {
    experimentApi: {
      useUtils: () => ({
        experiments: {
          getEvaluationsV3BySlug: { reset: vi.fn(), fetch: vi.fn() },
        },
      }),
      experiments: {
        saveEvaluationsV3: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: {
              experimentId: string;
              expectedVersion: number | undefined;
              state: Record<string, unknown>;
            }) => {
              mocks.saves.push({
                experimentId: input.experimentId,
                expectedVersion: input.expectedVersion,
              });
              if (mocks.hold.on) await new Promise<void>((r) => mocks.hold.release.push(r));
              const row = mocks.rows.get(input.experimentId)!;
              row.version += 1;
              row.workbenchState = JSON.parse(JSON.stringify(input.state));
              return { id: row.id, slug: row.slug, version: row.version, name: input.state.name };
            },
          }),
        },
        getEvaluationsV3BySlug: {
          // The tRPC key shape the hook invalidates by, over the real query cache.
          useQuery: (input: { experimentSlug: string }, options: { enabled?: boolean }) =>
            useQuery({
              queryKey: [["experiments", "getEvaluationsV3BySlug"], { input }],
              queryFn: async () => {
                await Promise.resolve();
                return JSON.parse(JSON.stringify(bySlug(input.experimentSlug) ?? null));
              },
              enabled: options?.enabled !== false,
            }),
        },
      },
    },
  };
});

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { slug: mocks.route.slug }, push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1", slug: "project" } }),
}));
vi.mock("@langwatch/browser-host/toaster", () => ({ toaster: { create: vi.fn() } }));
vi.mock("../../../model/posthog-error-capture.ts", () => ({
  captureException: vi.fn(),
  toError: vi.fn((e) => (e instanceof Error ? e : new Error(String(e)))),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useAutosaveEvaluationsV3 } from "../use-autosave-evaluations-v3.ts";

let queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

const baseState = (name: string) => ({
  name,
  datasets: [
    {
      id: "ds-1",
      name: "Inline",
      type: "inline",
      columns: [{ id: "input", name: "input", type: "string" }],
      inline: {
        columns: [{ id: "input", name: "input", type: "string" }],
        records: { input: ["x", "x"] },
      },
    },
  ],
  activeDatasetId: "ds-1",
  evaluators: [],
  targets: [],
});
const seed = (id: string, version: number) =>
  mocks.rows.set(id, {
    id,
    slug: `${id}-slug`,
    version,
    workbenchState: baseState(id.toUpperCase()),
  } as Row);

const settle = () => act(async () => void vi.advanceTimersByTime(50));
const settleWell = async () => {
  for (let i = 0; i < 4; i++) await settle();
};
const wait = () => act(async () => void vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS + 100));
const store = () => useEvaluationsV3Store.getState();
const goTo = async (view: { rerender: (ui: React.ReactElement) => void }, slug: string) => {
  mocks.route.slug = slug;
  view.rerender(tree());
  await settleWell();
};
const openA = async () => {
  seed("a", 3);
  seed("b", 7);
  mocks.route.slug = "a-slug";
  const view = renderWithDesignSystem(tree());
  await settleWell();
  expect(store().experimentId).toBe("a");
  expect(store().workbenchVersion).toBe(3);
  return view;
};

describe("returning to an experiment after opening another", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.rows.clear();
    mocks.saves.length = 0;
    mocks.hold.on = false;
    mocks.hold.release.length = 0;
    store().reset();
    useWorkbenchAccessRefusal.getState().reset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** @scenario "Returning to an experiment shows what was last saved to it" */
  it("shows the edit and version of a save that finished before the switch", async () => {
    const view = await openA();
    act(() => store().setName("A edited"));
    await wait();
    await settleWell();
    expect(mocks.rows.get("a")!.version).toBe(4);

    await goTo(view, "b-slug");
    expect(store().experimentId).toBe("b");
    await goTo(view, "a-slug");

    expect(store().experimentId).toBe("a");
    expect(store().name).toBe("A edited");
    expect(store().workbenchVersion).toBe(4);
  });

  /** @scenario "Returning to an experiment shows what was last saved to it" */
  it("shows the edit and version of the save sent when the experiment was left", async () => {
    const view = await openA();
    act(() => store().setName("A edited"));
    await act(async () => void vi.advanceTimersByTime(300));

    await goTo(view, "b-slug");
    await settleWell();
    expect(mocks.rows.get("a")!.version).toBe(4);
    await goTo(view, "a-slug");

    expect(store().name).toBe("A edited");
    expect(store().workbenchVersion).toBe(4);
  });

  /** @scenario "Returning to an experiment shows what was last saved to it" */
  it("waits for the save still in flight, then shows its edit and version", async () => {
    const view = await openA();
    act(() => store().setName("A edited"));
    await act(async () => void vi.advanceTimersByTime(300));
    mocks.hold.on = true;

    await goTo(view, "b-slug");
    await goTo(view, "a-slug");
    expect(mocks.saves).toHaveLength(1);
    mocks.hold.on = false;
    await act(async () => mocks.hold.release.splice(0).forEach((release) => release()));
    await settleWell();

    expect(store().experimentId).toBe("a");
    expect(store().name).toBe("A edited");
    expect(store().workbenchVersion).toBe(4);
    // Nothing is refused as out of date afterwards.
    act(() => store().setName("A again"));
    await wait();
    await settleWell();
    expect(mocks.saves.at(-1)).toEqual({ experimentId: "a", expectedVersion: 4 });
    expect(store().staleWorkbench).toBeUndefined();
  });

  /** @scenario "A saved experiment opened again waits for the saves queued for it" */
  it("keeps the edits of an experiment left while a slower save of another was in flight", async () => {
    const view = await openA();
    seed("c", 2);
    mocks.hold.on = true;
    act(() => store().setName("A edited"));
    await wait();
    expect(mocks.saves).toHaveLength(1);
    mocks.hold.on = false;

    await goTo(view, "b-slug");
    expect(store().experimentId).toBe("b");
    act(() => store().setName("B edited"));
    await act(async () => void vi.advanceTimersByTime(300));
    await goTo(view, "c-slug");
    expect(store().experimentId).toBe("c");
    await goTo(view, "b-slug");
    // B's save is still queued behind A's: its old copy is not taken in meanwhile.
    expect(store().experimentId).toBe("c");

    await act(async () => mocks.hold.release.splice(0).forEach((release) => release()));
    await settleWell();
    expect(store().experimentId).toBe("b");
    expect(store().name).toBe("B edited");
    expect(store().workbenchVersion).toBe(8);

    await wait();
    await settleWell();
    expect(mocks.saves.map((save) => save.experimentId)).toEqual(["a", "b"]);
    expect(mocks.rows.get("b")!.version).toBe(8);
    expect((mocks.rows.get("b")!.workbenchState as { name: string }).name).toBe("B edited");
  });
});
