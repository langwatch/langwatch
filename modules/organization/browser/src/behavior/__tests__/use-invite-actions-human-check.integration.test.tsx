/**
 * @vitest-environment jsdom
 * The members page's invite form takes its human-check token before it buys a seat, so a check
 * that fails costs nothing (ADR-211 v5).
 * @see modules/auth/specs/turnstile-invites.feature
 */
import { HUMAN_CHECK_FRESH_FOR_MS } from "@langwatch/auth-client";
import { installFakeTurnstile, type FakeTurnstile } from "@langwatch/design-system/testing";
import { TurnstileChallenge } from "@langwatch/design-system/turnstile-challenge";
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrganizationUserRole } from "../../model/prisma-types.ts";
import { FakeOrganizationHost, renderWithOrganizationHost } from "../../testing.tsx";
import { useInviteActions } from "../use-invite-actions.ts";

const { calls, modal, refusal } = vi.hoisted(() => ({
  calls: [] as { path: string; input: unknown }[],
  modal: { onConfirm: undefined as (() => Promise<void>) | undefined },
  refusal: { createInvites: undefined as unknown, noneCreated: false },
}));

vi.mock("@langwatch/browser-host/lent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLentHooks: () => ({
    openSeats: (input: { onConfirm: () => Promise<void> }) => {
      modal.onConfirm = input.onConfirm;
    },
  }),
}));

vi.mock("../organization-api.ts", () => {
  const answers: Record<string, unknown> = {
    "licenseEnforcement.checkLimit": { allowed: false, current: 1, max: 1 },
  };
  const endpoint = (path: string) => ({
    useQuery: () => ({ data: answers[path], isLoading: false, refetch: vi.fn() }),
    useMutation: () => ({
      mutate: (
        input: unknown,
        handlers?: { onSuccess?: (data: unknown) => void; onError?: (error: unknown) => void },
      ) => {
        calls.push({ path, input });
        if (path === "invite.createInvites" && refusal.createInvites) {
          handlers?.onError?.(refusal.createInvites);
          return;
        }
        const created = refusal.noneCreated ? [] : [{ id: "invite-1" }];
        handlers?.onSuccess?.(path === "invite.createInvites" ? created : []);
      },
      mutateAsync: async (input: unknown) => {
        calls.push({ path, input });
        return {};
      },
      isPending: false,
    }),
    invalidate: vi.fn(),
  });
  const namespace = (prefix: string): Record<string, unknown> =>
    new Proxy(endpoint(prefix) as Record<string, unknown>, {
      get: (target: Record<string, unknown>, name) => {
        if (name in target) return target[name as string];
        if (typeof name !== "string") return void 0;
        return namespace(prefix ? `${prefix}.${name}` : name);
      },
    }) as Record<string, unknown>;
  const root = namespace("");
  root.useUtils = () => root;
  return { api: root };
});

const SITE_KEY = "1x00000000000000000000AA";
const ONE_MEMBER = {
  invites: [{ email: "sam@acme.example", orgRole: OrganizationUserRole.MEMBER, teams: [] }],
};

let actions: ReturnType<typeof useInviteActions> | undefined;

/** The invite form's actions on a Growth seat subscription already at its seat count. */
function InviteForm() {
  actions = useInviteActions({
    organizationId: "org-1",
    hasEmailProvider: true,
    onInviteCreated: () => {},
    onClose: () => {},
    refetchInvites: () => {},
    pricingModel: "SEAT_EVENT",
    activePlanFree: false,
    activePlanType: "GROWTH_SEAT_EUR_MONTHLY",
    activePlanSource: "subscription",
  });
  return actions.humanCheck ? (
    <TurnstileChallenge key={actions.humanCheck.round} {...actions.humanCheck} />
  ) : null;
}

const paths = () => calls.map(({ path }) => path);

let turnstile: FakeTurnstile;

beforeEach(() => {
  calls.length = 0;
  modal.onConfirm = undefined;
  refusal.createInvites = undefined;
  refusal.noneCreated = false;
});

afterEach(() => {
  cleanup();
  turnstile?.uninstall();
  vi.useRealTimers();
});

describe("given an invitation that needs one more paid seat, on a page that runs the check", () => {
  describe("when the administrator confirms the seat", () => {
    /** @scenario "The invite form takes its token before buying a seat" */
    it("holds the token before the seat dialog opens, then buys and sends with it", async () => {
      turnstile = installFakeTurnstile({ issue: "on-demand" });
      renderWithOrganizationHost(
        <InviteForm />,
        new FakeOrganizationHost({ turnstileSiteKey: SITE_KEY }),
      );
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      act(() => void actions!.onSubmit(ONE_MEMBER));
      // The dialog would cover the widget, so it waits for the token the widget can still ask for.
      expect(modal.onConfirm).toBeUndefined();
      act(() => turnstile.issuePending());
      await waitFor(() => expect(modal.onConfirm).toBeDefined());
      await act(() => modal.onConfirm!());

      await waitFor(() =>
        expect(paths()).toEqual(["subscription.addTeamMemberOrEvents", "invite.createInvites"]),
      );
      expect(calls[1]?.input).toMatchObject({ captchaToken: "dummy-token-1" });
    });
  });

  describe("when the seat was bought and the server then refuses the invitations", () => {
    /** @scenario "The invite form says the seats were bought when only the invitations failed" */
    it("shows the server's refusal with its own code, the seats-bought notice in front", async () => {
      turnstile = installFakeTurnstile();
      refusal.createInvites = { code: "auth_human_check_failed", httpStatus: 403 };
      const host = new FakeOrganizationHost({ turnstileSiteKey: SITE_KEY });
      renderWithOrganizationHost(<InviteForm />, host);
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      act(() => void actions!.onSubmit(ONE_MEMBER));
      await waitFor(() => expect(modal.onConfirm).toBeDefined());
      await act(() => modal.onConfirm!());

      await waitFor(() =>
        expect(paths()).toEqual(["subscription.addTeamMemberOrEvents", "invite.createInvites"]),
      );
      expect(host.failures).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: "auth_human_check_failed" }),
        }),
        expect.objectContaining({ fallbackTitle: "Seats updated, invitations not sent" }),
      ]);
    });
  });

  describe("when the seat was bought and none of the addresses could then be invited", () => {
    /** @scenario "The invite form says the seats were bought when only the invitations failed" */
    it("says the seats were bought rather than that nothing happened", async () => {
      turnstile = installFakeTurnstile();
      refusal.noneCreated = true;
      const host = new FakeOrganizationHost({ turnstileSiteKey: SITE_KEY });
      renderWithOrganizationHost(<InviteForm />, host);
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      act(() => void actions!.onSubmit(ONE_MEMBER));
      await waitFor(() => expect(modal.onConfirm).toBeDefined());
      await act(() => modal.onConfirm!());

      await waitFor(() =>
        expect(host.failures).toEqual([
          expect.objectContaining({ fallbackTitle: "Seats updated, invitations not sent" }),
        ]),
      );
    });
  });

  describe("when the check issues no token before the seat dialog would open", () => {
    /** @scenario "The invite form buys no seat when the check gives no token" */
    it("opens no seat dialog, buys nothing, sends nothing, and explains the refusal", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      turnstile = installFakeTurnstile({ issue: "on-demand" });
      const host = new FakeOrganizationHost({ turnstileSiteKey: SITE_KEY });
      renderWithOrganizationHost(<InviteForm />, host);
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      act(() => void actions!.onSubmit(ONE_MEMBER));
      await act(() => vi.advanceTimersByTimeAsync(30_000));

      expect(modal.onConfirm).toBeUndefined();
      expect(paths()).toEqual([]);
      expect(host.failures).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: "auth_human_check_failed" }),
        }),
      ]);
    });
  });

  describe("when the seat dialog stayed open past the held token's freshness", () => {
    it("refuses at once without buying, so nothing waits behind the dialog", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      turnstile = installFakeTurnstile();
      const host = new FakeOrganizationHost({ turnstileSiteKey: SITE_KEY });
      renderWithOrganizationHost(<InviteForm />, host);
      await waitFor(() => expect(turnstile.widgets).toHaveLength(1));

      act(() => void actions!.onSubmit(ONE_MEMBER));
      await waitFor(() => expect(modal.onConfirm).toBeDefined());
      await act(() => vi.advanceTimersByTimeAsync(HUMAN_CHECK_FRESH_FOR_MS + 1));
      await act(() => modal.onConfirm!());

      expect(paths()).toEqual([]);
      expect(host.failures).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: "auth_human_check_failed" }),
        }),
      ]);
    });
  });
});
