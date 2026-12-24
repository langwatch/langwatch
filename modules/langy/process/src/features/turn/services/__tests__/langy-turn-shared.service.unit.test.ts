import { describe, expect, it } from "vitest";

import { LangyTurnSharedService } from "../langy-turn-shared.service.ts";

const LANGY_TURN_SHARED = LangyTurnSharedService.create();

describe("composeLangyTurnPrompt", () => {
  describe("when the viewer has an email", () => {
    it('names the viewer so "email me" needs no question', () => {
      const { prompt } = LANGY_TURN_SHARED.composeLangyTurnPrompt({
        viewer: { id: "u1", name: "Ada", email: "ada@example.com" },
        contextBlock: null,
        capNote: "",
        userText: "email me on thumbs-down",
      });
      expect(prompt).toContain("You are talking to Ada <ada@example.com>.");
      expect(prompt.endsWith("email me on thumbs-down")).toBe(true);
    });
  });

  describe("when the viewer has no email", () => {
    it("leaves the prompt as the bare user text", () => {
      expect(
        LANGY_TURN_SHARED.composeLangyTurnPrompt({
          viewer: { id: "u1" },
          contextBlock: null,
          capNote: "",
          userText: "hi",
        }),
      ).toEqual({ prompt: "hi", labelled: false });
    });
  });
});

describe("buildWorkerProbeArgs", () => {
  describe("when a turn probes for its worker", () => {
    /** @scenario "A worker booted on a replaced Langy key is not reused" */
    it("carries the SHA-256 hex of the gateway key, never the key", () => {
      const probe = LANGY_TURN_SHARED.buildWorkerProbeArgs({
        projectId: "project-1",
        actorUserId: "user-1",
        conversationId: "conversation-1",
        model: "m",
        credentials: {
          llmVirtualKey: "vk-stored",
          gatewayBaseUrl: "https://gateway.example.test",
          langwatchEndpoint: "https://app.example.test",
          organizationId: "org-1",
        },
        disabledSkillIds: [],
      });

      // The same vector the manager's Go test pins (domain/credentials_test.go).
      expect(probe.llmVirtualKeyHash).toBe(
        "8c8a08e2f3ac24b0cc61fd46af7f938184f0f3de3b83a60cbcdfefcd052951b3",
      );
      expect(JSON.stringify(probe)).not.toContain("vk-stored");
    });

    it("carries the role of the key the turn runs on, so another role's worker misses", () => {
      const probe = LANGY_TURN_SHARED.buildWorkerProbeArgs({
        projectId: "project-1",
        actorUserId: "user-1",
        conversationId: "conversation-1",
        model: "m",
        credentials: {
          llmVirtualKey: "vk-stored",
          gatewayBaseUrl: "https://gateway.example.test",
          langwatchEndpoint: "https://app.example.test",
          organizationId: "org-1",
          langwatchKeyRole: "read_only",
        },
        disabledSkillIds: [],
      });

      expect(probe.langwatchKeyRole).toBe("read_only");
    });
  });
});

describe("heldKeyName", () => {
  const run = { userId: "user-1", idempotencyKey: "run-1" };

  /** @scenario "An unattended turn holds its key under the run and releases it on revoke" */
  it("names a run as a langyhold_ prefix and a 32-hex digest", () => {
    expect(LANGY_TURN_SHARED.heldKeyName(run)).toMatch(/^langyhold_[0-9a-f]{32}$/);
  });

  it("names another person's run differently", () => {
    expect(LANGY_TURN_SHARED.heldKeyName({ ...run, userId: "user-2" })).not.toBe(
      LANGY_TURN_SHARED.heldKeyName(run),
    );
  });

  it("names another run of the same person differently", () => {
    expect(LANGY_TURN_SHARED.heldKeyName({ ...run, idempotencyKey: "run-2" })).not.toBe(
      LANGY_TURN_SHARED.heldKeyName(run),
    );
  });

  /** @scenario "A held session key serves one starter" */
  it("names a run apart for the app and for each API key that starts it", () => {
    const names = [
      LANGY_TURN_SHARED.heldKeyName(run),
      LANGY_TURN_SHARED.heldKeyName({ ...run, startedByApiKeyId: "key-1" }),
      LANGY_TURN_SHARED.heldKeyName({ ...run, startedByApiKeyId: "key-2" }),
    ];

    expect(new Set(names).size).toBe(3);
  });

  it("keeps a user and run that concatenate alike apart", () => {
    expect(LANGY_TURN_SHARED.heldKeyName({ userId: "ab", idempotencyKey: "c" })).not.toBe(
      LANGY_TURN_SHARED.heldKeyName({ userId: "a", idempotencyKey: "bc" }),
    );
  });
});
