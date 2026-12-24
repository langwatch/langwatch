/**
 * @vitest-environment jsdom
 * The Turnstile challenge on every address step that asks for a new account's link, and on no
 * other (ADR-211). Cloudflare's script is the fake the design system ships for tests.
 * @see modules/auth/specs/turnstile-sign-up.feature
 */
import { installFakeTurnstile, renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { FakeTurnstile } from "@langwatch/design-system/testing";
import type { RoutingDecision } from "@langwatch/identity-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  requestVerificationMock,
  completeVerificationMock,
  routeMock,
  searchParamsRef,
  publicEnvRef,
} = vi.hoisted(() => ({
  requestVerificationMock: vi.fn(),
  completeVerificationMock: vi.fn(),
  routeMock: vi.fn(),
  searchParamsRef: { current: new URLSearchParams("") },
  publicEnvRef: { current: {} as Record<string, unknown> },
}));

/** A mutation that keeps a rejected call's error on the hook, as react-query does. */
vi.mock("../../../behavior/auth-api.ts", async () => {
  const { useState } = await import("react");
  const useFakeMutation = (run: (input: never) => Promise<unknown>) => () => {
    const [error, setError] = useState<unknown>(null);
    const [isPending, setIsPending] = useState(false);
    const mutateAsync = async (input: never) => {
      setIsPending(true);
      try {
        const result = await run(input);
        setError(null);
        return result;
      } catch (failure) {
        setError(failure);
        throw failure;
      } finally {
        setIsPending(false);
      }
    };
    return { mutateAsync, reset: () => setError(null), isPending, error };
  };
  const unreached = () => Promise.reject(new Error("not reached in these tests"));

  return {
    authApi: {
      auth: {
        route: { useMutation: useFakeMutation(routeMock) },
        requestSignUpVerification: { useMutation: useFakeMutation(requestVerificationMock) },
        signUpEnrollment: { useMutation: useFakeMutation(unreached) },
        register: { useMutation: useFakeMutation(unreached) },
        priorSession: { useQuery: () => ({ data: undefined }) },
      },
    },
  };
});

vi.mock("../../../behavior/confirm-sign-up-address.ts", () => ({
  confirmSignUpAddress: completeVerificationMock,
}));

vi.mock("../../../behavior/hard-redirect.ts", () => ({
  hardRedirect: vi.fn(),
  isNavigatingAway: () => false,
}));

vi.mock("../../../behavior/browser-navigation.ts", () => ({
  dropQueryParameter: vi.fn(),
  replaceLocation: vi.fn(),
  hardNavigate: vi.fn(),
  reloadPage: vi.fn(),
}));

vi.mock("../../../behavior/use-unfinished-sign-in.ts", () => ({
  useUnfinishedSignIn: () => null,
}));

vi.mock("../../../behavior/use-public-env.ts", () => ({
  usePublicEnv: () => ({ data: publicEnvRef.current }),
}));

vi.mock("../../../behavior/auth-client.tsx", async (importOriginal) => {
  const actual = await importOriginal<typeof authClientModule>();
  return { ...actual, signIn: vi.fn(), useSession: () => ({ data: null }) };
});

vi.mock("../../../behavior/use-route.ts", () => ({
  useSearchParams: () => searchParamsRef.current,
}));

import type * as authClientModule from "../../../behavior/auth-client.tsx";
import { _resetTwoStepChallengeForTests } from "../../../model/two-step-challenge.ts";
import { IdentifierFirstSignIn } from "../identifier-first-sign-in.tsx";
import { VerificationFirstSignUp } from "../verification-first-sign-up.tsx";

const SITE_KEY = "1x00000000000000000000AA";

const localPicker: RoutingDecision = {
  outcome: "method_picker",
  methodSet: [{ id: "password", kind: "password", connectionId: null }],
  reasonCode: "no_domain_match",
};

const unknownIdentifier: RoutingDecision = {
  outcome: "route_to_signup",
  methodSet: [],
  reasonCode: "identifier_unknown",
};

const challengeRefused = {
  data: { error: { code: "auth_sign_up_challenge_failed", httpStatus: 403, fault: "customer" } },
};

const challengeUnavailable = {
  data: {
    error: { code: "auth_sign_up_challenge_unavailable", httpStatus: 503, fault: "provider" },
  },
};

const submitAddress = async ({ email, button }: { email: string; button: RegExp }) => {
  await userEvent.type(await screen.findByLabelText(/email/i), email);
  await userEvent.click(screen.getByRole("button", { name: button }));
};

let turnstile: FakeTurnstile;

beforeEach(() => {
  vi.clearAllMocks();
  turnstile = installFakeTurnstile();
  searchParamsRef.current = new URLSearchParams("");
  publicEnvRef.current = {
    IS_SAAS: true,
    HAS_EMAIL_PROVIDER_KEY: true,
    TURNSTILE_SITE_KEY: SITE_KEY,
  };
  requestVerificationMock.mockResolvedValue({ sent: true });
  routeMock.mockResolvedValue(localPicker);
});

afterEach(() => {
  cleanup();
  turnstile.uninstall();
  _resetTwoStepChallengeForTests();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("given the sign-up screen on a deployment with a Turnstile site key", () => {
  describe("when somebody signs up with a new address", () => {
    /** @scenario "The sign-up address step shows the challenge and sends its token" */
    it("shows one challenge and sends the token it returned with the request", async () => {
      renderWithDesignSystem(<VerificationFirstSignUp />);

      await submitAddress({ email: "new@acme.com", button: /^continue$/i });

      await waitFor(() =>
        expect(requestVerificationMock).toHaveBeenCalledWith({
          email: "new@acme.com",
          captchaToken: "dummy-token-1",
        }),
      );
      expect(turnstile.widgets).toEqual([{ siteKey: SITE_KEY, removed: true }]);
    });
  });

  describe("when the server refuses the challenge", () => {
    /** @scenario "A refused challenge is explained and a fresh challenge starts" */
    it("explains the refusal and sends the next try with a fresh token", async () => {
      requestVerificationMock.mockRejectedValueOnce(challengeRefused);
      renderWithDesignSystem(<VerificationFirstSignUp />);

      await submitAddress({ email: "new@acme.com", button: /^continue$/i });

      expect(await screen.findByText("We could not confirm you are a person")).toBeTruthy();
      await waitFor(() =>
        expect(turnstile.widgets).toEqual([
          { siteKey: SITE_KEY, removed: true },
          { siteKey: SITE_KEY, removed: false },
        ]),
      );

      await userEvent.click(screen.getByRole("button", { name: /^continue$/i }));
      await waitFor(() =>
        expect(requestVerificationMock).toHaveBeenLastCalledWith({
          email: "new@acme.com",
          captchaToken: "dummy-token-2",
        }),
      );
    });
  });

  describe("when Cloudflare could not check the challenge", () => {
    /** @scenario "A sign-up Cloudflare cannot check is told to try again shortly" */
    it("says sign-up checking is briefly unavailable and sends the next try with a fresh token", async () => {
      requestVerificationMock.mockRejectedValueOnce(challengeUnavailable);
      renderWithDesignSystem(<VerificationFirstSignUp />);

      await submitAddress({ email: "new@acme.com", button: /^continue$/i });

      expect(await screen.findByText("Sign-up checking is briefly unavailable")).toBeTruthy();
      await waitFor(() =>
        expect(turnstile.widgets).toEqual([
          { siteKey: SITE_KEY, removed: true },
          { siteKey: SITE_KEY, removed: false },
        ]),
      );

      await userEvent.click(screen.getByRole("button", { name: /^continue$/i }));
      await waitFor(() =>
        expect(requestVerificationMock).toHaveBeenLastCalledWith({
          email: "new@acme.com",
          captchaToken: "dummy-token-2",
        }),
      );
    });
  });

  describe("when a link that no longer works asks for a new one", () => {
    /** @scenario "A link that no longer works asks for the challenge before a new link is sent" */
    it("shows the challenge and sends its token with the new link's request", async () => {
      searchParamsRef.current = new URLSearchParams("verify=dead-token");
      completeVerificationMock.mockRejectedValue({
        data: {
          error: { code: "identity_verification_expired", httpStatus: 410, fault: "customer" },
        },
      });
      renderWithDesignSystem(<VerificationFirstSignUp />);

      await screen.findByRole("button", { name: /send a new link/i });
      // The address step drew its own widget while the link was being spent.
      const shown = turnstile.widgets.filter((widget) => !widget.removed);
      expect(shown).toEqual([{ siteKey: SITE_KEY, removed: false }]);
      await submitAddress({ email: "new@acme.com", button: /send a new link/i });

      await waitFor(() =>
        expect(requestVerificationMock).toHaveBeenCalledWith({
          email: "new@acme.com",
          captchaToken: `dummy-token-${turnstile.widgets.indexOf(shown[0]!) + 1}`,
        }),
      );
    });

    /** @scenario "A refused challenge is explained and a fresh challenge starts" */
    it("explains a refused challenge over the dead link's notice and starts a fresh one", async () => {
      searchParamsRef.current = new URLSearchParams("verify=dead-token");
      completeVerificationMock.mockRejectedValue({
        data: {
          error: { code: "identity_verification_expired", httpStatus: 410, fault: "customer" },
        },
      });
      requestVerificationMock.mockRejectedValueOnce(challengeRefused);
      renderWithDesignSystem(<VerificationFirstSignUp />);

      await screen.findByRole("button", { name: /send a new link/i });
      const shownBefore = turnstile.widgets.filter((widget) => !widget.removed).length;
      await submitAddress({ email: "new@acme.com", button: /send a new link/i });

      expect(await screen.findByText("We could not confirm you are a person")).toBeTruthy();
      expect(screen.getByRole("button", { name: /send a new link/i })).toBeTruthy();
      await waitFor(() =>
        expect(turnstile.widgets.filter((widget) => !widget.removed)).toHaveLength(shownBefore),
      );
      expect(turnstile.widgets.length).toBeGreaterThan(shownBefore);
    });
  });
});

describe("given the sign-up screen on a deployment without a Turnstile site key", () => {
  /** @scenario "Without a site key the sign-up screen shows no challenge" */
  it("shows no challenge and sends no token", async () => {
    publicEnvRef.current = { IS_SAAS: true, HAS_EMAIL_PROVIDER_KEY: true };
    renderWithDesignSystem(<VerificationFirstSignUp />);

    await submitAddress({ email: "new@acme.com", button: /^continue$/i });

    await waitFor(() =>
      expect(requestVerificationMock).toHaveBeenCalledWith({ email: "new@acme.com" }),
    );
    expect(turnstile.widgets).toEqual([]);
  });
});

describe("given the sign-in screen on a deployment with a Turnstile site key", () => {
  describe("when the address has an account", () => {
    /** @scenario "Signing in to an existing account shows no challenge" */
    it("shows no challenge on the address step, and only the password form's invisible one after", async () => {
      renderWithDesignSystem(<IdentifierFirstSignIn />);
      await screen.findByLabelText(/email/i);
      expect(turnstile.widgets).toEqual([]);

      await submitAddress({ email: "sam@acme.com", button: /^continue$/i });

      expect(await screen.findByTestId("method-picker")).toBeTruthy();
      expect(turnstile.widgets).toEqual([
        { siteKey: SITE_KEY, removed: false, appearance: "interaction-only" },
      ]);
    });
  });

  describe("when the address has no account and a sign-up is offered", () => {
    /** @scenario "Starting a sign-up from the sign-in screen asks for the challenge too" */
    it("shows the challenge and sends its token with the confirmation request", async () => {
      routeMock.mockResolvedValue(unknownIdentifier);
      renderWithDesignSystem(<IdentifierFirstSignIn />);

      await submitAddress({ email: "nobody@acme.com", button: /^continue$/i });
      await userEvent.click(await screen.findByRole("button", { name: /send confirmation link/i }));

      await waitFor(() =>
        expect(requestVerificationMock).toHaveBeenCalledWith({
          email: "nobody@acme.com",
          captchaToken: "dummy-token-1",
        }),
      );
      expect(turnstile.widgets).toHaveLength(1);
    });
  });
});
