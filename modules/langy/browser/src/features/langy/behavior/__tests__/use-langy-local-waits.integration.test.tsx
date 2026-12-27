/**
 * Whether the panel says Langy waits for an answer, over the record's cards and this tab's clicks.
 * @vitest-environment jsdom
 * @see specs/langy/langy-composer-feedback-and-cards.feature
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useLangyLocalControlStore } from "../../../../behavior/langy-local-control.store.ts";
import type { LangyRecordWait } from "../../../../model/langy-local-waits.ts";
import { useLangyLocalWaits } from "../panel/use-langy-local-waits.ts";

const { record } = vi.hoisted(() => ({
  record: {
    waits: [] as unknown[],
    isError: false,
    error: null,
    isFetched: true,
    refetch: vi.fn(),
  },
}));

vi.mock("../data/use-langy-local-record.ts", () => ({ useLangyLocalRecord: () => record }));
vi.mock("../../../../behavior/langy-api.ts", () => ({
  api: { langy: { getLocalWorkspace: { useQuery: () => ({ data: undefined, isFetched: true }) } } },
}));

/** A confirmation the platform raised: the record names the wait itself as its tool call. */
const confirmation = (waitId: string) =>
  ({ kind: "question", waitId, toolCallId: waitId, status: "pending" }) as LangyRecordWait;

function renderWaits(waits: LangyRecordWait[]) {
  record.waits = waits;
  return renderHook(() =>
    useLangyLocalWaits({
      projectId: "proj_1",
      activeConversationId: "conv-1",
      eventCursor: null,
    }),
  );
}

const answer = (waitId: string) =>
  act(() =>
    useLangyLocalControlStore
      .getState()
      .settleWait({ waitId, kind: "question", status: "answered" }),
  );

describe("given confirmation cards the record still reads as waiting", () => {
  beforeEach(() => useLangyLocalControlStore.getState().reset(null));

  describe("when I answer the only card", () => {
    /** @scenario "An answered card is not asked for again while the turn runs on" */
    it("stops waiting before the record catches up", () => {
      const { result } = renderWaits([confirmation("wait_1")]);
      expect(result.current.awaitingAnswer).toBe(true);

      answer("wait_1");

      expect(result.current.awaitingAnswer).toBe(false);
    });
  });

  describe("when another card is still unanswered", () => {
    /** @scenario "The message field points at the card that is still unanswered" */
    it("keeps waiting until that one is answered too", () => {
      const { result } = renderWaits([confirmation("wait_1"), confirmation("wait_2")]);

      answer("wait_1");
      expect(result.current.awaitingAnswer).toBe(true);

      answer("wait_2");
      expect(result.current.awaitingAnswer).toBe(false);
    });
  });
});
