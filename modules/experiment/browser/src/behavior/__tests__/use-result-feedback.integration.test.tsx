/**
 * The feedback hook on the real tRPC client over a fetch the test answers, so the cache keys the
 * optimistic writes use are the ones the list query reads.
 * Spec: modules/experiment/specs/experiment-result-feedback.feature
 * @vitest-environment jsdom
 */
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { httpLink } from "@trpc/client";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { feedbackOfCell, type FeedbackEntry } from "../../model/result-feedback.ts";
import { experimentApi } from "../experiment-api.ts";
import { useResultFeedback } from "../use-result-feedback.ts";

const { showErrorToast } = vi.hoisted(() => ({ showErrorToast: vi.fn() }));

vi.mock("@langwatch/browser-host/errors", () => ({ showErrorToast }));
vi.mock("@langwatch/browser-host/session", () => ({
  useSession: () => ({ user: { id: "user-me", name: "Me" } }),
}));

const TRPC_URL = "http://ui.test/api/trpc";
const SCOPE = { projectId: "project-1", experimentId: "experiment-1" };
const CELL = { rowIndex: 0, targetId: "target-a", traceId: "trace-1" };

const entry = (overrides: Partial<FeedbackEntry>): FeedbackEntry => ({
  id: "fb-1",
  rowIndex: 0,
  targetId: "target-a",
  traceId: "trace-1",
  runId: "run-1",
  verdict: "up",
  comment: null,
  category: null,
  author: { id: "user-me", name: "Me" },
  createdAt: 1,
  updatedAt: 1,
  isStoredInRun: true,
  isOwn: true,
  ...overrides,
});

type Call = { path: string; input: Record<string, unknown> };

/** A fake server: `list` answers reads, `set` and `remove` answer writes with a response. */
function fakeServer({
  list,
  set,
  remove,
  categories = [],
}: {
  categories?: string[];
  list: (input: Record<string, unknown>) => FeedbackEntry[] | Promise<FeedbackEntry[]>;
  set?: (input: Record<string, unknown>, attempt: number) => Response | Promise<Response>;
  remove?: (input: Record<string, unknown>) => Response | Promise<Response>;
}) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const path = url.pathname.slice(new URL(TRPC_URL).pathname.length + 1);
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const input: Record<string, unknown> =
      body ?? JSON.parse(url.searchParams.get("input") ?? "{}");
    calls.push({ path, input });
    if (path === "experiments.listResultFeedback") {
      return Response.json({
        result: { data: { entries: await list(input), categories, isTruncated: false } },
      });
    }
    if (path === "experiments.setResultFeedback" && set) {
      const attempt = calls.filter((call) => call.path === path).length;
      return set(input, attempt);
    }
    if (path === "experiments.removeResultFeedback" && remove) return remove(input);
    throw new Error(`unexpected call to ${path}`);
  };
  return { calls, links: [httpLink({ url: TRPC_URL, fetch })] };
}

const answered = (data: unknown) => Response.json({ result: { data } });
const notStored = () =>
  Response.json(
    {
      error: {
        message: "not stored",
        code: -32009,
        data: {
          code: "CONFLICT",
          httpStatus: 409,
          error: { code: "experiment_result_not_stored", httpStatus: 409, retryable: true },
        },
      },
    },
    { status: 409 },
  );
const refused = () =>
  Response.json(
    {
      error: {
        message: "no",
        code: -32003,
        data: { code: "FORBIDDEN", httpStatus: 403 },
      },
    },
    { status: 403 },
  );

function renderFeedback({
  links,
  runId = "run-1",
  storedOnly = false,
}: {
  links: ReturnType<typeof fakeServer>["links"];
  runId?: string;
  storedOnly?: boolean;
}) {
  // The product's default: every read is trusted for five minutes.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000 } },
  });
  const client = experimentApi.createClient({ links });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <experimentApi.Provider client={client} queryClient={queryClient}>
      {children}
    </experimentApi.Provider>
  );
  const rendered = renderHook(
    (props: { runId: string }) => useResultFeedback({ ...SCOPE, runId: props.runId, storedOnly }),
    { wrapper, initialProps: { runId } },
  );
  return { ...rendered, queryClient };
}

const ownVerdictOf = (hook: { current: ReturnType<typeof useResultFeedback> }) =>
  feedbackOfCell({ index: hook.current.index, cell: CELL })[0];

describe("useResultFeedback", () => {
  beforeEach(() => {
    showErrorToast.mockReset();
  });
  afterEach(cleanup);

  /** @scenario A thumb saves at once and opens the comment box */
  it("shows a saved verdict at once and replaces it with what the server answered", async () => {
    let stored: FeedbackEntry[] = [];
    const server = fakeServer({
      list: () => stored,
      set: () => {
        stored = [entry({ id: "fb-server", verdict: "down" })];
        return answered(stored[0]);
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));

    await act(async () => {
      await result.current.rate({ cell: CELL, verdict: "down", comment: undefined });
    });

    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-server"));
    const write = server.calls.find((call) => call.path === "experiments.setResultFeedback");
    expect(write?.input).toMatchObject({ ...SCOPE, runId: "run-1", verdict: "down" });
  });

  /** @scenario A category is saved with the verdict */
  it("sends the category with the verdict and shows it at once", async () => {
    const server = fakeServer({
      list: () => [],
      set: () => new Promise<Response>(() => {}),
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));

    await act(async () => {
      void result.current.rate({
        cell: CELL,
        verdict: "down",
        comment: undefined,
        category: "  Wrong tone ",
      });
    });

    await waitFor(() => expect(ownVerdictOf(result)?.category).toBe("Wrong tone"));
    await waitFor(() =>
      expect(
        server.calls.find((call) => call.path === "experiments.setResultFeedback")?.input,
      ).toMatchObject({ category: "  Wrong tone " }),
    );
  });

  /** @scenario A category is saved with the verdict */
  it("leaves the category out of a write that sends none, so the saved one is kept", async () => {
    const server = fakeServer({
      list: () => [entry({ category: "Wrong tone" })],
      set: () => new Promise<Response>(() => {}),
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(ownVerdictOf(result)?.category).toBe("Wrong tone"));

    await act(async () => {
      void result.current.rate({ cell: CELL, verdict: "up", comment: undefined });
    });

    expect(ownVerdictOf(result)?.category).toBe("Wrong tone");
    await waitFor(() =>
      expect(
        server.calls.find((call) => call.path === "experiments.setResultFeedback")?.input,
      ).not.toHaveProperty("category"),
    );
  });

  /** @scenario The category box suggests the categories already used in the experiment */
  it("hands over the experiment's categories from the list", async () => {
    const server = fakeServer({ list: () => [], categories: ["Wrong tone", "Too long"] });
    const { result } = renderFeedback({ links: server.links });

    await waitFor(() => expect(result.current.categories).toEqual(["Wrong tone", "Too long"]));
  });

  /** @scenario The next experiment's list offers no category from the previous experiment while it loads */
  it("offers no category while the next run's list is still loading", async () => {
    const server = fakeServer({
      list: (input) => (input.runId === "run-1" ? [] : new Promise<FeedbackEntry[]>(() => {})),
      categories: ["Wrong tone"],
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.categories).toEqual(["Wrong tone"]));

    rerender({ runId: "run-2" });

    await waitFor(() => expect(server.calls).toHaveLength(2));
    expect(result.current.categories).toEqual([]);
  });

  /** @scenario A refused save puts the screen back */
  it("puts the earlier verdict back and tells the person when the server refuses", async () => {
    const earlier = entry({ id: "fb-earlier", verdict: "up", comment: "Good" });
    const server = fakeServer({ list: () => [earlier], set: () => refused() });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-earlier"));

    await act(async () => {
      await result.current.rate({ cell: CELL, verdict: "down", comment: "Good" });
    });

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(ownVerdictOf(result)?.verdict).toBe("up"));
  });

  it("reads once, keeps its index and keeps a pending write however often the table renders", async () => {
    let answer: (response: Response) => void = () => {};
    const server = fakeServer({
      list: () => [entry({ id: "fb-other", traceId: "trace-2", rowIndex: 1 })],
      set: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.index.size).toBe(1));
    const readsOf = () =>
      server.calls.filter((call) => call.path === "experiments.listResultFeedback").length;
    const { index, rate } = result.current;

    for (let render = 0; render < 5; render += 1) rerender({ runId: "run-1" });
    expect(readsOf()).toBe(1);
    // The React Compiler holds it, so a render does not index every verdict again.
    expect(result.current.index).toBe(index);

    // The callback of an earlier render still writes.
    let saving: Promise<boolean> = Promise.resolve(false);
    act(() => {
      saving = rate({ cell: CELL, verdict: "down", comment: undefined });
    });
    await waitFor(() => expect(ownVerdictOf(result)?.verdict).toBe("down"));
    for (let render = 0; render < 5; render += 1) rerender({ runId: "run-1" });
    expect(ownVerdictOf(result)?.verdict).toBe("down");

    await act(async () => {
      answer(answered(entry({ id: "fb-server", verdict: "down" })));
      expect(await saving).toBe(true);
    });
    expect(readsOf()).toBe(2);
  });

  /** @scenario A failed read of the verdicts says so and can be tried again */
  it("reports a failed read and reads again on retry", async () => {
    let isDown = true;
    const server = fakeServer({
      list: () => {
        if (isDown) throw new Error("down");
        return [entry({ id: "fb-own" })];
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.readError).not.toBeNull());

    isDown = false;
    act(() => result.current.retryRead());

    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-own"));
    expect(result.current.readError).toBeNull();
  });

  /** @scenario A refused save puts the screen back */
  it("puts the earlier verdict back at once when another write keeps the list from being read", async () => {
    const earlier = entry({ id: "fb-earlier", verdict: "up", comment: "Good" });
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    const server = fakeServer({
      list: () => [earlier],
      set: async (input) => {
        if (input.targetId !== "target-b") return refused();
        await gate;
        return answered(entry({ id: "fb-b", targetId: "target-b", traceId: "trace-2" }));
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-earlier"));
    const readsBefore = () =>
      server.calls.filter((call) => call.path === "experiments.listResultFeedback").length;
    const other = { rowIndex: 1, targetId: "target-b", traceId: "trace-2" };
    let slow: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      slow = result.current.rate({ cell: other, verdict: "up", comment: undefined });
    });
    const reads = readsBefore();

    await act(async () => {
      await result.current.rate({ cell: CELL, verdict: "down", comment: "Good" });
    });

    expect(showErrorToast).toHaveBeenCalledTimes(1);
    expect(readsBefore()).toBe(reads);
    expect(ownVerdictOf(result)).toMatchObject({ verdict: "up", comment: "Good" });
    openGate();
    await act(async () => {
      await slow;
    });
  });

  /** @scenario A refused removal puts the verdict back */
  it("puts a verdict back at once and tells the person when a removal is refused", async () => {
    const earlier = entry({ id: "fb-earlier", verdict: "up", comment: "Good" });
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    const server = fakeServer({
      list: () => [earlier],
      set: async () => {
        await gate;
        return answered(entry({ id: "fb-b", targetId: "target-b", traceId: "trace-2" }));
      },
      remove: () => refused(),
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-earlier"));
    const reads = () =>
      server.calls.filter((call) => call.path === "experiments.listResultFeedback").length;
    const other = { rowIndex: 1, targetId: "target-b", traceId: "trace-2" };
    let slow: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      slow = result.current.rate({ cell: other, verdict: "up", comment: undefined });
    });
    const before = reads();

    await act(async () => {
      await result.current.remove(earlier);
    });

    expect(showErrorToast).toHaveBeenCalledTimes(1);
    expect(reads()).toBe(before);
    expect(ownVerdictOf(result)).toMatchObject({ id: "fb-earlier", comment: "Good" });
    openGate();
    await act(async () => {
      await slow;
    });
  });

  /** @scenario A write the run has not stored yet is asked again */
  it("asks again when the run has not stored the output yet", async () => {
    let stored: FeedbackEntry[] = [];
    const server = fakeServer({
      list: () => stored,
      set: (_input, attempt) => {
        if (attempt === 1) return notStored();
        stored = [entry({ id: "fb-server" })];
        return answered(stored[0]);
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));

    await act(async () => {
      await result.current.rate({ cell: CELL, verdict: "up", comment: undefined });
    });

    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-server"), { timeout: 4000 });
    const writes = server.calls.filter((call) => call.path === "experiments.setResultFeedback");
    expect(writes).toHaveLength(2);
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  /** @scenario Removing a verdict is a button in the comment box */
  it("removes only the verdict it is given", async () => {
    let stored = [entry({ id: "fb-own" }), entry({ id: "fb-other", isOwn: false })];
    const server = fakeServer({
      list: () => stored,
      remove: () => {
        stored = stored.filter((item) => item.id !== "fb-own");
        return answered({ id: "fb-own" });
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() =>
      expect(feedbackOfCell({ index: result.current.index, cell: CELL })).toHaveLength(2),
    );

    await act(async () => {
      await result.current.remove(stored[0]!);
    });

    await waitFor(() =>
      expect(
        feedbackOfCell({ index: result.current.index, cell: CELL }).map((item) => item.id),
      ).toEqual(["fb-other"]),
    );
    const write = server.calls.find((call) => call.path === "experiments.removeResultFeedback");
    expect(write?.input).toMatchObject({ ...SCOPE, id: "fb-own" });
  });

  /** @scenario A carried verdict stays after a rerun and a superseded one drops */
  it("keeps a carried verdict across a run id change and drops one the server stopped listing", async () => {
    const carried = entry({ id: "fb-carried", traceId: "trace-1" });
    const superseded = entry({ id: "fb-old", traceId: "trace-2", targetId: "target-b" });
    const server = fakeServer({
      list: (input) => (input.runId === "run-1" ? [carried, superseded] : [carried]),
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.index.size).toBe(2));

    rerender({ runId: "run-2" });

    expect(ownVerdictOf(result)?.id).toBe("fb-carried");
    await waitFor(() => expect(result.current.index.size).toBe(1));
  });

  /** @scenario A traced verdict stays listed while its cell is still being stored */
  it("lists a verdict the run has not stored yet in the workbench but not on the results page", async () => {
    const pending = entry({ isStoredInRun: false });
    const workbench = renderFeedback({
      links: fakeServer({ list: () => [pending] }).links,
      storedOnly: false,
    });
    const results = renderFeedback({
      links: fakeServer({ list: () => [pending] }).links,
      storedOnly: true,
    });

    await waitFor(() => expect(ownVerdictOf(workbench.result)?.id).toBe("fb-1"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(results.result.current.index.size).toBe(0);
    expect(ownVerdictOf(results.result)).toBeUndefined();
  });

  /** @scenario Writes to one cell run in order and leave one entry */
  it("sends writes to one cell in order and leaves one entry", async () => {
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const saved = entry({ id: "fb-server", comment: "Too curt" });
    let stored: FeedbackEntry[] = [];
    const server = fakeServer({
      list: () => stored,
      set: async (_input, attempt) => {
        if (attempt === 1) await firstGate;
        stored = [saved];
        return answered(saved);
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));

    let both: Promise<unknown> = Promise.resolve();
    await act(async () => {
      const first = result.current.rate({ cell: CELL, verdict: "up", comment: undefined });
      const second = result.current.rate({ cell: CELL, verdict: "up", comment: "Too curt" });
      both = Promise.all([first, second]);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const writesBefore = server.calls.filter((c) => c.path === "experiments.setResultFeedback");
    expect(writesBefore).toHaveLength(1);

    releaseFirst();
    await act(async () => {
      await both;
    });

    const writes = server.calls.filter((c) => c.path === "experiments.setResultFeedback");
    expect(writes.map((write) => write.input.comment)).toEqual([undefined, "Too curt"]);
    expect(feedbackOfCell({ index: result.current.index, cell: CELL })).toHaveLength(1);
  });

  /** @scenario Rows sharing one trace keep their own verdicts on the results page */
  it("rates one row of a shared trace without touching the other row's verdict", async () => {
    const row0 = entry({ id: "fb-row0", rowIndex: 0 });
    const saved = entry({ id: "fb-row1", rowIndex: 1 });
    let stored = [row0];
    const server = fakeServer({
      list: () => stored,
      set: () => {
        stored = [row0, saved];
        return answered(saved);
      },
    });
    const { result } = renderFeedback({ links: server.links, storedOnly: true });
    const cell1 = { ...CELL, rowIndex: 1 };
    await waitFor(() =>
      expect(feedbackOfCell({ index: result.current.index, cell: CELL })).toHaveLength(1),
    );
    expect(feedbackOfCell({ index: result.current.index, cell: cell1 })).toHaveLength(0);

    await act(async () => {
      await result.current.rate({ cell: cell1, verdict: "up", comment: undefined });
    });

    const write = server.calls.find((call) => call.path === "experiments.setResultFeedback");
    expect(write?.input.rowIndex).toBe(1);
    const ids = (cell: typeof CELL) =>
      feedbackOfCell({ index: result.current.index, cell }).map((item) => item.id);
    expect(ids(CELL)).toEqual(["fb-row0"]);
    await waitFor(() => expect(ids(cell1)).toEqual(["fb-row1"]));
  });

  /** @scenario A verdict still being saved stays when the list is read again by an event */
  it("keeps pending verdicts on screen when a run event reads the list again", async () => {
    let releaseSlow: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const cell2 = { rowIndex: 1, targetId: "target-a", traceId: "trace-2" };
    const server = fakeServer({
      list: () => [],
      set: async (input) => {
        await gate;
        return answered(
          entry({
            id: `fb-${String(input.traceId)}`,
            traceId: String(input.traceId),
            rowIndex: Number(input.rowIndex),
          }),
        );
      },
    });
    const { result, queryClient } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));

    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      first = result.current.rate({ cell: CELL, verdict: "up", comment: undefined });
      second = result.current.rate({ cell: cell2, verdict: "down", comment: undefined });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      await queryClient.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(server.calls.filter((call) => call.path.endsWith("listResultFeedback")).length).toBe(2);
    expect(ownVerdictOf(result)?.verdict).toBe("up");
    expect(feedbackOfCell({ index: result.current.index, cell: cell2 })[0]?.verdict).toBe("down");
    releaseSlow();
    await act(async () => {
      await Promise.all([first, second]);
    });
  });

  /** @scenario A verdict still being saved on an untraced cell is not shown on another run */
  it("does not lay a pending untraced verdict over another run's cell", async () => {
    let releaseSlow: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const untracedCell = { rowIndex: 0, targetId: "target-a", traceId: null };
    const server = fakeServer({
      list: () => [],
      set: async () => {
        await gate;
        return answered(entry({ id: "fb-row", traceId: null }));
      },
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));

    let saving: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      saving = result.current.rate({ cell: untracedCell, verdict: "down", comment: undefined });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(feedbackOfCell({ index: result.current.index, cell: untracedCell })).toHaveLength(1);

    rerender({ runId: "run-2" });
    await waitFor(() =>
      expect(server.calls.filter((call) => call.path.endsWith("listResultFeedback"))).toHaveLength(
        2,
      ),
    );
    expect(feedbackOfCell({ index: result.current.index, cell: untracedCell })).toEqual([]);

    releaseSlow();
    await act(async () => {
      await saving;
    });
  });

  /** @scenario A verdict still being saved stays while another write settles */
  it("keeps a slow verdict on screen when a write to another cell settles", async () => {
    let releaseSlow: () => void = () => {};
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const cell2 = { rowIndex: 1, targetId: "target-a", traceId: "trace-2" };
    const server = fakeServer({
      list: () => [],
      set: async (input) => {
        if (input.traceId === "trace-2") await slowGate;
        return answered(
          entry({
            id: `fb-${String(input.traceId)}`,
            traceId: String(input.traceId),
            rowIndex: Number(input.rowIndex),
          }),
        );
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));

    let slow: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      slow = result.current.rate({ cell: cell2, verdict: "up", comment: undefined });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      await result.current.rate({ cell: CELL, verdict: "up", comment: undefined });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(feedbackOfCell({ index: result.current.index, cell: cell2 })).toHaveLength(1);
    releaseSlow();
    await act(async () => {
      await slow;
    });
  });

  /** @scenario Thumbs are not offered without a run to rate in */
  it("does not offer rating while the board has no run id", () => {
    const server = fakeServer({ list: () => [] });
    const { result } = renderFeedback({ links: server.links, runId: "" });

    expect(result.current.mayRate).toBe(false);
  });

  /** @scenario A rating sent without a comment keeps the saved comment */
  it("shows the saved comment on a rating sent without one", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const earlier = entry({ id: "fb-earlier", verdict: "up", comment: "Good" });
    const server = fakeServer({
      list: () => [earlier],
      set: async () => {
        await gate;
        return answered({ ...earlier, verdict: "down" });
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-earlier"));

    let pending: Promise<unknown> = Promise.resolve();
    await act(async () => {
      pending = result.current.rate({ cell: CELL, verdict: "down", comment: undefined });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(ownVerdictOf(result)).toMatchObject({ verdict: "down", comment: "Good" });
    release();
    await act(async () => {
      await pending;
    });
  });

  /** @scenario Rating while the next run's list loads keeps the other verdicts on screen */
  it("keeps the other verdicts on screen when a rating lands while the new list loads", async () => {
    const other = entry({ id: "fb-other", targetId: "target-b", traceId: "trace-9" });
    const carried = entry({ id: "fb-carried" });
    const never = new Promise<FeedbackEntry[]>(() => {});
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = fakeServer({
      list: (input) => (input.runId === "run-1" ? [carried, other] : never),
      set: async () => {
        await gate;
        return answered(entry({ id: "fb-new", targetId: "target-c", traceId: "trace-5" }));
      },
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.index.size).toBe(2));

    rerender({ runId: "run-2" });
    let pending: Promise<unknown> = Promise.resolve();
    await act(async () => {
      pending = result.current.rate({
        cell: { rowIndex: 0, targetId: "target-c", traceId: "trace-5" },
        verdict: "up",
        comment: undefined,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.index.size).toBe(3);
    release();
    await act(async () => {
      await pending;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(result.current.index.size).toBe(3);
  });

  /** @scenario A verdict matched by row stays with its run while another run loads */
  it("does not show the previous run's untraced verdict on the next run while it loads", async () => {
    const untraced = entry({ id: "fb-row", traceId: null });
    const traced = entry({ id: "fb-traced", targetId: "target-b", traceId: "trace-7" });
    const never = new Promise<FeedbackEntry[]>(() => {});
    const server = fakeServer({
      list: (input) => (input.runId === "run-1" ? [untraced, traced] : never),
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.index.size).toBe(2));

    rerender({ runId: "run-2" });

    const untracedCell = { rowIndex: 0, targetId: "target-a", traceId: null };
    expect(feedbackOfCell({ index: result.current.index, cell: untracedCell })).toEqual([]);
    expect(
      feedbackOfCell({
        index: result.current.index,
        cell: { rowIndex: 3, targetId: "target-b", traceId: "trace-7" },
      }),
    ).toHaveLength(1);
  });

  /** @scenario A removal waits for the write queued on the same cell */
  it("sends a removal after the save already queued on its cell", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const saved = entry({ id: "fb-own" });
    let stored: FeedbackEntry[] = [saved];
    const server = fakeServer({
      list: () => stored,
      set: async () => {
        await gate;
        return answered(saved);
      },
      remove: () => {
        stored = [];
        return answered({ id: "fb-own" });
      },
    });
    const { result } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.index.size).toBe(1));

    let removal: Promise<unknown> = Promise.resolve();
    await act(async () => {
      void result.current.rate({ cell: CELL, verdict: "down", comment: undefined });
      removal = result.current.remove(saved);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(server.calls.some((call) => call.path === "experiments.removeResultFeedback")).toBe(
      false,
    );
    release();
    await act(async () => {
      await removal;
    });

    const order = server.calls
      .map((call) => call.path)
      .filter((path) => path !== "experiments.listResultFeedback");
    expect(order).toEqual(["experiments.setResultFeedback", "experiments.removeResultFeedback"]);
  });

  /** @scenario A removal on one run is seen on another run of the experiment */
  it("does not bring a removed verdict back when switching to a run read earlier", async () => {
    let stored = [entry({ id: "fb-own" })];
    const server = fakeServer({
      list: () => stored,
      remove: () => {
        stored = [];
        return answered({ id: "fb-own" });
      },
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(result.current.index.size).toBe(1));
    rerender({ runId: "run-2" });
    await waitFor(() =>
      expect(server.calls.filter((c) => c.input.runId === "run-2")).toHaveLength(1),
    );

    await act(async () => {
      await result.current.remove(stored[0] ?? entry({ id: "fb-own" }));
    });
    rerender({ runId: "run-1" });

    await waitFor(() => expect(result.current.index.size).toBe(0));
  });

  /** @scenario A verdict given on one run is seen on another run of the experiment */
  it("shows a verdict given on one run when switching to a run read earlier", async () => {
    let stored: FeedbackEntry[] = [];
    const server = fakeServer({
      list: () => stored,
      set: () => {
        stored = [entry({ id: "fb-new" })];
        return answered(stored[0]);
      },
    });
    const { result, rerender } = renderFeedback({ links: server.links });
    await waitFor(() => expect(server.calls).toHaveLength(1));
    rerender({ runId: "run-2" });
    await waitFor(() => expect(server.calls).toHaveLength(2));

    await act(async () => {
      await result.current.rate({ cell: CELL, verdict: "up", comment: undefined });
    });
    rerender({ runId: "run-1" });

    await waitFor(() => expect(ownVerdictOf(result)?.id).toBe("fb-new"));
  });
});
