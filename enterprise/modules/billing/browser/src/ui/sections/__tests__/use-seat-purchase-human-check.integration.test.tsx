/**
 * @vitest-environment jsdom
 * Manage seats invites through organization's browser procedure, so it passes auth's human
 * check too, and takes the token before a seat is bought (ADR-211 v5).
 * @see modules/auth/specs/turnstile-invites.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { installFakeTurnstile, type FakeTurnstile } from "@langwatch/design-system/testing";
import { TurnstileChallenge } from "@langwatch/design-system/turnstile-challenge";
import type { StripeEnvironment } from "@langwatch/enterprise-billing-contract";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type BillingFailureNotice,
  type BillingHostOrganization,
  BillingHostApi,
  BillingHostProvider,
} from "../../../model/billing-host.ts";
import { type SeatCommit, type SeatCommitOutcome, useSeatPurchase } from "../use-seat-purchase.ts";

const { calls, refusal } = vi.hoisted(() => ({
  calls: [] as { path: string; input: unknown }[],
  refusal: { createInvites: undefined as unknown, noneCreated: false },
}));

vi.mock("../../../behavior/billing-api.ts", () => {
  const mutation = (path: string) => ({
    useMutation: () => ({
      mutateAsync: async (input: unknown) => {
        calls.push({ path, input });
        if (path === "invite.createInvites" && refusal.createInvites) throw refusal.createInvites;
        if (path !== "invite.createInvites") return {};
        return refusal.noneCreated ? [] : [{ id: "invite-1" }];
      },
      isPending: false,
    }),
  });
  return {
    billingApi: {
      invite: {
        createInvites: mutation("invite.createInvites"),
        checkInvites: mutation("invite.checkInvites"),
      },
      subscription: { setDeveloperSeats: mutation("subscription.setDeveloperSeats") },
    },
  };
});

const SITE_KEY = "1x00000000000000000000AA";

class TestBillingHost extends BillingHostApi {
  readonly failures: BillingFailureNotice[] = [];
  constructor(private readonly siteKey: string | null) {
    super();
  }
  override turnstileSiteKey(): string | null {
    return this.siteKey;
  }
  organization(): BillingHostOrganization | undefined {
    return { id: "org-1", name: "ACME", pricingModel: "SEAT_EVENT" };
  }
  activeTeamId(): string | undefined {
    return void 0;
  }
  canInviteMembers(): boolean {
    return true;
  }
  canReadMonthBreakdown(): boolean {
    return true;
  }
  canReadHeldSeats(): boolean {
    return true;
  }
  routeQuery(): Readonly<Record<string, string | undefined>> {
    return {};
  }
  isSaaS(): boolean {
    return true;
  }
  stripeEnvironment(): StripeEnvironment {
    return "test";
  }
  isDeploymentSettled(): boolean {
    return true;
  }
  navigate(): void {}
  replace(): void {}
  leaveTo(): void {}
  applicationOrigin(): string {
    return "http://localhost";
  }
  succeeded(): void {}
  failed(failure: BillingFailureNotice): void {
    this.failures.push(failure);
  }
}

const ONE_MORE_SEAT: SeatCommit = {
  seats: 2,
  quotedAt: 1,
  developer: undefined,
  emails: ["sam@acme.example"],
  successTitle: undefined,
};

let purchase: ReturnType<typeof useSeatPurchase> | undefined;

function ManageSeats({ commitSeats }: { commitSeats: () => Promise<boolean> }) {
  purchase = useSeatPurchase({
    organizationId: "org-1",
    activeTeamId: undefined,
    commitSeats,
    onChanged: () => {},
  });
  return purchase.humanCheck ? (
    <TurnstileChallenge key={purchase.humanCheck.round} {...purchase.humanCheck} />
  ) : null;
}

function renderManageSeats(host: TestBillingHost) {
  const commitSeats = vi.fn(async () => {
    calls.push({ path: "commitSeats", input: undefined });
    return true;
  });
  render(<ManageSeats commitSeats={commitSeats} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <DesignSystemProvider forcedTheme="light">
        <BillingHostProvider value={host}>{children}</BillingHostProvider>
      </DesignSystemProvider>
    ),
  });
}

const paths = () => calls.map(({ path }) => path);
let turnstile: FakeTurnstile;

beforeEach(() => {
  calls.length = 0;
  refusal.createInvites = undefined;
  refusal.noneCreated = false;
});

afterEach(() => {
  cleanup();
  turnstile?.uninstall();
  vi.useRealTimers();
});

describe("given Manage seats on a page that runs the human check", () => {
  describe("when the administrator buys a seat for someone and confirms", () => {
    /** @scenario "Buying seats with invitations takes the token before the seat is bought" */
    it("buys the seat, then sends the invitation with the token taken before it", async () => {
      turnstile = installFakeTurnstile();
      renderManageSeats(new TestBillingHost(SITE_KEY));
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      let outcome: SeatCommitOutcome | undefined;
      await act(async () => {
        outcome = await purchase!.commit(ONE_MORE_SEAT);
      });

      expect(outcome).toBe("committed");
      expect(paths()).toEqual(["invite.checkInvites", "commitSeats", "invite.createInvites"]);
      expect(calls[2]?.input).toMatchObject({ captchaToken: "dummy-token-1" });
    });
  });

  describe("when the confirm dialog is about to cover the widget", () => {
    /** @scenario "Manage seats holds the token before its confirm dialog opens" */
    it("holds the token first, and the commit sends it without asking again", async () => {
      turnstile = installFakeTurnstile({ issue: "on-demand" });
      renderManageSeats(new TestBillingHost(SITE_KEY));
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      let held: Promise<boolean> | undefined;
      act(() => {
        held = purchase!.reserveCheck(ONE_MORE_SEAT.emails);
      });
      act(() => turnstile.issuePending());
      await expect(held).resolves.toBe(true);
      await act(async () => {
        await purchase!.commit(ONE_MORE_SEAT);
      });

      expect(paths()).toEqual(["invite.checkInvites", "commitSeats", "invite.createInvites"]);
      expect(calls[2]?.input).toMatchObject({ captchaToken: "dummy-token-1" });
    });
  });

  describe("when Cloudflare cannot check the invitations after the seat was bought", () => {
    /** @scenario "Manage seats says the seats were bought when only the invitations failed" */
    it("shows the server's refusal with its own code, the seats-bought notice in front", async () => {
      turnstile = installFakeTurnstile();
      refusal.createInvites = {
        code: "auth_human_check_unavailable",
        httpStatus: 503,
        message: "Checking is briefly unavailable.",
      };
      const host = new TestBillingHost(SITE_KEY);
      renderManageSeats(host);
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      let outcome: SeatCommitOutcome | undefined;
      await act(async () => {
        outcome = await purchase!.commit(ONE_MORE_SEAT);
      });

      expect(outcome).toBe("notInvited");
      expect(host.failures).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: "auth_human_check_unavailable" }),
        }),
        expect.objectContaining({ fallbackTitle: "Seats updated, invitations not sent" }),
      ]);
    });
  });

  describe("when the seat was bought but none of the addresses could be invited", () => {
    /** @scenario "Manage seats says the seats were bought when no invitation was created" */
    it("says the seats were bought and the invitations were not sent", async () => {
      turnstile = installFakeTurnstile();
      refusal.noneCreated = true;
      const host = new TestBillingHost(SITE_KEY);
      renderManageSeats(host);
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      let outcome: SeatCommitOutcome | undefined;
      await act(async () => {
        outcome = await purchase!.commit(ONE_MORE_SEAT);
      });

      expect(outcome).toBe("notInvited");
      expect(host.failures).toEqual([
        expect.objectContaining({ fallbackTitle: "Seats updated, invitations not sent" }),
      ]);
    });
  });

  describe("when the check issues no token", () => {
    /** @scenario "Buying seats with invitations buys nothing when the check gives no token" */
    it("buys nothing, invites nobody, and explains the refusal", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      turnstile = installFakeTurnstile({ issue: "on-demand" });
      const host = new TestBillingHost(SITE_KEY);
      renderManageSeats(host);
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      let outcome: Promise<SeatCommitOutcome> | undefined;
      act(() => {
        outcome = purchase!.commit(ONE_MORE_SEAT);
      });
      await act(() => vi.advanceTimersByTimeAsync(30_000));

      await expect(outcome).resolves.toBe("refused");
      expect(paths()).toEqual([]);
      expect(host.failures).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: "auth_human_check_failed" }),
        }),
      ]);
    });
  });

  describe("when the administrator invites into seats already held", () => {
    it("sends the invitation with the challenge's token", async () => {
      turnstile = installFakeTurnstile();
      renderManageSeats(new TestBillingHost(SITE_KEY));
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      await act(async () => {
        await purchase!.invite(["sam@acme.example"]);
      });

      expect(calls).toEqual([
        {
          path: "invite.createInvites",
          input: expect.objectContaining({ captchaToken: "dummy-token-1" }),
        },
      ]);
    });
  });
});

describe("given Manage seats on a page without the check", () => {
  it("shows no challenge and invites without a token", async () => {
    turnstile = installFakeTurnstile();
    renderManageSeats(new TestBillingHost(null));

    await act(async () => {
      await purchase!.commit(ONE_MORE_SEAT);
    });

    expect(turnstile.widgets).toEqual([]);
    expect(calls[2]?.input).not.toHaveProperty("captchaToken");
  });
});
