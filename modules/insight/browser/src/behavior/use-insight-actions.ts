/**
 * The owner's acts on their insight. Each write lands optimistically in the cached inbox, since
 * the worker folds the event a moment later; the read hint then brings the folded row back.
 */

import type { InsightEntry, PostponeInsightInput } from "@langwatch/insight-contract";
import { format, nowInstant } from "@langwatch/time";
import { useEffect } from "react";

import { useInsightHost } from "../model/insight-host.ts";
import { insightPlainText } from "../model/insight-presentation.ts";
import { insightApi } from "./insight-api.ts";
import { mintInsightClickId } from "./use-insight-card-actions.ts";

const DAY_MS = 86_400_000;

const COPY_FOR_AGENT_WORDS = {
  directions: {
    done: "Directions copied. Paste them to your agent.",
    fallbackTitle: "Couldn't copy the directions",
  },
  id: { done: "Insight ID copied.", fallbackTitle: "Couldn't copy the insight ID" },
} as const;

type Patch = (entry: InsightEntry, now: number) => InsightEntry;

export function useInsightActions({ projectId }: { projectId: string }) {
  const host = useInsightHost();
  const utils = insightApi.useUtils();

  const patch = ({ insightIds, apply }: { insightIds: readonly string[]; apply: Patch }) => {
    const ids = new Set(insightIds);
    const now = nowInstant().epochMilliseconds;
    utils.insights.getAll.setData({ projectId }, (entries: InsightEntry[] | undefined) =>
      entries?.map((entry) => (ids.has(entry.id) ? apply(entry, now) : entry)),
    );
  };
  const reload = () => void utils.insights.getAll.invalidate({ projectId });

  const archive = insightApi.insights.archive.useMutation();
  const keep = insightApi.insights.keep.useMutation();
  const runAction = insightApi.insights.runAction.useMutation();
  const postpone = insightApi.insights.postpone.useMutation();

  /** A done that lands optimistically: the card leaves the folder before the server answers. */
  const doneOptimistically = ({
    insightId,
    send,
  }: {
    insightId: string;
    send: (callbacks: { onSuccess: () => void; onError: (error: unknown) => void }) => void;
  }) => {
    patch({ insightIds: [insightId], apply: (entry, now) => ({ ...entry, archivedAt: now }) });
    send({
      onSuccess: () => host.succeeded({ title: "Done. Moved to Archived." }),
      onError: (error) => {
        reload();
        host.failed({ error, fallbackTitle: "Couldn't mark this insight done" });
      },
    });
  };

  const copyText = async ({
    text,
    done,
    fallbackTitle,
  }: {
    text: string;
    done: string;
    fallbackTitle: string;
  }) => {
    if (await host.copyToClipboard(text)) {
      host.succeeded({ title: done });
      return;
    }
    host.failed({ error: new Error("Clipboard unavailable"), fallbackTitle });
  };

  /** Keeping is what brings an insight back, from Stale and from Archived alike. */
  const backToInbox = ({
    insightId,
    done,
    fallbackTitle,
  }: {
    insightId: string;
    done: string;
    fallbackTitle: string;
  }) => {
    patch({
      insightIds: [insightId],
      apply: (entry, now) => ({ ...entry, keptAt: now, archivedAt: null, postponedUntil: null }),
    });
    keep.mutate(
      { projectId, insightId },
      {
        onSuccess: () => host.succeeded({ title: done }),
        onError: (error) => {
          reload();
          host.failed({ error, fallbackTitle });
        },
      },
    );
  };

  return {
    markDone(insightId: string) {
      doneOptimistically({
        insightId,
        send: (callbacks) => archive.mutate({ projectId, insightId }, callbacks),
      });
    },
    /** An agent action with an empty prompt: the server marks it done and sends Langy nothing. */
    dismiss({ insightId, actionId }: { insightId: string; actionId: string }) {
      doneOptimistically({
        insightId,
        send: (callbacks) =>
          runAction.mutate(
            { projectId, insightId, actionId, clickId: mintInsightClickId() },
            callbacks,
          ),
      });
    },
    postpone({ insightId, days }: { insightId: string; days: PostponeInsightInput["days"] }) {
      const until = nowInstant().epochMilliseconds + days * DAY_MS;
      patch({ insightIds: [insightId], apply: (entry) => ({ ...entry, postponedUntil: until }) });
      postpone.mutate(
        { projectId, insightId, days },
        {
          onSuccess: () =>
            host.succeeded({ title: `Postponed. Back in your Inbox ${format(until, "MMM d")}.` }),
          onError: (error) => {
            reload();
            host.failed({ error, fallbackTitle: "Couldn't postpone this insight" });
          },
        },
      );
    },
    keep(insightId: string) {
      backToInbox({
        insightId,
        done: "Kept. Back in the inbox.",
        fallbackTitle: "Couldn't keep this insight",
      });
    },
    restore(insightId: string) {
      backToInbox({
        insightId,
        done: "Restored. Back in the inbox.",
        fallbackTitle: "Couldn't restore this insight",
      });
    },
    /** The one way an insight leaves its owner: its plain text, pasted where they choose. */
    copy(entry: InsightEntry) {
      return copyText({
        text: insightPlainText(entry),
        done: "Copied. Paste it anywhere.",
        fallbackTitle: "Couldn't copy this insight",
      });
    },
    /** What the owner's own agent reads it with: directions, or its bare id. */
    copyForAgent({ text, what }: { text: string; what: "directions" | "id" }) {
      return copyText({ text, ...COPY_FOR_AGENT_WORDS[what] });
    },
  };
}

/**
 * A folder visit marks what it shows as seen, once per set of unseen ids. The cache is patched
 * first, so the next render finds nothing unseen and the effect settles.
 */
export function useMarkShownSeen({
  projectId,
  insightIds,
}: {
  projectId: string;
  insightIds: readonly string[];
}) {
  const utils = insightApi.useUtils();
  const { mutate } = insightApi.insights.markSeen.useMutation({
    onError: () => void utils.insights.getAll.invalidate({ projectId }),
  });
  const key = insightIds.join(",");

  useEffect(() => {
    if (!key) return;
    const ids = new Set(key.split(","));
    const now = nowInstant().epochMilliseconds;
    utils.insights.getAll.setData({ projectId }, (entries: InsightEntry[] | undefined) =>
      entries?.map((entry) =>
        ids.has(entry.id) ? { ...entry, seenAt: entry.seenAt ?? now } : entry,
      ),
    );
    mutate({ projectId, insightIds: [...ids] });
  }, [key, projectId, mutate, utils]);
}
