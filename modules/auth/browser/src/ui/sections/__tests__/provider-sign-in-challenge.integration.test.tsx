/**
 * @vitest-environment jsdom
 * Every "Continue with …" button takes a fresh token from an invisible Turnstile challenge and
 * sends it with the start (ADR-211 v5). Cloudflare's script is the design system's test fake.
 * @see modules/auth/specs/turnstile-provider-sign-in.feature
 */
import { installFakeTurnstile, renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { FakeTurnstile } from "@langwatch/design-system/testing";
import type { RoutingDecision } from "@langwatch/identity-contract";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { routeMock, socialSpy, publicEnvRef } = vi.hoisted(() => ({
  routeMock: vi.fn(),
  socialSpy: vi.fn(),
  publicEnvRef: { current: {} as Record<string, unknown> },
}));

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    signIn: { email: vi.fn(), social: socialSpy },
    $fetch: () => Promise.resolve({ error: null, data: {} }),
    useSession: () => ({ data: null, isPending: false }),
  }),
}));

vi.mock("../../../behavior/auth-api.ts", () => {
  const unreached = () => Promise.reject(new Error("not reached in these tests"));
  const mutation = (run: (input: never) => Promise<unknown>) => () => ({
    mutateAsync: run,
    reset: () => undefined,
    isPending: false,
    error: null,
  });
  return {
    authApi: {
      auth: {
        route: { useMutation: mutation(routeMock) },
        requestSignUpVerification: { useMutation: mutation(unreached) },
        signUpEnrollment: { useMutation: mutation(unreached) },
        register: { useMutation: mutation(unreached) },
        priorSession: { useQuery: () => ({ data: undefined }) },
      },
    },
  };
});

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
  return { ...actual, useSession: () => ({ data: null }) };
});

vi.mock("../../../behavior/use-route.ts", () => ({
  useSearchParams: () => new URLSearchParams(""),
}));

import type * as authClientModule from "../../../behavior/auth-client.tsx";
import { resetSignInHandOff } from "../../../behavior/auth-client.tsx";
import { _resetTwoStepChallengeForTests } from "../../../model/two-step-challenge.ts";
import { IdentifierFirstSignIn } from "../identifier-first-sign-in.tsx";
import { VerificationFirstSignUp } from "../verification-first-sign-up.tsx";

const SITE_KEY = "1x00000000000000000000AA";

/** The instance offers Google beside the address step, as a hosted deployment does. */
const googleBesideTheAddress: RoutingDecision = {
  outcome: "method_picker",
  methodSet: [
    { id: "password", kind: "password", connectionId: null },
    { id: "google", kind: "federated", connectionId: null },
  ],
  reasonCode: "no_domain_match",
};

const REFUSED = {
  error: { code: "auth_human_check_failed", status: 403, message: "The human check did not pass." },
  data: null,
};

/** The Turnstile token each provider start carried, in order; undefined where it carried none. */
const sentTokens = () =>
  socialSpy.mock.calls.map(
    ([body]) =>
      (body as { fetchOptions?: { headers?: Record<string, string> } }).fetchOptions?.headers?.[
        "x-turnstile-token"
      ],
  );

const pressGoogle = async () =>
  userEvent.click(await screen.findByRole("button", { name: /continue with google/i }));

let turnstile: FakeTurnstile;

beforeEach(() => {
  vi.clearAllMocks();
  resetSignInHandOff();
  turnstile = installFakeTurnstile();
  publicEnvRef.current = {
    IS_SAAS: true,
    HAS_EMAIL_PROVIDER_KEY: true,
    TURNSTILE_SITE_KEY: SITE_KEY,
  };
  routeMock.mockResolvedValue(googleBesideTheAddress);
  socialSpy.mockResolvedValue(REFUSED);
});

afterEach(() => {
  cleanup();
  turnstile.uninstall();
  _resetTwoStepChallengeForTests();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("given the sign-in screen on a deployment with a Turnstile site key", () => {
  describe("when somebody presses Continue with Google twice", () => {
    /** @scenario "A provider button sends a fresh challenge token with each sign-in start" */
    it("sends the challenge's token with each start, a fresh one each time", async () => {
      renderWithDesignSystem(<IdentifierFirstSignIn />);

      await pressGoogle();
      await waitFor(() => expect(sentTokens()).toEqual(["dummy-token-1"]));
      await pressGoogle();

      await waitFor(() => expect(sentTokens()).toEqual(["dummy-token-1", "dummy-token-2"]));
      expect(socialSpy.mock.calls[0]?.[0]).toMatchObject({ provider: "google" });
    });

    /** @scenario "The provider challenge is invisible unless Cloudflare asks for an interaction" */
    it("asks Cloudflare to show the challenge only when it needs an interaction", async () => {
      renderWithDesignSystem(<IdentifierFirstSignIn />);

      await screen.findByRole("button", { name: /continue with google/i });

      await waitFor(() =>
        expect(turnstile.widgets).toEqual([
          { siteKey: SITE_KEY, removed: false, appearance: "interaction-only" },
        ]),
      );
    });
  });

  describe("when the button is pressed before the challenge issued a token", () => {
    /** @scenario "A provider button pressed before the challenge answered waits for its token" */
    it("waits for the challenge and starts with the token it issues", async () => {
      turnstile.uninstall();
      turnstile = installFakeTurnstile({ issue: "on-demand" });
      renderWithDesignSystem(<IdentifierFirstSignIn />);

      await pressGoogle();
      expect(socialSpy).not.toHaveBeenCalled();
      act(() => turnstile.issuePending());

      await waitFor(() => expect(sentTokens()).toEqual(["dummy-token-1"]));
    });
  });

  describe("when the server refuses the start's human check", () => {
    /** @scenario "A refused provider start is explained on the screen" */
    it("explains the refusal from the shared copy, and the next press carries a fresh token", async () => {
      renderWithDesignSystem(<IdentifierFirstSignIn />);

      await pressGoogle();

      expect((await screen.findByTestId("federated-sign-in-refused")).textContent).toContain(
        "We could not confirm you are a person",
      );
      await pressGoogle();
      await waitFor(() => expect(sentTokens()).toEqual(["dummy-token-1", "dummy-token-2"]));
    });
  });
});

describe("given the sign-up screen on a deployment with a Turnstile site key", () => {
  describe("when somebody presses Continue with Google", () => {
    /** @scenario "The sign-up screen's provider buttons carry the challenge too" */
    it("sends the provider challenge's token with the start, beside the address step's own", async () => {
      renderWithDesignSystem(<VerificationFirstSignUp />);

      await pressGoogle();

      const provider = turnstile.widgets.findIndex((w) => w.appearance === "interaction-only");
      expect(provider).toBeGreaterThanOrEqual(0);
      await waitFor(() => expect(sentTokens()).toEqual([`dummy-token-${provider + 1}`]));
    });
  });
});

describe("given a deployment without a Turnstile site key", () => {
  describe("when somebody presses Continue with Google", () => {
    /** @scenario "Without a site key a provider button sends no token" */
    it("shows no challenge and starts without a token", async () => {
      publicEnvRef.current = { IS_SAAS: true, HAS_EMAIL_PROVIDER_KEY: true };
      renderWithDesignSystem(<IdentifierFirstSignIn />);

      await pressGoogle();

      await waitFor(() => expect(sentTokens()).toEqual([undefined]));
      expect(turnstile.widgets).toEqual([]);
    });
  });
});
