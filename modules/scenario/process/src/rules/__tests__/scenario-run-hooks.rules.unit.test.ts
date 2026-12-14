/**
 * Which runs call hooks, and how their results are kept on the run (ADR-180).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { HOOK_CHANGE_MAX_LENGTH, HOOK_CHANGES_MAX_LINES } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import {
  adapterDeclaresHooks,
  capRunHooks,
  hasHookResults,
  hookCallsEnvironment,
  hooksFingerprint,
  MAX_HOOK_ERROR_LENGTH,
} from "../scenario-run-hooks.rules.ts";

const connected = {
  type: "connected" as const,
  agentId: "agent_1",
  endpoint: "http://app:5560",
  timeoutMs: 1_000,
};

describe("capRunHooks()", () => {
  describe("when a hook's state is over 64 KiB", () => {
    /** @scenario "Hook state over the cap is cut and marked" */
    it("marks the state as too large and keeps no partial copy", () => {
      const big = { blob: "x".repeat(70 * 1024) };
      const capped = capRunHooks({
        setup: { status: "ok", durationMs: 5, state: big },
        teardown: { status: "ok", durationMs: 5, state: big, returned: { deleted: 3 } },
      });

      expect(capped.setup).toEqual({ status: "ok", durationMs: 5, stateTooLarge: true });
      expect(capped.teardown).toEqual({
        status: "ok",
        durationMs: 5,
        stateTooLarge: true,
        returned: { deleted: 3 },
      });
    });
  });

  describe("when a failed setup carries a state over 64 KiB and changes over a limit", () => {
    /**
     * @scenario "A connector setup that fails on its state still lets teardown remove its data"
     * @scenario "A connector setup that fails another check keeps the changes it reported on its record"
     */
    it("drops both and marks each, keeping the error", () => {
      const capped = capRunHooks({
        setup: {
          status: "failed",
          durationMs: 5,
          error: "The setup block's state is over the 64 KiB a run keeps.",
          state: { blob: "x".repeat(65 * 1024) },
          changes: Array.from({ length: 51 }, (_, line) => `Created order ord_${line}`),
        },
      });

      expect(capped.setup).toEqual({
        status: "failed",
        durationMs: 5,
        error: "The setup block's state is over the 64 KiB a run keeps.",
        stateTooLarge: true,
        changesTooLarge: true,
      });
    });
  });
});

describe("capRunHooks() with reported changes", () => {
  describe("when the call blocks' changes are over 64 KiB in all", () => {
    /** @scenario "Call block changes over the cap are dropped and marked" */
    it("keeps the turns that fit, drops the rest whole and marks them", () => {
      // Each turn is within every per-call limit (32 lines of 500 characters, about 16 KiB), so
      // only the 64 KiB total drops the fifth.
      const turn = (index: number) => ({
        turn: index,
        changes: Array.from({ length: 32 }, () => "x".repeat(HOOK_CHANGE_MAX_LENGTH)),
      });
      const capped = capRunHooks({ calls: [0, 1, 2, 3, 4].map(turn) });

      expect(capped.calls).toEqual([0, 1, 2, 3].map(turn));
      expect(capped.callsTooLarge).toBe(true);
    });
  });

  describe("when setup and a call block reported changes", () => {
    /** @scenario "Changes are kept on the run with the hook results" */
    it("keeps the setup's changes and each turn's changes", () => {
      const capped = capRunHooks({
        setup: { status: "ok", durationMs: 5, changes: ["Created account acc_1"] },
        calls: [{ turn: 1, changes: ["Refunded order ord_7"] }],
      });

      expect(capped).toEqual({
        setup: { status: "ok", durationMs: 5, changes: ["Created account acc_1"] },
        calls: [{ turn: 1, changes: ["Refunded order ord_7"] }],
      });
    });
  });

  describe("when only call blocks reported changes", () => {
    /** @scenario "Changes are kept on the run with the hook results" */
    it("still counts as a result worth recording, and an empty list does not", () => {
      expect(hasHookResults({ calls: [{ turn: 0, changes: ["Refunded order ord_7"] }] })).toBe(
        true,
      );
      expect(hasHookResults({ calls: [] })).toBe(false);
      expect(capRunHooks({ calls: [] })).toEqual({});
    });
  });
});

describe("capRunHooks() with a hook's changes near their limits", () => {
  const atLimit = Array.from({ length: HOOK_CHANGES_MAX_LINES }, (_, index) => `Change ${index}`);

  describe("when setup's changes are exactly at the line limit", () => {
    /** @scenario "Hook changes over a limit are dropped and marked" */
    it("keeps them as they came", () => {
      const capped = capRunHooks({ setup: { status: "ok", durationMs: 5, changes: atLimit } });

      expect(capped.setup).toEqual({ status: "ok", durationMs: 5, changes: atLimit });
    });
  });

  describe("when a line is exactly at the length limit", () => {
    /** @scenario "Hook changes over a limit are dropped and marked" */
    it("keeps it", () => {
      const longest = ["x".repeat(HOOK_CHANGE_MAX_LENGTH)];
      const capped = capRunHooks({ teardown: { status: "ok", durationMs: 5, changes: longest } });

      expect(capped.teardown?.changes).toEqual(longest);
      expect(capped.teardown?.changesTooLarge).toBeUndefined();
    });
  });

  describe("when setup's changes are one line over the limit", () => {
    /** @scenario "Hook changes over a limit are dropped and marked" */
    it("keeps none of them and marks them as too large", () => {
      const capped = capRunHooks({
        setup: { status: "ok", durationMs: 5, changes: [...atLimit, "One too many"] },
      });

      expect(capped.setup).toEqual({ status: "ok", durationMs: 5, changesTooLarge: true });
    });
  });

  describe("when a teardown change is one character too long", () => {
    /** @scenario "Hook changes over a limit are dropped and marked" */
    it("keeps none of them and marks them as too large, leaving the rest of the result", () => {
      const capped = capRunHooks({
        teardown: {
          status: "ok",
          durationMs: 5,
          returned: { deleted: 1 },
          changes: ["Deleted account acct_42", "x".repeat(HOOK_CHANGE_MAX_LENGTH + 1)],
        },
      });

      expect(capped.teardown).toEqual({
        status: "ok",
        durationMs: 5,
        returned: { deleted: 1 },
        changesTooLarge: true,
      });
    });
  });
});

describe("capRunHooks() with a call block's changes near their limits", () => {
  const atLimit = Array.from({ length: HOOK_CHANGES_MAX_LINES }, (_, index) => `Change ${index}`);

  describe("when one turn's changes are at the line limit and another's are one line over", () => {
    /** @scenario "Hook changes over a limit are dropped and marked" */
    it("keeps the turn at the limit and drops and marks only the turn over it", () => {
      const capped = capRunHooks({
        calls: [
          { turn: 0, changes: atLimit },
          { turn: 1, changes: [...atLimit, "One too many"] },
        ],
      });

      expect(capped.calls).toEqual([
        { turn: 0, changes: atLimit },
        { turn: 1, changes: [], changesTooLarge: true },
      ]);
      expect(capped.callsTooLarge).toBeUndefined();
    });
  });

  describe("when a turn's change is one character too long", () => {
    /** @scenario "Hook changes over a limit are dropped and marked" */
    it("drops and marks that turn's changes", () => {
      const capped = capRunHooks({
        calls: [{ turn: 2, changes: ["x".repeat(HOOK_CHANGE_MAX_LENGTH + 1)] }],
      });

      expect(capped.calls).toEqual([{ turn: 2, changes: [], changesTooLarge: true }]);
    });
  });
});

describe("capRunHooks() on a red team run", () => {
  describe("when the record is marked as one whose turns may roll back", () => {
    /** @scenario "A red team run that errors still shows its call block's changes after the conversation" */
    it("keeps the mark beside the calls", () => {
      const capped = capRunHooks({
        calls: [{ turn: 0, changes: ["Looked up order ord_3"] }],
        turnsRollBack: true,
      });

      expect(capped).toEqual({
        calls: [{ turn: 0, changes: ["Looked up order ord_3"] }],
        turnsRollBack: true,
      });
    });
  });
});

describe("capRunHooks() on a long error", () => {
  describe("when a hook's error is longer than the record keeps", () => {
    /** @scenario "A hook's error is cut to the length the record keeps" */
    it("keeps the first MAX_HOOK_ERROR_LENGTH characters", () => {
      const capped = capRunHooks({
        setup: { status: "failed", durationMs: 5, error: "e".repeat(MAX_HOOK_ERROR_LENGTH + 500) },
      });

      expect(capped.setup?.error).toHaveLength(MAX_HOOK_ERROR_LENGTH);
    });
  });
});

describe("hookCallsEnvironment()", () => {
  describe("when the child is started for a run", () => {
    it("flags a run that calls hooks and leaves any other environment as it was", () => {
      expect(
        hookCallsEnvironment({ ...connected, hooks: { setup: true, teardown: false } }),
      ).toEqual({ callsHooks: true });
      expect(hookCallsEnvironment(connected)).toEqual({});
    });
  });
});

describe("hasHookResults()", () => {
  describe("when the result line carries no hook result", () => {
    /** @scenario "A result line with no hook results records nothing" */
    it("is false for no hooks and for an empty record", () => {
      expect(hasHookResults(undefined)).toBe(false);
      expect(hasHookResults({})).toBe(false);
      expect(hasHookResults({ teardown: { status: "skipped", durationMs: 0 } })).toBe(true);
    });
  });
});

describe("adapterDeclaresHooks()", () => {
  describe("when the target is a connected agent", () => {
    /** @scenario 'An agent with no hooks runs as today and is marked "No hooks"' */
    it("is true only when the agent declared setup or teardown", () => {
      expect(adapterDeclaresHooks(connected)).toBe(false);
      expect(adapterDeclaresHooks({ ...connected, hooks: { setup: false, teardown: false } })).toBe(
        false,
      );
      expect(adapterDeclaresHooks({ ...connected, hooks: { setup: false, teardown: true } })).toBe(
        true,
      );
    });
  });
});

describe("adapterDeclaresHooks() for a connector agent", () => {
  const connector = {
    type: "connector" as const,
    agentId: "agent_1",
    call: { language: "python" as const, code: "def execute(input): ..." },
    secrets: {},
    timeoutMs: 60_000,
  };

  it("counts a setup or a teardown block as hooked", () => {
    expect(adapterDeclaresHooks({ ...connector, setup: connector.call })).toBe(true);
    expect(adapterDeclaresHooks({ ...connector, teardown: connector.call })).toBe(true);
  });

  it("counts a refused connector as hooked, so its refusal is recorded as setup", () => {
    expect(adapterDeclaresHooks({ ...connector, refusal: "not released" })).toBe(true);
  });

  it("does not count a connector with only a call block", () => {
    expect(adapterDeclaresHooks(connector)).toBe(false);
  });
});

describe("hooksFingerprint()", () => {
  const hooks = {
    setup: { status: "ok" as const, durationMs: 840, state: { user_id: "u_42", plan: "pro" } },
    teardown: { status: "ok" as const, durationMs: 120 },
  };

  describe("when the same hook results are fingerprinted twice", () => {
    /** @scenario "An identical hooks event sent twice is recorded once" */
    it("gives the same fingerprint whatever the key order", () => {
      const reordered = {
        teardown: { durationMs: 120, status: "ok" as const },
        setup: { state: { plan: "pro", user_id: "u_42" }, durationMs: 840, status: "ok" as const },
      };

      expect(hooksFingerprint(reordered)).toBe(hooksFingerprint(hooks));
    });
  });

  describe("when the hook results differ", () => {
    /** @scenario "Two hooks events with the same timestamp and different hooks: the later one replaces the earlier" */
    it("gives a different fingerprint", () => {
      const failed = { ...hooks, teardown: { status: "failed" as const, durationMs: 120 } };

      expect(hooksFingerprint(failed)).not.toBe(hooksFingerprint(hooks));
    });
  });
});
