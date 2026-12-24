/**
 * @vitest-environment jsdom
 * What a folder visit sends as seen, over the real tRPC hooks and the real inbox read: batches the
 * contract accepts, and no loop when the server refuses them.
 * @see modules/insight/specs/insight-inbox.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { type InsightEntry, markInsightsSeenInputSchema } from "@langwatch/insight-contract";
import { screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it } from "vitest";

import { flushReads, insightEntry, renderWithInsightHost } from "../../testing.tsx";
import { useMarkShownSeen } from "../use-insight-actions.ts";
import { useInsightInbox } from "../use-insight-inbox.ts";

function InboxVisit() {
  const { inbox } = useInsightInbox();
  useMarkShownSeen({
    projectId: "project-1",
    insightIds: (inbox?.unseen ?? []).map((entry) => entry.id),
  });
  return <span data-testid="unseen">{inbox ? inbox.count : "loading"}</span>;
}

const unseenEntries = (count: number): InsightEntry[] =>
  Array.from({ length: count }, (_, index) => insightEntry({ id: `insight-${index}` }));

/** Opens the inbox in StrictMode; the server keeps every insight unseen, as after a refusal. */
function openInbox({ entries, refuses }: { entries: InsightEntry[]; refuses: boolean }) {
  const calls: UiProcedureCall[] = [];
  let current = entries;
  const { readHint } = renderWithInsightHost({
    element: (
      <StrictMode>
        <InboxVisit />
      </StrictMode>
    ),
    answer: (call) => {
      calls.push(call);
      if (call.path === "insights.getAll") return Promise.resolve(current);
      if (call.path !== "insights.markSeen") {
        return Promise.reject(new Error(`No test answer for ${call.path}`));
      }
      return refuses
        ? Promise.reject(new UiProcedureRefusal("BAD_REQUEST", 400))
        : Promise.resolve(null);
    },
  });
  return {
    readHint,
    reads: () => calls.filter((call) => call.path === "insights.getAll").length,
    /** The ids of each seen write, in order; the contract's own schema refuses one too large. */
    batches: () =>
      calls
        .filter((call) => call.path === "insights.markSeen")
        .map((call) => markInsightsSeenInputSchema.parse(call.input).insightIds),
    file: (entry: InsightEntry) => {
      current = [entry, ...current];
    },
  };
}

const unseenShown = () => screen.getByTestId("unseen").textContent;

describe("given 401 unseen insights in the inbox", () => {
  describe("when the reader opens the Inbox folder", () => {
    /** @scenario "More unseen insights than one call takes are marked in batches" */
    it("sends every id exactly once, at most 200 in a call", async () => {
      const entries = unseenEntries(401);
      const { batches } = openInbox({ entries, refuses: false });

      await waitFor(() => expect(batches()).toHaveLength(3));
      await flushReads();

      expect(batches().map((ids) => ids.length)).toEqual([200, 200, 1]);
      expect(batches().flat().toSorted()).toEqual(entries.map(({ id }) => id).toSorted());
      expect(unseenShown()).toBe("0");
    });
  });
});

describe("given a server that refuses every seen write", () => {
  describe("when the reader opens the Inbox folder and the page reads again", () => {
    /** @scenario "A refused seen write is not sent again by itself" */
    it("sends each batch once and shows the insights unseen", async () => {
      const { batches, reads, readHint } = openInbox({
        entries: unseenEntries(201),
        refuses: true,
      });
      // A second read is the refusal's own reload.
      await waitFor(() => expect(reads()).toBeGreaterThan(1));
      await waitFor(() => expect(unseenShown()).toBe("201"));

      await readHint();
      await flushReads();

      expect(batches().map((ids) => ids.length)).toEqual([200, 1]);
      expect(unseenShown()).toBe("201");
    });
  });

  describe("when a new unseen insight arrives afterwards", () => {
    /** @scenario "A new unseen insight is marked seen after a refused write" */
    it("sends the new insight alone", async () => {
      const { batches, file, reads, readHint } = openInbox({
        entries: unseenEntries(1),
        refuses: true,
      });
      await waitFor(() => expect(reads()).toBeGreaterThan(1));

      file(insightEntry({ id: "insight-new" }));
      await readHint();
      await waitFor(() => expect(batches()).toHaveLength(2));
      await flushReads();

      expect(batches()).toEqual([["insight-0"], ["insight-new"]]);
    });
  });
});
