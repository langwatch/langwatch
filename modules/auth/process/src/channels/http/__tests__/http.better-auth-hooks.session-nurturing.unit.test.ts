/**
 * @vitest-environment node
 *
 * A minted or renewed session tells nurturing through auth's own event, ids only, and never fails
 * the request it rode on.
 * @see specs/features/customer-io-nurturing-integration.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { BetterAuthHooksRepository } from "../../../repositories/better-auth-hooks.repository.ts";
import type { BetterAuthAnnouncements } from "../../better-auth.channel.ts";
import {
  afterSessionCreate,
  afterSessionUpdate,
  createAfterSessionUpdateHook,
} from "../http.better-auth-hooks.channel.ts";

function signIn({ memberships }: { memberships: () => Promise<number> }) {
  const sessionNurturing = vi.fn();
  const repo = createApiFixture<BetterAuthHooksRepository>({
    recordLastLogin: async () => undefined,
  });
  const organizations = { countMembershipsForUser: memberships };
  const announcements = createApiFixture<BetterAuthAnnouncements>({ sessionNurturing });
  return {
    sessionNurturing,
    run: () => afterSessionCreate({ repo, organizations, userId: "user_ada", announcements }),
  };
}

describe("afterSessionCreate's nurturing notice", () => {
  it("tells nurturing the person's id only when they belong to an organization", async () => {
    const { sessionNurturing, run } = signIn({ memberships: async () => 1 });

    await run();

    await vi.waitFor(() => expect(sessionNurturing).toHaveBeenCalledWith({ userId: "user_ada" }));
  });

  it("tells nurturing nothing for a person still onboarding", async () => {
    const { sessionNurturing, run } = signIn({ memberships: async () => 0 });

    await run();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sessionNurturing).not.toHaveBeenCalled();
  });

  /** @scenario "Activity tracking failure does not break the login flow" */
  it("completes the sign-in when the membership read fails", async () => {
    const { sessionNurturing, run } = signIn({
      memberships: async () => {
        throw new Error("database unavailable");
      },
    });

    await expect(run()).resolves.toBeUndefined();
    expect(sessionNurturing).not.toHaveBeenCalled();
  });
});

describe("afterSessionUpdate's nurturing notice", () => {
  /** @scenario "Activity tracking failure does not break the login flow" */
  it.each([
    {
      failing: "rejects",
      countMembershipsForUser: async (): Promise<number> => {
        throw new Error("database unavailable");
      },
    },
    {
      failing: "throws before it returns a promise",
      countMembershipsForUser: (): never => {
        throw new Error("database unavailable");
      },
    },
  ])(
    "announces nothing and throws nothing when the membership read $failing",
    async ({ countMembershipsForUser }) => {
      const renewed: string[] = [];
      const announcements = createApiFixture<BetterAuthAnnouncements>({
        sessionRenewalNurturing: ({ userId }) => void renewed.push(userId),
      });

      expect(() =>
        afterSessionUpdate({
          organizations: { countMembershipsForUser },
          userId: "user_ada",
          announcements,
        }),
      ).not.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(renewed).toEqual([]);
    },
  );
});

describe("the session update hook", () => {
  /** @scenario "A session written outside its daily renewal records no activity" */
  it.each([
    { written: "with no endpoint behind it", context: null },
    { written: "by /update-session", context: { path: "/update-session" } },
  ])("asks and announces nothing for a session written $written", async ({ context }) => {
    const asked: string[] = [];
    const renewed: string[] = [];
    const hook = createAfterSessionUpdateHook({
      organizations: {
        countMembershipsForUser: async ({ userId }) => {
          asked.push(userId);
          return 1;
        },
      },
      announcements: createApiFixture<BetterAuthAnnouncements>({
        sessionRenewalNurturing: ({ userId }) => void renewed.push(userId),
      }),
    });

    await hook({ userId: "user_ada" }, context);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect({ asked, renewed }).toEqual({ asked: [], renewed: [] });
  });
});
