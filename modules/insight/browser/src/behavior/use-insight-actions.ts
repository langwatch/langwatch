/**
 * A reader's acts on an insight, their own or the team's. Each write lands optimistically in the
 * cached feed that holds it, since the worker folds the event a moment later; the read hint then
 * brings the folded row back.
 */

import {
  type InsightEntry,
  MARK_INSIGHTS_SEEN_MAX,
  type PostponeInsightInput,
} from "@langwatch/insight-contract";
import { format, nowInstant } from "@langwatch/time";
import { useEffect, useRef } from "react";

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

  const patch = ({ insightIds, apply }: { insightIds: readonly string[]; apply: Patch }) =>
    patchFeeds({ utils, projectId, insightIds, apply });
  const reload = () => reloadFeeds({ utils, projectId });

  const archive = insightApi.insights.archive.useMutation();
  const keep = insightApi.insights.keep.useMutation();
  const runAction = insightApi.insights.runAction.useMutation();
  const postpone = insightApi.insights.postpone.useMutation();

  /** Each write settles on its own promise, so a second click never drops the first's outcome. */
  const settle = ({
    request,
    done,
    fallbackTitle,
  }: {
    request: Promise<unknown>;
    done: string;
    fallbackTitle: string;
  }) => {
    void request.then(
      () => host.succeeded({ title: done }),
      (error: unknown) => {
        reload();
        host.failed({ error, fallbackTitle });
      },
    );
  };

  /** A done that lands optimistically: the card leaves the folder before the server answers. */
  const doneOptimistically = ({
    insightId,
    send,
  }: {
    insightId: string;
    send: () => Promise<unknown>;
  }) => {
    patch({ insightIds: [insightId], apply: (entry, now) => ({ ...entry, archivedAt: now }) });
    settle({
      request: send(),
      done: "Done. Moved to Archived.",
      fallbackTitle: "Couldn't mark this insight done",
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
    settle({ request: keep.mutateAsync({ projectId, insightId }), done, fallbackTitle });
  };

  return {
    markDone(insightId: string) {
      doneOptimistically({
        insightId,
        send: () => archive.mutateAsync({ projectId, insightId }),
      });
    },
    /** An agent action with an empty prompt: the server marks it done and sends Langy nothing. */
    dismiss({ insightId, actionId }: { insightId: string; actionId: string }) {
      doneOptimistically({
        insightId,
        send: () =>
          runAction.mutateAsync({ projectId, insightId, actionId, clickId: mintInsightClickId() }),
      });
    },
    postpone({ insightId, days }: { insightId: string; days: PostponeInsightInput["days"] }) {
      const until = nowInstant().epochMilliseconds + days * DAY_MS;
      patch({ insightIds: [insightId], apply: (entry) => ({ ...entry, postponedUntil: until }) });
      settle({
        request: postpone.mutateAsync({ projectId, insightId, days }),
        done: `Postponed. Back in your Inbox ${format(until, "MMM d")}.`,
        fallbackTitle: "Couldn't postpone this insight",
      });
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
 * A folder visit marks what it shows as seen, each id once while the page is open. A refused
 * write reloads the feeds, so its cards read unseen again and wait for the next opening.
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
    onError: () => reloadFeeds({ utils, projectId }),
  });
  const sent = useRef(new Set<string>());
  const key = insightIds.join(",");

  useEffect(() => {
    const ids = key.split(",").filter((id) => id !== "" && !sent.current.has(id));
    if (ids.length === 0) return;
    for (const id of ids) sent.current.add(id);
    patchFeeds({
      utils,
      projectId,
      insightIds: ids,
      apply: (entry, now) => ({ ...entry, seenAt: entry.seenAt ?? now }),
    });
    for (let start = 0; start < ids.length; start += MARK_INSIGHTS_SEEN_MAX) {
      mutate({ projectId, insightIds: ids.slice(start, start + MARK_INSIGHTS_SEEN_MAX) });
    }
  }, [key, projectId, mutate, utils]);
}

type InsightUtils = ReturnType<typeof insightApi.useUtils>;

/** An id is in one feed only, so patching both lands it wherever the page shows it. */
function patchFeeds({
  utils,
  projectId,
  insightIds,
  apply,
}: {
  utils: InsightUtils;
  projectId: string;
  insightIds: readonly string[];
  apply: Patch;
}) {
  const ids = new Set(insightIds);
  const now = nowInstant().epochMilliseconds;
  const update = (entries: InsightEntry[] | undefined) =>
    entries?.map((entry) => (ids.has(entry.id) ? apply(entry, now) : entry));
  utils.insights.getAll.setData({ projectId }, update);
  utils.insights.getTeam.setData({ projectId }, update);
}

function reloadFeeds({ utils, projectId }: { utils: InsightUtils; projectId: string }) {
  void utils.insights.getAll.invalidate({ projectId });
  void utils.insights.getTeam.invalidate({ projectId });
}
