/**
 * A visible tab's one hint stream (record §10, "Server events say when a read is stale"): a hint
 * names a procedure path, whose mounted reads refetch here and go stale in the other tabs.
 * packages/api/specs/read-hints.feature.
 */

import { procedurePathOf, readHintGapOf } from "@langwatch/browser-host/cache-tiers";
import type { UiRpc } from "@langwatch/browser-host/capabilities";
import { UI_QUERY_SYNC_CHANNEL } from "@langwatch/browser-host/query-sync";
import { focusManager, type Query, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";

/** What the tab reads off a hint; the server's tenant has already been checked. */
const uiQueryHintSchema = z.object({ path: z.string().min(1) });
export type UiQueryHint = z.infer<typeof uiQueryHintSchema>;

/** Opens the stream and delivers each hint. Answers the close. */
export type UiQueryHintStream = (handlers: { onHint: (hint: unknown) => void }) => () => void;

/** `presence.onProjectReadHints`, or `presence.onOrganizationReadHints` with no project. */
export function readHintStreamOver({
  rpc,
  organizationId,
  projectId,
}: {
  rpc: UiRpc;
  organizationId: string;
  projectId: string | null;
}): UiQueryHintStream {
  return ({ onHint }) => {
    const handlers = { onData: onHint };
    // Hints are optional (the safety refetch covers staleness), so a runtime
    // with no stream stays quiet.
    try {
      const subscription =
        projectId === null
          ? rpc.subscribe("presence.onOrganizationReadHints", { organizationId }, handlers)
          : rpc.subscribe("presence.onProjectReadHints", { organizationId, projectId }, handlers);
      return () => subscription.unsubscribe();
    } catch {
      return () => {};
    }
  };
}

type HintChannel = Pick<BroadcastChannel, "postMessage" | "close" | "onmessage">;

/** Some browsers refuse a channel (opaque origins, privacy modes); hints then stay in this tab. */
function openChannel(): HintChannel | undefined {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    return new BroadcastChannel(UI_QUERY_SYNC_CHANNEL);
  } catch {
    return;
  }
}

const underPath = (path: string) => (query: Query) => procedurePathOf(query.queryKey) === path;

/** Waits out the read in flight and any that follows it. A removed read settles and stays busy. */
async function untilIdle(query: Query): Promise<void> {
  let settled: Promise<unknown> | undefined;
  while (query.state.fetchStatus !== "idle" && query.promise !== settled) {
    settled = query.promise;
    await settled?.catch(() => void 0);
  }
}

const untilElapsed = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => void setTimeout(resolve, ms)) : Promise.resolve();

/**
 * Refetches a hinted read once at a time: a hint that lands while the read is in flight, or inside
 * the read's own gap, is answered by one refetch after it. Cancelling the one in flight instead
 * would leave a read slower than its hints without an answer for as long as they come.
 */
function hintedRefetch({
  queryClient,
  stopped,
}: {
  queryClient: QueryClient;
  stopped: () => boolean;
}) {
  const due = new Set<Query>();
  const startedAt = new WeakMap<Query, number>();

  return async (query: Query): Promise<void> => {
    if (due.has(query)) return;
    due.add(query);
    const sinceStart = performance.now() - (startedAt.get(query) ?? -Infinity);
    await untilElapsed(readHintGapOf(query.meta) - sinceStart);
    await untilIdle(query);
    due.delete(query);
    if (stopped()) return;
    // The answer that was in flight cleared the mark this hint left on the read.
    query.invalidate();
    if (!focusManager.isFocused() || !query.isActive()) return;
    startedAt.set(query, performance.now());
    void queryClient.refetchQueries(
      { queryKey: query.queryKey, exact: true, type: "active" },
      { cancelRefetch: false },
    );
  };
}

/**
 * Starts this tab's half; returns the stop. Every tab listens on the channel, only a visible
 * one holds the stream.
 */
export function startUiQueryHints({
  queryClient,
  stream,
  channel = openChannel(),
}: {
  queryClient: QueryClient;
  stream: UiQueryHintStream;
  channel?: HintChannel | undefined;
}): () => void {
  let closeStream: (() => void) | undefined;
  let isStopped = false;
  const refetch = hintedRefetch({ queryClient, stopped: () => isStopped });

  const onHint = (value: unknown) => {
    const hint = uiQueryHintSchema.safeParse(value);
    if (!hint.success) return;
    const filters = { predicate: underPath(hint.data.path) };
    void queryClient.invalidateQueries({ ...filters, refetchType: "none" });
    for (const query of queryClient.getQueryCache().findAll({ ...filters, type: "active" })) {
      void refetch(query);
    }
    channel?.postMessage({ path: hint.data.path });
  };
  // A reopened stream revalidates nothing: the one focus pass (query-sync) refetches stale reads.
  // ARCHITECTURE.md §10.2.
  const follow = (focused: boolean) => {
    if (focused && !closeStream) closeStream = stream({ onHint });
    if (focused || !closeStream) return;
    closeStream();
    closeStream = undefined;
  };

  if (channel) {
    channel.onmessage = ({ data }: MessageEvent) => {
      const hint = uiQueryHintSchema.safeParse(data);
      if (!hint.success) return;
      void queryClient.invalidateQueries({
        predicate: underPath(hint.data.path),
        refetchType: "none",
      });
    };
  }
  follow(focusManager.isFocused());
  const stopFocus = focusManager.subscribe(follow);

  return () => {
    isStopped = true;
    stopFocus();
    closeStream?.();
    channel?.close();
  };
}
