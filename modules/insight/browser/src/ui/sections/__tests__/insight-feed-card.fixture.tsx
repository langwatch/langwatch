/**
 * What the feed-card suites share: one card with Langy's two actions and a draft, a project that
 * answers the inbox read and every card write, and the readers each suite queries the card with.
 */

import type { UiLend } from "@langwatch/browser-host/declarations";
import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { InsightEntry, InsightReactions } from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { type AgentActionsMenuProps, AgentActionsMenuToken } from "@langwatch/trace-client";
import { screen, within } from "@testing-library/react";

import { insightEntry, StubInsightHost } from "../../../testing.tsx";

export const NOW = nowInstant().epochMilliseconds;
export const FIX_IT = {
  id: "a_0123456789",
  label: "Fix it",
  prompt: "Roll back the gateway change.",
};
export const NOT_NEEDED = { id: "a_abcdef0123", label: "Not needed", prompt: "" };
export const DRAFT = {
  body: "Hi team, refunds now link to the 2026 policy page.",
  header: "To: the support team / Re: refund policy",
};

/** A card with both of Langy's actions, a draft and a board, two days from Stale. */
export const CARD = insightEntry({
  id: "insight-1",
  title: "Checkout errors doubled",
  body: "Checkout errors doubled overnight.",
  board: { id: "board-1", name: "Checkout health", widget: null },
  validDays: 2,
  seenAt: NOW,
  actions: [FIX_IT, NOT_NEEDED],
  draft: DRAFT,
});

/** One answer to one write, handed out in the order the writes arrive. */
export type Answer = () => Promise<unknown>;

export const SENT: Answer = () =>
  Promise.resolve({ outcome: "sent", status: "started", turnId: "turn-1", conversationId: "c-1" });

const SETTLED: Answer = () => Promise.resolve(null);

/** What each write answers once the test's own answers for its path run out. */
const DEFAULT_ANSWERS: Readonly<Record<string, Answer>> = {
  "insights.runAction": () => Promise.resolve({ outcome: "dismissed" }),
  "insights.comment": () =>
    Promise.resolve({ status: "started", turnId: "turn-2", conversationId: "c-1" }),
  "insights.markSeen": SETTLED,
  "insights.archive": SETTLED,
  "insights.keep": SETTLED,
  "insights.postpone": SETTLED,
  "insights.getDailyRuns": () => Promise.resolve([]),
};

/**
 * Answers the inbox and Team reads and every card write, keeping each call for the test. `answers`
 * queues a path's own answers; `renew` changes what the next inbox read returns, as a run would.
 */
export function project({
  entries,
  team = [],
  reactions = [],
  answers = {},
}: {
  entries: InsightEntry[];
  team?: InsightEntry[];
  reactions?: InsightReactions[];
  answers?: Readonly<Record<string, readonly Answer[]>>;
}) {
  const calls: UiProcedureCall[] = [];
  let current = entries;
  const queues = new Map(Object.entries(answers).map(([path, queued]) => [path, [...queued]]));
  const answer = (call: UiProcedureCall) => {
    calls.push(call);
    if (call.path === "insights.getAll") return Promise.resolve(current);
    if (call.path === "insights.getTeam") return Promise.resolve(team);
    if (call.path === "insights.getReactions") {
      const asked = (call.input as { insightIds?: string[] }).insightIds;
      return Promise.resolve(
        reactions.filter(({ insightId }) => asked === undefined || asked.includes(insightId)),
      );
    }
    const next = queues.get(call.path)?.shift() ?? DEFAULT_ANSWERS[call.path];
    return next ? next() : Promise.reject(new Error(`No test answer for ${call.path}`));
  };
  return {
    answer,
    callsTo: (path: string) => calls.filter((call) => call.path === path),
    renew: (next: InsightEntry[]) => {
      current = next;
    },
  };
}

/** An answer the test settles by hand, so a later write can overtake it. */
export function held() {
  let settle: { resolve: (value: unknown) => void; reject: (error: unknown) => void } | undefined;
  const promise = new Promise<unknown>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return {
    answer: (): Promise<unknown> => promise,
    resolve: (value: unknown) => settle?.resolve(value),
    reject: (error: unknown) => settle?.reject(error),
  };
}

/** Prints what the page hands trace's agent menu, so a test reads the directions it copies. */
export const TRACE_LENDS: readonly UiLend[] = [
  {
    token: AgentActionsMenuToken,
    load: async () => ({
      default: (props: AgentActionsMenuProps) => (
        <span data-testid="agent-menu">{JSON.stringify(props)}</span>
      ),
    }),
  },
];

export function actionsOn(permissions: readonly string[] = ["analytics:view", "langy:create"]) {
  return new StubInsightHost({ actionsEnabled: true, permissions });
}

export async function card(title = CARD.title) {
  return within(await screen.findByRole("article", { name: title }));
}

export function folderRail() {
  return within(screen.getByRole("navigation", { name: "Insight folders" }));
}

/** A button's name as a reader hears it: an icon button's label, else its words. */
export function nameOf(button: HTMLElement) {
  return button.getAttribute("aria-label") ?? button.textContent?.trim();
}

/** The runAction inputs sent so far, as the test transport received them. */
export function runInputs(calls: UiProcedureCall[]) {
  return calls.map((call) => call.input as Record<string, unknown>);
}
