/**
 * @vitest-environment jsdom
 * The invitation landing (D13 renders it, D11 owns the rules underneath).
 * Specs: specs/identity/signin-signup-screens.feature, …/resilient-invitations.feature,
 *        modules/auth/specs/turnstile-invites.feature
 */
import { installFakeTurnstile, renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { RoutingDecision } from "@langwatch/identity-contract";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  landingRef,
  routeMock,
  routeStateRef,
  acceptMock,
  acceptStateRef,
  askMock,
  askStateRef,
  signInMock,
  signOutMock,
  sessionRef,
  hardRedirectMock,
  publicEnvRef,
} = vi.hoisted(() => ({
  publicEnvRef: { current: {} as Record<string, unknown> },
  landingRef: {
    current: {
      data: undefined as unknown,
      error: null as unknown,
      isLoading: false,
    },
  },
  routeMock: vi.fn(),
  routeStateRef: {
    current: { error: null as unknown, isPending: false },
  },
  acceptMock: vi.fn(),
  acceptStateRef: {
    current: { error: null as unknown, isPending: false },
  },
  askMock: vi.fn(),
  askStateRef: {
    current: { error: null as unknown, isPending: false, isSuccess: false },
  },
  signInMock: vi.fn(),
  signOutMock: vi.fn(),
  sessionRef: { current: { data: null as unknown } },
  hardRedirectMock: vi.fn(),
}));

vi.mock("../../../behavior/auth-api.ts", () => ({
  authApi: {
    auth: {
      inviteLanding: { useQuery: () => landingRef.current },
      route: {
        useMutation: () => ({
          mutateAsync: routeMock,
          ...routeStateRef.current,
        }),
      },
      requestFreshInvite: {
        useMutation: () => ({
          mutate: askMock,
          ...askStateRef.current,
        }),
      },
    },
    invite: {
      acceptInvite: {
        useMutation: () => ({
          mutate: acceptMock,
          ...acceptStateRef.current,
        }),
      },
    },
  },
}));

vi.mock("../../../behavior/auth-client.tsx", async (importOriginal) => {
  const actual = await importOriginal<typeof authClientModule>();
  return {
    ...actual,
    signIn: signInMock,
    signOut: signOutMock,
    useSession: () => sessionRef.current,
  };
});

vi.mock("../../../behavior/hard-redirect.ts", () => ({ hardRedirect: hardRedirectMock }));

vi.mock("../../../behavior/use-public-env.ts", () => ({
  usePublicEnv: () => ({ data: publicEnvRef.current }),
}));

import type * as authClientModule from "../../../behavior/auth-client.tsx";
import { InviteLanding } from "../invite-landing.tsx";

const INVITE_CODE = "invite-123";
const CARRIED = encodeURIComponent(`/invite/accept?inviteCode=${INVITE_CODE}`);

const localPicker: RoutingDecision = {
  outcome: "method_picker",
  methodSet: [{ id: "password", kind: "password", connectionId: null }],
  reasonCode: "no_domain_match",
};

const handled = (code: string, httpStatus: number, meta: Record<string, unknown> = {}) => ({
  data: { error: { code, httpStatus, fault: "customer", meta } },
});

const renderLanding = () => renderWithDesignSystem(<InviteLanding inviteCode={INVITE_CODE} />);

describe("given an invitation link", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    publicEnvRef.current = {};
    sessionRef.current = { data: null };
    acceptStateRef.current = { error: null, isPending: false };
    askStateRef.current = { error: null, isPending: false, isSuccess: false };
    routeStateRef.current = { error: null, isPending: false };
    routeMock.mockResolvedValue(localPicker);
    landingRef.current = {
      data: {
        organizationName: "Acme",
        inviterName: "Dana",
        alreadyAccepted: false,
      },
      error: null,
      isLoading: false,
    };
  });

  afterEach(() => cleanup());

  describe("when it is opened signed out", () => {
    /** @scenario An invite landing shows who is asking and every way in */
    it("names the organization and the inviter, and offers the routed methods", async () => {
      renderLanding();

      const inviter = await screen.findByTestId("invite-inviter");
      expect(inviter).toHaveTextContent(/Acme/);
      expect(inviter).toHaveTextContent(/Invited by Dana/i);
      expect(await screen.findByTestId("method-picker")).toBeTruthy();
      expect(routeMock).toHaveBeenCalledWith({
        identifier: null,
        breakGlass: false,
      });
    });

    /** @scenario An invite landing shows who is asking and every way in */
    it("carries the invitation through both ways in, untouched", async () => {
      renderLanding();

      const signInLink = await screen.findByRole("link", { name: /sign in/i });
      const signUpLink = screen.getByRole("link", {
        name: /create an account/i,
      });

      expect(signInLink.getAttribute("href")).toBe(`/auth/signin?callbackUrl=${CARRIED}`);
      expect(signUpLink.getAttribute("href")).toBe(`/auth/signup?callbackUrl=${CARRIED}`);
    });

    /** @scenario A visitor with no account is guided through sign-up first */
    it("guides a visitor with no account into sign-up carrying the invitation", async () => {
      renderLanding();

      const signUpLink = await screen.findByRole("link", {
        name: /create an account/i,
      });
      expect(signUpLink.getAttribute("href")).toBe(`/auth/signup?callbackUrl=${CARRIED}`);

      // Coming back from sign-up with a confirmed address, the same link
      // applies the invitation: the code was never altered on the way.
      cleanup();
      sessionRef.current = { data: { user: { id: "u1" } } };
      renderLanding();

      await userEvent.click(await screen.findByRole("button", { name: "Join Acme" }));
      expect(acceptMock).toHaveBeenCalledWith({ inviteCode: INVITE_CODE });
    });
  });

  describe("when it is opened by somebody already signed in", () => {
    /** @scenario A signed-in visitor confirms and joins */
    it("asks for confirmation first, and joins on confirming", async () => {
      sessionRef.current = { data: { user: { id: "u1" } } };
      renderLanding();

      expect(await screen.findByTestId("invite-confirm")).toBeTruthy();
      expect(acceptMock).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole("button", { name: "Join Acme" }));
      expect(acceptMock).toHaveBeenCalledWith({ inviteCode: INVITE_CODE });
    });

    it("names who it is signed in as, and keeps docs and the account switch quiet", async () => {
      sessionRef.current = { data: { user: { id: "u1", email: "dana@acme.test" } } };
      signOutMock.mockResolvedValue(undefined);
      renderLanding();

      expect(await screen.findByTestId("invite-confirm")).toHaveTextContent(/Invited by Dana/i);
      expect(screen.getByText("dana@acme.test")).toBeTruthy();

      const docsLink = screen.getByRole("link", { name: "Read the docs" });
      expect(docsLink).toHaveAttribute("href", "https://docs.langwatch.ai/");
      expect(docsLink).toHaveAttribute("target", "_blank");
      expect(docsLink).toHaveAttribute("rel", "noreferrer");

      await userEvent.click(screen.getByTestId("invite-sign-out"));
      expect(signOutMock).toHaveBeenCalledWith({ redirect: false });
      await vi.waitFor(() =>
        expect(hardRedirectMock).toHaveBeenCalledWith(`/invite/accept?inviteCode=${INVITE_CODE}`),
      );
    });

    /** @scenario A member opening an invitation they already accepted goes in */
    it("goes in without offering to join again when the invitation was already accepted", async () => {
      sessionRef.current = { data: { user: { id: "u1", email: "dana@acme.test" } } };
      landingRef.current = {
        data: { organizationName: "Acme", inviterName: "Dana", alreadyAccepted: true },
        error: null,
        isLoading: false,
      };
      renderLanding();

      expect(await screen.findByTestId("invite-already-accepted")).toHaveTextContent(/Acme/);
      expect(screen.queryByRole("button", { name: "Join Acme" })).toBeNull();
      expect(screen.getByRole("link", { name: "Continue to LangWatch" })).toHaveAttribute(
        "href",
        "/",
      );
      await vi.waitFor(() => expect(hardRedirectMock).toHaveBeenCalledWith("/"));
      expect(acceptMock).not.toHaveBeenCalled();
    });

    it("goes in instead of raising an alarm when the invitation was already spent", async () => {
      sessionRef.current = { data: { user: { id: "u1" } } };
      acceptStateRef.current = {
        error: handled("invite_already_accepted", 400),
        isPending: false,
      };
      renderLanding();

      await vi.waitFor(() => expect(hardRedirectMock).toHaveBeenCalledWith("/"));
      expect(screen.queryByText("Couldn't accept the invitation")).toBeNull();
    });
  });

  describe("when the invitation has expired", () => {
    const expiredLanding = () => {
      landingRef.current = {
        data: undefined,
        error: handled("invite_expired", 410),
        isLoading: false,
      };
    };

    /** @scenario The invitee can ask for a fresh invitation when theirs expired */
    it("says so, and offers to ask for a fresh one", async () => {
      expiredLanding();

      renderLanding();

      expect(await screen.findByText(/this invitation has expired/i)).toBeTruthy();
      expect(screen.getByTestId("invite-ask-again")).toBeTruthy();
    });

    /** @scenario The invitee can ask for a fresh invitation when theirs expired */
    it("asks with the code they arrived on", async () => {
      expiredLanding();
      renderLanding();

      await userEvent.click(await screen.findByTestId("invite-ask-again"));

      expect(askMock).toHaveBeenCalledWith({ inviteCode: INVITE_CODE });
    });

    /** @scenario The invitee can ask for a fresh invitation when theirs expired */
    it("confirms the ask landed without naming who was asked", async () => {
      expiredLanding();
      askStateRef.current = { error: null, isPending: false, isSuccess: true };

      renderLanding();

      const confirmation = await screen.findByTestId("invite-refresh-asked");
      expect(confirmation.textContent).toMatch(/fresh invitation/i);
      expect(screen.queryByTestId("invite-ask-again")).toBeNull();
    });

    /** @scenario Asking again is throttled per invitation */
    it("says how long to wait when the ask was too soon", async () => {
      expiredLanding();
      askStateRef.current = {
        error: handled("invite_throttled", 429, { retryAfterSeconds: 120 }),
        isPending: false,
        isSuccess: false,
      };

      renderLanding();

      expect(await screen.findByText(/that was just sent/i)).toBeTruthy();
      expect(screen.getByText(/2 minutes/i)).toBeTruthy();
    });
  });

  describe("when the visitor is signed in as a different account", () => {
    beforeEach(() => {
      sessionRef.current = { data: { user: { id: "u1" } } };
      acceptStateRef.current = {
        error: handled("invite_wrong_account", 403, {
          invitedHint: "s•••@acme.com",
        }),
        isPending: false,
      };
    });

    /** @scenario The wrong account is told which account the invitation wants */
    it("names the account it wants, masked, and never the whole address", async () => {
      renderLanding();

      expect(await screen.findByText(/you're signed in as a different account/i)).toBeTruthy();
      expect(screen.getByText(/s•••@acme\.com/)).toBeTruthy();
    });

    /** @scenario The wrong account is told which account the invitation wants */
    it("offers the way out instead of a join that cannot succeed", async () => {
      renderLanding();

      expect(await screen.findByTestId("invite-switch-account")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Join Acme" })).toBeNull();
      expect(screen.queryByTestId("invite-sign-out")).toBeNull();
    });

    /** @scenario Signing out from the mismatch returns to the same invitation */
    it("signs out and comes back to the same invitation", async () => {
      signOutMock.mockResolvedValue(undefined);
      renderLanding();

      await userEvent.click(await screen.findByTestId("invite-switch-account"));

      expect(signOutMock).toHaveBeenCalledWith({ redirect: false });
      await vi.waitFor(() =>
        expect(hardRedirectMock).toHaveBeenCalledWith(`/invite/accept?inviteCode=${INVITE_CODE}`),
      );
    });
  });

  describe("when the invitation was revoked", () => {
    /** @scenario An expired invite offers to ask for a new one */
    it("ends the journey without naming the organization or the inviter", async () => {
      landingRef.current = {
        data: undefined,
        error: handled("invite_not_found", 404),
        isLoading: false,
      };

      const { container } = renderLanding();

      expect(await screen.findByTestId("invite-dead-end")).toBeTruthy();
      expect(container.textContent).not.toContain("Acme");
      expect(container.textContent).not.toContain("Dana");
      expect(screen.queryByTestId("method-picker")).toBeNull();
    });
  });

  describe("when the invitation itself is valid but routing to a method fails", () => {
    beforeEach(() => {
      // The invite loaded fine — this is the SEPARATE call that asks which
      // sign-in methods the instance offers, and it is the one that fails.
      routeMock.mockRejectedValue(new Error("network down"));
      routeStateRef.current = { error: handled("internal_server_error", 500), isPending: false };
    });

    it("renders a way forward instead of leaving the card empty", async () => {
      renderLanding();

      // The card still names who is asking — that came from a separate,
      // successful call — and now also offers a retry rather than nothing.
      expect(await screen.findByTestId("invite-inviter")).toBeTruthy();
      expect(await screen.findByTestId("invite-routing-retry")).toBeTruthy();
      expect(screen.queryByTestId("method-picker")).toBeNull();
    });

    it("says what happened, in the alert every other failure on this card uses", async () => {
      renderLanding();

      expect(await screen.findByText(/could not start sign-in/i)).toBeTruthy();
    });

    it("recovers the method picker once the retry succeeds", async () => {
      renderLanding();
      await screen.findByTestId("invite-routing-retry");

      routeMock.mockResolvedValueOnce(localPicker);
      routeStateRef.current = { error: null, isPending: false };
      await userEvent.click(screen.getByTestId("invite-routing-retry"));

      expect(await screen.findByTestId("method-picker")).toBeTruthy();
      expect(screen.queryByTestId("invite-routing-retry")).toBeNull();
    });
  });
});

describe("given an invitation opened signed in, on a deployment with a Turnstile site key", () => {
  const SITE_KEY = "1x00000000000000000000AA";

  beforeEach(() => {
    vi.clearAllMocks();
    publicEnvRef.current = { TURNSTILE_SITE_KEY: SITE_KEY };
    sessionRef.current = { data: { user: { id: "u1", email: "dana@acme.test" } } };
    acceptStateRef.current = { error: null, isPending: false };
    landingRef.current = {
      data: { organizationName: "Acme", inviterName: "Dana", alreadyAccepted: false },
      error: null,
      isLoading: false,
    };
  });

  afterEach(() => cleanup());

  describe("when they press Join, are refused, and press it again", () => {
    /** @scenario "The invitation's accept button sends a fresh challenge token" */
    it("sends the invisible challenge's token with each press, a fresh one each time", async () => {
      const turnstile = installFakeTurnstile();
      try {
        renderLanding();

        await userEvent.click(await screen.findByRole("button", { name: "Join Acme" }));
        await waitFor(() =>
          expect(acceptMock).toHaveBeenCalledWith({
            inviteCode: INVITE_CODE,
            captchaToken: "dummy-token-1",
          }),
        );
        expect(turnstile.widgets[0]).toMatchObject({ appearance: "interaction-only" });

        cleanup();
        acceptStateRef.current = {
          error: handled("auth_human_check_failed", 403),
          isPending: false,
        };
        renderLanding();
        expect(await screen.findByText("We could not confirm you are a person")).toBeTruthy();
        await userEvent.click(screen.getByRole("button", { name: "Join Acme" }));
        await waitFor(() => expect(acceptMock).toHaveBeenCalledTimes(2));
        const [first, second] = acceptMock.mock.calls.map(([input]) => input.captchaToken);
        expect(second).toMatch(/^dummy-token-\d+$/);
        expect(second).not.toBe(first);
      } finally {
        turnstile.uninstall();
      }
    });
  });

  describe("when they press Join twice before the challenge issued its token", () => {
    it("joins once, with the token the challenge then issues", async () => {
      const turnstile = installFakeTurnstile({ issue: "on-demand" });
      try {
        renderLanding();
        const join = await screen.findByRole("button", { name: "Join Acme" });

        await userEvent.click(join);
        await userEvent.click(join);
        act(() => turnstile.issuePending());

        await waitFor(() => expect(acceptMock).toHaveBeenCalled());
        expect(acceptMock.mock.calls).toEqual([
          [{ inviteCode: INVITE_CODE, captchaToken: "dummy-token-1" }],
        ]);
      } finally {
        turnstile.uninstall();
      }
    });
  });
});
