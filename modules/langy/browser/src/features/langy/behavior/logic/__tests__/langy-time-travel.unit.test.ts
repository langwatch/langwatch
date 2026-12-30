import { LANGY_CONVERSATION_EVENT_TYPES } from "@langwatch/langy-contract";
import type { LangyMessageDto } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { langyMessageAuthorFace } from "../../../model/logic/langy-message-author.ts";
import type { LangyDevLogRecord } from "../../stores/langy-dev-log.ts";
import { buildTimeTravelView } from "../langy-time-travel.ts";

/**
 * Time travel is a pure view: (tape prefix, durable history) → the conversation as it
 * stood at that moment.
 */

let seq = 0;
const rec = (partial: Omit<LangyDevLogRecord, "seq">): LangyDevLogRecord =>
  ({ ...partial, seq: ++seq }) as LangyDevLogRecord;

const send = (atMs: number, text: string) =>
  rec({
    atMs,
    lane: "outbound",
    kind: "send",
    label: text,
    detail: { text },
  } as never);

const delta = (atMs: number, turnId: string, text: string) =>
  rec({
    atMs,
    lane: "stream",
    turnId,
    entry: { type: "delta", text },
  } as never);

const status = (atMs: number, turnId: string, line: string) =>
  rec({
    atMs,
    lane: "stream",
    turnId,
    entry: { type: "status", status: line },
  } as never);

const accepted = (atMs: number, turnId: string, eventAt: number) =>
  rec({
    atMs,
    lane: "durable",
    source: "tail",
    event: {
      id: `evt-accept-${turnId}`,
      createdAt: eventAt,
      occurredAt: eventAt,
      type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
      data: { conversationId: "c1", turnId },
    },
  } as never);

const responded = (atMs: number, turnId: string, eventAt: number) =>
  rec({
    atMs,
    lane: "durable",
    source: "tail",
    event: {
      id: `evt-done-${turnId}`,
      createdAt: eventAt,
      occurredAt: eventAt,
      type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
      data: {
        conversationId: "c1",
        turnId,
        messageId: `msg-${turnId}`,
        role: "assistant",
        parts: [{ type: "text", text: "the full answer" }],
        outcome: "completed",
      },
    },
  } as never);

const historyRow = (
  id: string,
  role: "user" | "assistant",
  createdAtMs: number,
  text: string,
): LangyMessageDto => ({
  id,
  role,
  parts: [{ type: "text", text }],
  createdAtMs,
  author: null,
});

describe("buildTimeTravelView", () => {
  it("returns null on LIVE — nothing substitutes when the scrubber is home", () => {
    expect(buildTimeTravelView({ records: [], scrubSeq: null, historyMessages: [] })).toBeNull();
  });

  describe("given the timeline is scrubbed to mid-turn", () => {
    /** @scenario Scrubbing to mid-answer shows the prose as far as it had streamed */
    it("shows the sent question and the answer exactly as far as it had streamed", () => {
      seq = 0;
      const records = [
        send(1_000, "why is the sky blue?"),
        accepted(1_100, "t1", 1_100),
        status(1_200, "t1", "Thinking about light…"),
        delta(1_300, "t1", "Rayleigh "),
        delta(1_400, "t1", "scattering"),
        responded(2_000, "t1", 2_000),
      ];
      // Scrub to just after the second delta — before the terminal.
      const view = buildTimeTravelView({
        records,
        scrubSeq: 5,
        historyMessages: [],
      });
      expect(view).not.toBeNull();
      expect(view!.isTurnInFlight).toBe(true);
      expect(view!.signals.status).toBe("Thinking about light…");
      const roles = view!.messages.map((m) => m.role);
      expect(roles).toEqual(["user", "assistant"]);
      expect(view!.messages[1]!.parts).toEqual([{ type: "text", text: "Rayleigh scattering" }]);
    });
  });

  describe("given the timeline is scrubbed past the terminal", () => {
    it("shows the recorded final answer and a settled turn", () => {
      seq = 0;
      const records = [
        send(1_000, "why?"),
        accepted(1_100, "t1", 1_100),
        delta(1_300, "t1", "Rayleigh "),
        responded(2_000, "t1", 2_000),
      ];
      const view = buildTimeTravelView({
        records,
        scrubSeq: 4,
        historyMessages: [],
      });
      expect(view!.isTurnInFlight).toBe(false);
      const assistant = view!.messages.find((m) => m.role === "assistant");
      expect(assistant?.id).toBe("msg-t1");
      expect(assistant?.parts).toEqual([{ type: "text", text: "the full answer" }]);
      // The partial never double-renders alongside the settled answer.
      expect(view!.messages.filter((m) => m.role === "assistant")).toHaveLength(1);
    });

    it("dedupes the recorded answer against a history row with the same id", () => {
      seq = 0;
      const records = [responded(2_000, "t1", 2_000)];
      const view = buildTimeTravelView({
        records,
        scrubSeq: 1,
        historyMessages: [historyRow("msg-t1", "assistant", 1_999, "the full answer")],
      });
      expect(view!.messages.filter((m) => m.id === "msg-t1")).toHaveLength(1);
    });
  });

  describe("when merging tape and history messages", () => {
    it("sorts a tape-only answer between its question and the next one", () => {
      // The regression: an answer recorded on the tape but not yet in the
      // history rows was appended after the WHOLE baseline — below questions
      // asked later. Settled messages merge on the shared server clock
      // (row.createdAtMs ≡ event.occurredAt), so it must sort in place.
      seq = 0;
      const records = [responded(2_500, "t1", 2_000)];
      const view = buildTimeTravelView({
        records,
        scrubSeq: 1,
        historyMessages: [
          historyRow("q1", "user", 1_000, "first question"),
          historyRow("q2", "user", 2_400, "second question"),
        ],
      });
      expect(view!.messages.map((m) => m.id)).toEqual(["q1", "msg-t1", "q2"]);
    });

    it("never duplicates a question the history already settled (clock skew)", () => {
      // The send's client timestamp can be AHEAD of the row's server
      // timestamp; the text guard keeps the settled row as the only copy.
      seq = 0;
      const records = [
        send(2_000, "same question"),
        accepted(2_100, "t1", 2_100),
        delta(2_200, "t1", "answer…"),
      ];
      const view = buildTimeTravelView({
        records,
        scrubSeq: 3,
        historyMessages: [historyRow("q1", "user", 1_500, "same question")],
      });
      expect(view!.messages.filter((m) => m.role === "user")).toHaveLength(1);
      expect(view!.messages[0]!.id).toBe("q1");
    });
  });

  describe("given the timeline is scrubbed into the settle gap", () => {
    // The answer's history row lands on the server clock; the closing event
    // reaches the tape a catch-up round-trip later. Positions inside that gap
    // used to double-render the answer (settled row + its own partial) under
    // a thinking line that never ended.
    /** @scenario A settled answer never shows beside its own partial */
    it("shows the settled answer once, with nothing claiming Langy still works", () => {
      seq = 0;
      const records = [
        send(1_000, "hey"),
        accepted(1_100, "t1", 1_100),
        status(1_150, "t1", "Starting Langy…"),
        delta(1_300, "t1", "How can "),
        delta(1_400, "t1", "I help?"),
        // No terminal on the tape yet — catch-up has not run at this moment.
      ];
      const view = buildTimeTravelView({
        records,
        scrubSeq: 5,
        historyMessages: [
          historyRow("q1", "user", 990, "hey"),
          // Server clock: stamped just BEFORE the client saw the last delta.
          historyRow("a1", "assistant", 1_390, "How can I help?"),
        ],
      });
      expect(view!.messages.filter((m) => m.role === "assistant")).toHaveLength(1);
      expect(view!.messages.find((m) => m.role === "assistant")?.id).toBe("a1");
      expect(view!.isTurnInFlight).toBe(false);
      expect(view!.signals.status).toBeNull();
    });

    it("still shows the partial at a moment before the answer landed", () => {
      seq = 0;
      const records = [
        send(1_000, "hey"),
        accepted(1_100, "t1", 1_100),
        delta(1_300, "t1", "How can "),
        delta(1_400, "t1", "I help?"),
      ];
      const view = buildTimeTravelView({
        records,
        // The FIRST delta: the row (1_390) is later than this moment (1_300).
        scrubSeq: 3,
        historyMessages: [
          historyRow("q1", "user", 990, "hey"),
          historyRow("a1", "assistant", 1_390, "How can I help?"),
        ],
      });
      const assistants = view!.messages.filter((m) => m.role === "assistant");
      expect(assistants).toHaveLength(1);
      expect(assistants[0]!.parts).toEqual([{ type: "text", text: "How can " }]);
      expect(view!.isTurnInFlight).toBe(true);
    });

    it("keeps the NEXT send in flight even though the previous answer landed", () => {
      seq = 0;
      const records = [
        send(1_000, "hey"),
        accepted(1_100, "t1", 1_100),
        delta(1_300, "t1", "How can I help?"),
        send(1_600, "and now?"),
      ];
      const view = buildTimeTravelView({
        records,
        scrubSeq: 4,
        historyMessages: [
          historyRow("q1", "user", 990, "hey"),
          historyRow("a1", "assistant", 1_390, "How can I help?"),
        ],
      });
      // The landed answer suppresses ITS partial, not the follow-up question.
      expect(view!.messages.filter((m) => m.role === "assistant")).toHaveLength(1);
      expect(view!.messages.at(-1)?.role).toBe("user");
      expect(view!.messages.at(-1)?.parts).toEqual([{ type: "text", text: "and now?" }]);
      expect(view!.isTurnInFlight).toBe(true);
    });
  });

  describe("given history beyond the moment", () => {
    it("hides rows created after the scrubbed instant", () => {
      seq = 0;
      const records = [send(1_000, "first")];
      const view = buildTimeTravelView({
        records,
        scrubSeq: 1,
        historyMessages: [
          historyRow("m-old", "assistant", 500, "before the moment"),
          historyRow("m-future", "assistant", 5_000, "after the moment"),
        ],
      });
      expect(view!.messages.map((m) => m.id)).toContain("m-old");
      expect(view!.messages.map((m) => m.id)).not.toContain("m-future");
    });
  });

  describe("given a team conversation's history rows", () => {
    // Without the recorded mark a replayed question reads as the reader's own (a wrong name).
    it("keeps each row's recorded mark and author", () => {
      seq = 0;
      const ana = { userId: "user-1", name: "Ana Lima", image: null };
      const view = buildTimeTravelView({
        records: [responded(2_000, "t1", 2_000)],
        scrubSeq: 1,
        historyMessages: [
          { ...historyRow("q1", "user", 1_000, "why?"), author: ana },
          historyRow("q2", "user", 1_500, "and this?"),
        ],
      });
      expect(view!.messages.slice(0, 2).map(({ id, metadata }) => ({ id, metadata }))).toEqual([
        { id: "q1", metadata: { recorded: true, author: ana } },
        { id: "q2", metadata: { recorded: true } },
      ]);
    });

    it("names the reader on a send still in flight, and each saved row by its stored author", () => {
      seq = 0;
      const ana = { userId: "user-1", name: "Ana Lima", image: null };
      const ben = { userId: "user-2", name: "Ben", image: null };
      const view = buildTimeTravelView({
        records: [send(2_000, "and now?")],
        scrubSeq: 1,
        historyMessages: [{ ...historyRow("q1", "user", 1_000, "why?"), author: ana }],
      });
      expect(
        view!.messages.map(
          (message) => langyMessageAuthorFace({ message, authors: { self: ben } })?.name,
        ),
      ).toEqual(["Ana Lima", "Ben"]);
    });
  });
});
