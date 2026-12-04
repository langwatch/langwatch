/** @see modules/auth/specs/recent-sign-in.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type {
  AuthSessionRepository,
  StoredBrowserSession,
} from "../../repositories/auth-session.repository.ts";
import { RecentSignInService } from "../recent-sign-in.service.ts";

const NOW: Instant = Temporal.Instant.from("2026-12-04T12:00:00Z");
const minutesBefore = (minutes: number): Instant =>
  NOW.subtract(Temporal.Duration.from({ minutes }));

function serviceOver(sessions: StoredBrowserSession[]) {
  return RecentSignInService.create({
    sessions: createApiFixture<Pick<AuthSessionRepository, "findById">>({
      findById: async ({ id }) => sessions.find((session) => session.id === id) ?? null,
    }),
    now: () => NOW,
  });
}

function session(overrides: Partial<StoredBrowserSession>): StoredBrowserSession {
  return {
    id: "session-1",
    userId: "user-1",
    sessionToken: "token-1",
    impersonation: null,
    createdAt: minutesBefore(1),
    lastSeenAt: null,
    updatedAt: NOW,
    ...overrides,
  };
}

const refusal = { code: "identity_reauthentication_required" };

describe("assertRecentSignIn", () => {
  describe("when the person's own session began 9 minutes ago", () => {
    /** @scenario "assertRecentSignIn accepts the person's own session opened within 10 minutes" */
    it("answers without a refusal", async () => {
      const service = serviceOver([session({ createdAt: minutesBefore(9) })]);

      await expect(
        service.assert({ userId: "user-1", sessionId: "session-1" }),
      ).resolves.toBeUndefined();
    });
  });

  describe("when the session began 11 minutes ago", () => {
    /** @scenario "assertRecentSignIn refuses a session older than 10 minutes" */
    it("refuses with identity_reauthentication_required", async () => {
      const service = serviceOver([session({ createdAt: minutesBefore(11) })]);

      await expect(
        service.assert({ userId: "user-1", sessionId: "session-1" }),
      ).rejects.toMatchObject(refusal);
    });
  });

  describe("when the fresh session is someone else's", () => {
    /** @scenario "assertRecentSignIn refuses another person's session" */
    it("refuses with identity_reauthentication_required", async () => {
      const service = serviceOver([session({ userId: "someone-else" })]);

      await expect(
        service.assert({ userId: "user-1", sessionId: "session-1" }),
      ).rejects.toMatchObject(refusal);
    });
  });

  describe("when no session id is given, or it names no session", () => {
    /** @scenario "assertRecentSignIn refuses a missing or unknown session" */
    it("refuses both with identity_reauthentication_required", async () => {
      const service = serviceOver([session({})]);

      await expect(service.assert({ userId: "user-1", sessionId: null })).rejects.toMatchObject(
        refusal,
      );
      await expect(
        service.assert({ userId: "user-1", sessionId: "session-gone" }),
      ).rejects.toMatchObject(refusal);
    });
  });

  describe("when the fresh session is impersonating another person", () => {
    /** @scenario "assertRecentSignIn refuses a session acting as someone else" */
    it("refuses with identity_reauthentication_required", async () => {
      const service = serviceOver([
        session({
          impersonation: {
            actorUserId: "user-1",
            subjectUserId: "customer-1",
            reason: "support",
            expiresAt: NOW.add(Temporal.Duration.from({ minutes: 30 })),
          },
        }),
      ]);

      await expect(
        service.assert({ userId: "user-1", sessionId: "session-1" }),
      ).rejects.toMatchObject(refusal);
    });
  });
});
