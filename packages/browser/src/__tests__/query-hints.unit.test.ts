/**
 * A visible tab's hint stream. packages/api/specs/read-hints.feature.
 */

import { trpcQueryKey } from "@langwatch/api/web";
import { readHintGap } from "@langwatch/browser-host/cache-tiers";
import {
  UiRpc,
  type UiRpcSubscription,
  type UiRpcSubscriptionHandlers,
} from "@langwatch/browser-host/capabilities";
import { focusManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createUiQueryClient } from "../wire/query-client.ts";
import {
  readHintStreamOver,
  startUiQueryHints,
  type UiQueryHintStream,
} from "../wire/query-hints.ts";

const graphKey = trpcQueryKey("organization.getScopeGraph", { input: {}, type: "query" });
const projectsKey = trpcQueryKey("project.getAll", { input: {}, type: "query" });

function fakeStream() {
  const opened: { onHint: (hint: unknown) => void }[] = [];
  let open = 0;
  const stream: UiQueryHintStream = (handlers) => {
    opened.push(handlers);
    open += 1;
    return () => void (open -= 1);
  };
  return { stream, opened, openCount: () => open, latest: () => opened[opened.length - 1] };
}

function fakeChannel() {
  const sent: unknown[] = [];
  return {
    sent,
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage: (message: unknown) => void sent.push(message),
    close: () => void 0,
  };
}

/** A read mounted by one observer; `fetches` counts its network calls. */
async function mount({
  queryClient,
  queryKey,
}: {
  queryClient: QueryClient;
  queryKey: readonly unknown[];
}) {
  let fetches = 0;
  const queryFn = async () => ({ fetch: ++fetches });
  const observer = new QueryObserver(queryClient, { queryKey, queryFn, staleTime: 30_000 });
  const unsubscribe = observer.subscribe(() => void 0);
  await vi.waitFor(() => expect(fetches).toBe(1));
  return { fetches: () => fetches, unsubscribe };
}

const isStale = ({
  queryClient,
  queryKey,
}: {
  queryClient: QueryClient;
  queryKey: readonly unknown[];
}) => queryClient.getQueryCache().find({ queryKey, exact: true })?.state.isInvalidated;

/** A browser that refuses a channel (opaque origin, privacy mode). */
class RefusedBroadcastChannel {
  constructor() {
    throw new Error("refused");
  }
}

afterEach(() => {
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
});

describe("startUiQueryHints", () => {
  /** @scenario "Only a visible tab holds the hint stream" */
  it("opens one stream while visible and closes it when hidden", () => {
    focusManager.setFocused(true);
    const { stream, openCount } = fakeStream();
    const stop = startUiQueryHints({
      queryClient: new QueryClient(),
      stream,
      channel: fakeChannel(),
    });

    expect(openCount()).toBe(1);
    focusManager.setFocused(false);
    expect(openCount()).toBe(0);
    focusManager.setFocused(true);
    expect(openCount()).toBe(1);
    stop();
    expect(openCount()).toBe(0);
  });

  /** @scenario "Only a visible tab holds the hint stream" */
  it("keeps the stream and refetches in a visible tab whose window lost focus", async () => {
    const unfocused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      const queryClient = createUiQueryClient();
      const graph = await mount({ queryClient, queryKey: graphKey });
      const { stream, openCount, latest } = fakeStream();
      const stop = startUiQueryHints({ queryClient, stream, channel: fakeChannel() });
      window.dispatchEvent(new Event("blur"));
      document.dispatchEvent(new Event("visibilitychange"));

      expect(focusManager.isFocused()).toBe(true);
      expect(openCount()).toBe(1);
      latest()?.onHint({ path: "organization.getScopeGraph" });
      await vi.waitFor(() => expect(graph.fetches()).toBe(2));
      stop();
    } finally {
      unfocused.mockRestore();
    }
  });

  it("opens no stream in a tab that starts hidden", () => {
    focusManager.setFocused(false);
    const { stream, openCount } = fakeStream();
    startUiQueryHints({ queryClient: new QueryClient(), stream, channel: fakeChannel() })();

    expect(openCount()).toBe(0);
  });

  /** @scenario "A hint refetches the mounted reads of its procedure and no others" */
  it("refetches only the reads under the hinted path", async () => {
    focusManager.setFocused(true);
    const queryClient = new QueryClient();
    const graph = await mount({ queryClient, queryKey: graphKey });
    const projects = await mount({ queryClient, queryKey: projectsKey });
    const { stream, latest } = fakeStream();
    startUiQueryHints({ queryClient, stream, channel: fakeChannel() });

    latest()?.onHint({ path: "organization.getScopeGraph", tenant: { organizationId: "acme" } });

    await vi.waitFor(() => expect(graph.fetches()).toBe(2));
    expect(projects.fetches()).toBe(1);
  });

  /** @scenario "A hint is passed to the other tabs, which mark the read stale without fetching" */
  it("posts the path to other tabs, which mark it stale and fetch nothing", async () => {
    focusManager.setFocused(true);
    const focusedChannel = fakeChannel();
    const { stream, latest } = fakeStream();
    startUiQueryHints({ queryClient: new QueryClient(), stream, channel: focusedChannel });
    latest()?.onHint({ path: "organization.getScopeGraph" });
    expect(focusedChannel.sent).toEqual([{ path: "organization.getScopeGraph" }]);

    focusManager.setFocused(false);
    const hidden = new QueryClient();
    const graph = await mount({ queryClient: hidden, queryKey: graphKey });
    const hiddenChannel = fakeChannel();
    startUiQueryHints({ queryClient: hidden, stream: fakeStream().stream, channel: hiddenChannel });
    hiddenChannel.onmessage?.(new MessageEvent("message", { data: focusedChannel.sent[0] }));

    await vi.waitFor(() => expect(isStale({ queryClient: hidden, queryKey: graphKey })).toBe(true));
    expect(graph.fetches()).toBe(1);
  });

  /** @scenario "A reopened stream leaves fresh reads alone" */
  it("revalidates nothing when the stream reopens", async () => {
    focusManager.setFocused(true);
    const queryClient = new QueryClient();
    const graph = await mount({ queryClient, queryKey: graphKey });
    const projects = await mount({ queryClient, queryKey: projectsKey });
    const { stream, opened } = fakeStream();
    startUiQueryHints({ queryClient, stream, channel: fakeChannel() });

    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(opened).toHaveLength(2);
    expect(graph.fetches()).toBe(1);
    expect(projects.fetches()).toBe(1);
    expect(isStale({ queryClient, queryKey: graphKey })).toBe(false);
  });

  /** @scenario "A malformed hint is ignored" */
  it("ignores a hint with no path", async () => {
    focusManager.setFocused(true);
    const queryClient = new QueryClient();
    const graph = await mount({ queryClient, queryKey: graphKey });
    const channel = fakeChannel();
    const { stream, latest } = fakeStream();
    startUiQueryHints({ queryClient, stream, channel });

    latest()?.onHint({ tenant: { organizationId: "acme" } });
    latest()?.onHint("organization.getScopeGraph");

    expect(isStale({ queryClient, queryKey: graphKey })).toBe(false);
    expect(graph.fetches()).toBe(1);
    expect(channel.sent).toEqual([]);
  });

  /** @scenario "A tab without a broadcast channel still refetches on a hint" */
  it("refetches without a channel", async () => {
    focusManager.setFocused(true);
    const queryClient = new QueryClient();
    const graph = await mount({ queryClient, queryKey: graphKey });
    vi.stubGlobal("BroadcastChannel", RefusedBroadcastChannel);
    const { stream, latest } = fakeStream();
    startUiQueryHints({ queryClient, stream });

    latest()?.onHint({ path: "organization.getScopeGraph" });

    await vi.waitFor(() => expect(graph.fetches()).toBe(2));
  });
});

describe("a read that is hinted faster than it is answered", () => {
  const HINT = { path: "organization.getScopeGraph" };

  /** A read mounted under a stream; each answer takes `answerMs`. Times are the fetches' starts. */
  async function mountHinted({ answerMs, gapMs }: { answerMs: number; gapMs?: number }) {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const queryClient = new QueryClient();
    const starts: number[] = [];
    const observer = new QueryObserver(queryClient, {
      queryKey: graphKey,
      queryFn: async () => {
        starts.push(Date.now());
        const answer = starts.length;
        await new Promise((resolve) => setTimeout(resolve, answerMs));
        return answer;
      },
      staleTime: Infinity,
      ...(gapMs === undefined ? {} : { meta: readHintGap({ gapMs }) }),
    });
    const shown: unknown[] = [];
    observer.subscribe(({ data }) => void (shown.at(-1) === data || shown.push(data)));
    await vi.advanceTimersByTimeAsync(answerMs);
    const { stream, latest } = fakeStream();
    startUiQueryHints({ queryClient, stream, channel: fakeChannel() });
    const opened = Date.now();

    return {
      queryClient,
      shown,
      hint: () => latest()?.onHint(HINT),
      refetchedAt: () => starts.slice(1).map((at) => at - opened),
    };
  }

  afterEach(() => void vi.useRealTimers());

  /** @scenario "Hints that arrive while a read is in flight are answered by one read after it" */
  it("keeps the read in flight and sends one more after it", async () => {
    const { hint, refetchedAt, shown } = await mountHinted({ answerMs: 1_000 });

    for (let hints = 0; hints < 6; hints += 1) {
      hint();
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(5_000);

    expect(refetchedAt()).toEqual([0, 1_000]);
    expect(shown).toEqual([1, 2, 3]);
  });

  /** @scenario "A read slower than its hints still shows new answers" */
  it("shows each answer while the hints keep arriving", async () => {
    const { hint, shown } = await mountHinted({ answerMs: 1_500 });

    for (let hints = 0; hints < 12; hints += 1) {
      hint();
      await vi.advanceTimersByTimeAsync(500);
    }

    expect(shown.length).toBeGreaterThan(3);
  });

  /** @scenario "A heavy read is refetched at most once per gap, and once more after its last hint" */
  it("spaces a heavy read's refetches by its gap and ends on one after the last hint", async () => {
    const { hint, refetchedAt } = await mountHinted({ answerMs: 100, gapMs: 3_000 });

    for (let hints = 0; hints < 20; hints += 1) {
      hint();
      await vi.advanceTimersByTimeAsync(500);
    }
    await vi.advanceTimersByTimeAsync(20_000);

    expect(refetchedAt()).toEqual([0, 3_000, 6_000, 9_000, 12_000]);
  });

  /** @scenario "A read that starts during the gap does not answer a hint that lands after it" */
  it("sends one more read after one that started during the gap", async () => {
    const { hint, queryClient, refetchedAt } = await mountHinted({ answerMs: 1_000, gapMs: 3_000 });
    hint();
    await vi.advanceTimersByTimeAsync(1_500);
    hint();
    await vi.advanceTimersByTimeAsync(1_000);
    void queryClient.refetchQueries({ queryKey: graphKey });
    await vi.advanceTimersByTimeAsync(300);
    hint();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(refetchedAt()).toEqual([0, 2_500, 3_500]);
  });

  /** @scenario "A read removed while it is in flight is not read again" */
  it("ends when its read is removed while in flight", async () => {
    const { hint, queryClient, refetchedAt } = await mountHinted({ answerMs: 1_000 });
    hint();
    await vi.advanceTimersByTimeAsync(100);
    hint();

    queryClient.clear();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(refetchedAt()).toEqual([0]);
  });

  /** @scenario "A refetch that is due once its tab is hidden is left for when the tab is shown" */
  it("leaves a due refetch stale in a tab that was hidden", async () => {
    const { hint, queryClient, refetchedAt } = await mountHinted({ answerMs: 100, gapMs: 3_000 });
    hint();
    await vi.advanceTimersByTimeAsync(500);
    hint();

    focusManager.setFocused(false);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(refetchedAt()).toEqual([0]);
    expect(isStale({ queryClient, queryKey: graphKey })).toBe(true);
  });
});

/** Records the one subscription the stream opens; every other dispatch refuses. */
class RecordingRpc extends UiRpc {
  readonly opened: { path: string; input: unknown; handlers: UiRpcSubscriptionHandlers }[] = [];
  closed = 0;

  async query(): Promise<unknown> {
    throw new Error("not a query");
  }

  async mutate(): Promise<unknown> {
    throw new Error("not a mutation");
  }

  subscribe(path: string, input: unknown, handlers: UiRpcSubscriptionHandlers): UiRpcSubscription {
    this.opened.push({ path, input, handlers });
    return { unsubscribe: () => void (this.closed += 1) };
  }
}

describe("readHintStreamOver", () => {
  /** @scenario "A hint refetches the mounted reads of its procedure and no others" */
  it("opens presence.onProjectReadHints for where the tab stands and relays its frames", () => {
    const rpc = new RecordingRpc();
    const hints: unknown[] = [];

    const close = readHintStreamOver({ rpc, organizationId: "acme", projectId: "p1" })({
      onHint: (hint) => void hints.push(hint),
    });
    rpc.opened[0]?.handlers.onData?.({ path: "organization.getScopeGraph" });
    close();

    expect(rpc.opened.map(({ path, input }) => ({ path, input }))).toEqual([
      { path: "presence.onProjectReadHints", input: { organizationId: "acme", projectId: "p1" } },
    ]);
    expect(hints).toEqual([{ path: "organization.getScopeGraph" }]);
    expect(rpc.closed).toBe(1);
  });

  it("opens presence.onOrganizationReadHints, naming no project, on a page outside one", () => {
    const rpc = new RecordingRpc();

    readHintStreamOver({ rpc, organizationId: "acme", projectId: null })({
      onHint: () => undefined,
    });

    expect(rpc.opened[0]?.path).toBe("presence.onOrganizationReadHints");
    expect(rpc.opened[0]?.input).toEqual({ organizationId: "acme" });
  });
});
