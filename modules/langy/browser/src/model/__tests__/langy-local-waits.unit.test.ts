import { describe, expect, it } from "vitest";

import {
  type LangyLiveWait,
  langyAnswerStartsNextTurn,
  langyPermissionCards,
  langyQuestionWaitsByToolCall,
  langyToolCallsAwaitingApproval,
  mergeLangyWaitStatus,
  routeLangyChoiceAnswer,
  routeLangyQuestionRefusal,
  toolCallIdOfQuestionBlock,
} from "../langy-local-waits.ts";

const permissionWait = (over: Record<string, unknown> = {}) => ({
  waitId: "wait-1",
  kind: "permission" as const,
  status: "pending" as const,
  expiresAt: 0,
  callId: "call-1",
  summary: "pnpm typecheck",
  pattern: "pnpm *",
  reason: "Runs the project's own type check",
  skipOffered: true,
  workspaceName: "acme-app",
  hostname: "rogerio-mbp",
  questions: null,
  decision: null,
  source: null,
  answers: null,
  answeredBy: null,
  answeredAt: null,
  ...over,
});

const toolCall = (over: Record<string, unknown> = {}) => ({
  toolCallId: "call-local-1",
  toolName: "local_bash",
  status: "initiated" as const,
  wait: permissionWait(),
  ...over,
});

describe("langyToolCallsAwaitingApproval", () => {
  /** @scenario "The command card says it waits for approval while its permission card is open" */
  it("names the tool call a pending permission card holds", () => {
    const held = langyToolCallsAwaitingApproval({ toolCalls: [toolCall()] as never });

    expect([...held]).toEqual(["call-local-1"]);
  });

  /** @scenario "The command card says it waits for approval while its permission card is open" */
  it("lets the call go once the card is answered on either side", () => {
    const live: Record<string, LangyLiveWait> = {
      "wait-1": { waitId: "wait-1", kind: "permission", status: "answered" },
    };

    expect(langyToolCallsAwaitingApproval({ toolCalls: [toolCall()] as never, live }).size).toBe(0);
    expect(
      langyToolCallsAwaitingApproval({
        toolCalls: [toolCall({ wait: permissionWait({ status: "answered" }) })] as never,
      }).size,
    ).toBe(0);
  });

  /** @scenario "The command card says it waits for approval while its permission card is open" */
  it("reads the held call off a live entry before the turn document has it", () => {
    const live: Record<string, LangyLiveWait> = {
      "wait-2": {
        waitId: "wait-2",
        kind: "permission",
        status: "pending",
        toolCallId: "call-live",
        summary: "rm -rf build",
      },
    };

    expect([...langyToolCallsAwaitingApproval({ live })]).toEqual(["call-live"]);
  });
});

describe("langyPermissionCards", () => {
  describe("given the folded turn document alone", () => {
    /** @scenario "A command outside the read-only set renders a permission card" */
    it("reads the machine, the folder and the exact command", () => {
      const [card] = langyPermissionCards({
        toolCalls: [toolCall()] as never,
      });

      expect(card).toMatchObject({
        waitId: "wait-1",
        status: "pending",
        command: "pnpm typecheck",
        pattern: "pnpm *",
        hostname: "rogerio-mbp",
        workspaceName: "acme-app",
        skipOffered: true,
      });
    });

    /** @scenario "The answered card is recorded, so a reload shows the same outcome" */
    it("keeps the answer that was recorded, so a reload marks it", () => {
      const [card] = langyPermissionCards({
        toolCalls: [
          toolCall({
            wait: permissionWait({
              status: "answered",
              decision: "allow_once",
            }),
          }),
        ] as never,
      });

      expect(card?.status).toBe("answered");
      expect(card?.decision).toBe("allow_once");
    });

    /** @scenario "The answer place travels with the card to every tab" */
    it("reads the place the answer came from off the record", () => {
      const [terminal] = langyPermissionCards({
        record: [
          {
            ...permissionWait({
              waitId: "wait-terminal",
              status: "answered",
              decision: "allow_pattern",
              source: "terminal",
            }),
            toolCallId: "call-terminal",
          },
        ] as never,
      });
      expect(terminal).toMatchObject({
        status: "answered",
        source: "terminal",
      });

      const [panel] = langyPermissionCards({
        record: [
          {
            ...permissionWait({
              waitId: "wait-panel",
              status: "answered",
              decision: "allow_once",
              source: "panel",
            }),
            toolCallId: "call-panel",
          },
        ] as never,
      });
      expect(panel?.source).toBe("panel");

      const [live] = langyPermissionCards({
        live: {
          "wait-live": {
            waitId: "wait-live",
            kind: "permission",
            status: "answered",
            summary: "uv run pytest",
            decision: "allow_pattern",
            source: "terminal",
          } satisfies LangyLiveWait,
        },
      });
      expect(live?.source).toBe("terminal");
    });
  });

  describe("given the conversation's durable record alone", () => {
    const record = [
      {
        ...permissionWait({
          waitId: "wait-a",
          status: "answered",
          decision: "allow_pattern",
        }),
        toolCallId: "call-a",
      },
      {
        ...permissionWait({
          waitId: "wait-b",
          status: "expired",
          summary: "rm -rf build",
          pattern: null,
        }),
        toolCallId: "call-b",
      },
    ];

    /** @scenario "Every card of the conversation is on screen again after a reload" */
    it("renders every card of the conversation with the answer it ended on", () => {
      const cards = langyPermissionCards({ record: record as never });

      expect(cards).toHaveLength(2);
      expect(cards[0]).toMatchObject({
        waitId: "wait-a",
        status: "answered",
        decision: "allow_pattern",
        pattern: "pnpm *",
      });
      expect(cards[1]).toMatchObject({ waitId: "wait-b", status: "expired" });
    });

    /** @scenario "A card raised before this tab was watching still appears" */
    it("renders a card still waiting on a turn this browser never watched", () => {
      const cards = langyPermissionCards({
        record: [
          {
            ...permissionWait({ waitId: "wait-c" }),
            toolCallId: "call-c",
          },
        ] as never,
        toolCalls: null,
      });

      expect(cards[0]).toMatchObject({
        waitId: "wait-c",
        status: "pending",
        command: "pnpm typecheck",
      });
    });

    describe("when the turn document has moved on", () => {
      it("keeps the settled state, whichever of the two holds it", () => {
        const cards = langyPermissionCards({
          record: [{ ...permissionWait({ waitId: "wait-1" }), toolCallId: "call-1" }] as never,
          toolCalls: [
            toolCall({
              wait: permissionWait({
                status: "answered",
                decision: "deny",
              }),
            }),
          ] as never,
        });

        expect(cards).toHaveLength(1);
        expect(cards[0]).toMatchObject({
          status: "answered",
          decision: "deny",
        });
      });

      it("never lets a stale read put an answered card back to waiting", () => {
        const cards = langyPermissionCards({
          record: [
            {
              ...permissionWait({
                waitId: "wait-1",
                status: "answered",
                decision: "deny",
              }),
              toolCallId: "call-1",
            },
          ] as never,
          toolCalls: [toolCall()] as never,
        });

        expect(cards[0]).toMatchObject({
          status: "answered",
          decision: "deny",
        });
      });
    });
  });

  describe("given only the live stream", () => {
    it("renders the card before the durable tail lands", () => {
      const live: Record<string, LangyLiveWait> = {
        "wait-9": {
          waitId: "wait-9",
          kind: "permission",
          status: "pending",
          summary: "pnpm build",
          hostname: "rogerio-mbp",
          workspaceName: "acme-app",
          skipOffered: false,
        },
      };

      const [card] = langyPermissionCards({ toolCalls: null, live });
      expect(card?.command).toBe("pnpm build");
      expect(card?.skipOffered).toBe(false);
    });

    it("drops an ask that names no command, because there is nothing to rule on", () => {
      const live: Record<string, LangyLiveWait> = {
        "wait-9": { waitId: "wait-9", kind: "permission", status: "pending" },
      };
      expect(langyPermissionCards({ live })).toEqual([]);
    });
  });

  describe("given both sources", () => {
    it("settles the card as soon as either side says it settled", () => {
      const cards = langyPermissionCards({
        toolCalls: [toolCall()] as never,
        live: {
          "wait-1": {
            waitId: "wait-1",
            kind: "permission",
            status: "answered",
            summary: "pnpm typecheck",
            decision: "deny",
          },
        },
      });

      expect(cards).toHaveLength(1);
      expect(cards[0]?.status).toBe("answered");
      expect(cards[0]?.decision).toBe("deny");
    });
  });
});

describe("mergeLangyWaitStatus", () => {
  describe("given one side still pending", () => {
    it("takes the terminal state, whichever side reported it", () => {
      expect(mergeLangyWaitStatus({ durable: "pending", live: "expired" })).toBe("expired");
      expect(mergeLangyWaitStatus({ durable: "cancelled", live: "pending" })).toBe("cancelled");
    });
  });

  describe("given both sides pending", () => {
    it("stays pending", () => {
      expect(mergeLangyWaitStatus({ durable: "pending", live: "pending" })).toBe("pending");
      expect(mergeLangyWaitStatus({})).toBe("pending");
    });
  });
});

describe("toolCallIdOfQuestionBlock", () => {
  describe("given a block id the question bridge minted", () => {
    it("reads the tool call back out of it", () => {
      expect(toolCallIdOfQuestionBlock("question:call-q1:0")).toBe("call-q1");
      expect(toolCallIdOfQuestionBlock("question:call:with:colons:2")).toBe("call:with:colons");
    });
  });

  describe("given anything else", () => {
    it("names no tool call", () => {
      expect(toolCallIdOfQuestionBlock("b-123")).toBeNull();
      expect(toolCallIdOfQuestionBlock("question:")).toBeNull();
    });
  });
});

describe("routeLangyChoiceAnswer", () => {
  const waits = new Map([
    ["call-q1", { waitId: "wait-q1", status: "pending" as const }],
    ["call-q2", { waitId: "wait-q2", status: "expired" as const }],
  ]);

  describe("given a question the tool is still waiting on", () => {
    /** @scenario "Selecting an option returns it to the tool and the turn continues" */
    it("returns the answer to the wait, not to the composer", () => {
      expect(routeLangyChoiceAnswer({ blockId: "question:call-q1:0", waits })).toEqual({
        kind: "wait",
        waitId: "wait-q1",
      });
    });
  });

  describe("given a question whose wait already ended", () => {
    /** @scenario "A late answer starts the next turn as my message" */
    it("sends the answer as the next user message", () => {
      expect(routeLangyChoiceAnswer({ blockId: "question:call-q2:0", waits })).toEqual({
        kind: "message",
      });
    });
  });

  describe("given a card that never had a wait", () => {
    it("sends the answer as the next user message", () => {
      expect(routeLangyChoiceAnswer({ blockId: "b-1", waits })).toEqual({
        kind: "message",
      });
    });
  });
});

describe("routeLangyQuestionRefusal", () => {
  describe("given a wait that ended with no answer", () => {
    /** @scenario "A late answer starts the next turn as my message" */
    it("sends the answer as the next user message", () => {
      expect(
        routeLangyQuestionRefusal({ code: "langy_wait_expired", meta: { outcome: "expired" } }),
      ).toEqual({ kind: "message" });
      expect(routeLangyQuestionRefusal({ code: "langy_wait_expired", meta: {} })).toEqual({
        kind: "message",
      });
    });
  });

  describe("given a wait that was already answered", () => {
    /** @scenario "A second answer to an already answered question starts no turn" */
    it("settles the card as answered and sends nothing", () => {
      expect(
        routeLangyQuestionRefusal({
          code: "langy_wait_expired",
          meta: { outcome: "answered", source: "panel" },
        }),
      ).toEqual({ kind: "answered" });
    });
  });

  describe("given any other failure", () => {
    it("reports the failure and sends nothing", () => {
      expect(routeLangyQuestionRefusal({ code: "internal_error" })).toEqual({ kind: "failed" });
      expect(routeLangyQuestionRefusal(null)).toEqual({ kind: "failed" });
    });
  });
});

describe("langyQuestionWaitsByToolCall", () => {
  describe("given a question wait on a tool call", () => {
    it("keys it by the call that asked", () => {
      const waits = langyQuestionWaitsByToolCall({
        toolCalls: [
          toolCall({
            toolCallId: "call-q1",
            toolName: "question",
            wait: permissionWait({
              waitId: "wait-q1",
              kind: "question",
              summary: null,
              questions: [{ question: "Which file?" }],
            }),
          }),
        ] as never,
      });

      expect(waits.get("call-q1")).toEqual({
        waitId: "wait-q1",
        status: "pending",
      });
    });
  });
});

describe("langyAnswerStartsNextTurn", () => {
  describe("given a card the platform raised itself, keyed by its own wait", () => {
    const card = { blockId: "question:wait_1:0", waitId: "wait_1" };

    /** @scenario "A click after the turn ended still counts in the next turn" */
    it("starts the next turn when no turn runs, and not while one does", () => {
      expect(langyAnswerStartsNextTurn({ ...card, turnRunning: false })).toBe(true);
      expect(langyAnswerStartsNextTurn({ ...card, turnRunning: true })).toBe(false);
    });
  });

  describe("given a card a question tool call raised", () => {
    it("never starts a turn of its own", () => {
      expect(
        langyAnswerStartsNextTurn({
          blockId: "question:call_1:0",
          waitId: "wait_1",
          turnRunning: false,
        }),
      ).toBe(false);
    });
  });
});
