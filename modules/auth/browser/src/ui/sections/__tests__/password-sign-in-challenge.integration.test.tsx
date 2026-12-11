/**
 * @vitest-environment jsdom
 * The log-in button, and the sign-in that follows creating a password account, each take a fresh
 * token from an invisible Turnstile challenge (ADR-211 v6). Cloudflare's script is the design
 * system's test fake.
 * @see modules/auth/specs/turnstile-password-sign-in.feature
 */
import { installFakeTurnstile, renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { FakeTurnstile } from "@langwatch/design-system/testing";
import type { RoutingDecision } from "@langwatch/identity-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { routeMock, registerMock, emailSpy, publicEnvRef } = vi.hoisted(() => ({
  routeMock: vi.fn(),
  registerMock: vi.fn(),
  emailSpy: vi.fn(),
  publicEnvRef: { current: {} as Record<string, unknown> },
}));

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    signIn: { email: emailSpy, social: vi.fn() },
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
        register: { useMutation: mutation(registerMock) },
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
import { _resetTwoStepChallengeForTests } from "../../../model/two-step-challenge.ts";
import { IdentifierFirstSignIn } from "../identifier-first-sign-in.tsx";
import { SignUpCredentialForm } from "../sign-up-credential-form.tsx";

const SITE_KEY = "1x00000000000000000000AA";

/** Somebody holds the address, and a password is the way in. */
const passwordOnly: RoutingDecision = {
  outcome: "method_picker",
  methodSet: [{ id: "password", kind: "password", connectionId: null }],
  reasonCode: "no_domain_match",
};

const REFUSED = {
  error: { code: "auth_human_check_failed", status: 403, message: "The human check did not pass." },
  data: null,
};

/** The Turnstile token each password sign-in carried, in order; undefined where it carried none. */
const sentTokens = () =>
  emailSpy.mock.calls.map(
    ([body]) =>
      (body as { fetchOptions?: { headers?: Record<string, string> } }).fetchOptions?.headers?.[
        "x-turnstile-token"
      ],
  );

const reachThePasswordForm = async () => {
  renderWithDesignSystem(<IdentifierFirstSignIn />);
  await userEvent.type(await screen.findByLabelText(/email/i), "sam@acme.test");
  await userEvent.click(screen.getByRole("button", { name: /^continue$/i }));
  await screen.findByTestId("method-picker");
  await userEvent.type(document.querySelector('input[type="password"]')!, "a-password");
};

const pressLogIn = async () => userEvent.click(screen.getByRole("button", { name: /^log in$/i }));

let turnstile: FakeTurnstile;

beforeEach(() => {
  vi.clearAllMocks();
  turnstile = installFakeTurnstile();
  publicEnvRef.current = {
    IS_SAAS: true,
    HAS_EMAIL_PROVIDER_KEY: true,
    TURNSTILE_SITE_KEY: SITE_KEY,
  };
  routeMock.mockResolvedValue(passwordOnly);
  registerMock.mockResolvedValue({ ok: true });
  emailSpy.mockResolvedValue(REFUSED);
});

afterEach(() => {
  cleanup();
  turnstile.uninstall();
  _resetTwoStepChallengeForTests();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("given the sign-in screen on a deployment with a Turnstile site key", () => {
  describe("when somebody presses Log in twice", () => {
    /** @scenario "The log-in button sends a fresh challenge token with each password sign-in" */
    it("sends the challenge's token with each sign-in, a fresh one each time", async () => {
      await reachThePasswordForm();

      await pressLogIn();
      await waitFor(() => expect(sentTokens()).toHaveLength(1));
      await pressLogIn();

      await waitFor(() => expect(sentTokens()).toHaveLength(2));
      const [first, second] = sentTokens();
      expect(first).toMatch(/^dummy-token-\d+$/);
      expect(second).toMatch(/^dummy-token-\d+$/);
      expect(second).not.toBe(first);
      expect(turnstile.widgets.some((w) => w.appearance === "interaction-only")).toBe(true);
    });
  });

  describe("when the server refuses the sign-in's human check", () => {
    /** @scenario "A password sign-in refused its human check is explained on the screen" */
    it("explains the refusal from the shared copy, never the code", async () => {
      await reachThePasswordForm();

      await pressLogIn();

      const failure = await screen.findByTestId("signin-failure");
      expect(failure.textContent).toContain("We could not confirm you are a person");
      expect(failure.textContent).not.toContain("auth_human_check_failed");
    });
  });
});

describe("given a deployment without a Turnstile site key", () => {
  describe("when somebody presses Log in", () => {
    /** @scenario "Without a site key the log-in button sends no token" */
    it("shows no challenge and signs in without a token", async () => {
      publicEnvRef.current = { IS_SAAS: true, HAS_EMAIL_PROVIDER_KEY: true };
      await reachThePasswordForm();

      await pressLogIn();

      await waitFor(() => expect(sentTokens()).toEqual([undefined]));
      expect(turnstile.widgets).toEqual([]);
    });
  });
});

describe("given the sign-up's password step on a deployment with a Turnstile site key", () => {
  describe("when somebody creates their account with a password", () => {
    /** @scenario "Signing in right after creating a password account carries a challenge token" */
    it("signs the new account in with a token the challenge issued", async () => {
      emailSpy.mockResolvedValue({ data: { token: "session" }, error: null });
      renderWithDesignSystem(
        <SignUpCredentialForm
          email="sam@acme.test"
          addressProof="proof"
          addressConfirmed={false}
          callbackUrl="/"
          onUseDifferentEmail={() => undefined}
        />,
      );
      const [password] = document.querySelectorAll('input[type="password"]');
      await userEvent.type(password!, "a-Strong-password-1");
      const [, confirm] = document.querySelectorAll('input[type="password"]');
      await userEvent.type(confirm!, "a-Strong-password-1");

      await userEvent.click(screen.getByRole("button", { name: /create account/i }));

      await waitFor(() => expect(sentTokens()).toHaveLength(1));
      expect(registerMock).toHaveBeenCalledTimes(1);
      expect(sentTokens()[0]).toMatch(/^dummy-token-\d+$/);
    });
  });

  describe("when the new account's first sign-in is refused and they press Create account again", () => {
    /** @scenario "A new account whose first sign-in was refused retries only the sign-in" */
    it("registers once and retries the sign-in with a fresh token", async () => {
      renderWithDesignSystem(
        <SignUpCredentialForm
          email="sam@acme.test"
          addressProof="proof"
          addressConfirmed={false}
          callbackUrl="/"
          onUseDifferentEmail={() => undefined}
        />,
      );
      const [password] = document.querySelectorAll('input[type="password"]');
      await userEvent.type(password!, "a-Strong-password-1");
      const [, confirm] = document.querySelectorAll('input[type="password"]');
      await userEvent.type(confirm!, "a-Strong-password-1");
      const createAccount = () =>
        userEvent.click(screen.getByRole("button", { name: /create account/i }));

      let finishRegistering: (value: unknown) => void = () => undefined;
      registerMock.mockReturnValueOnce(
        new Promise((resolve) => {
          finishRegistering = resolve;
        }),
      );
      await createAccount();
      await waitFor(() => {
        for (const field of document.querySelectorAll('input[type="password"]')) {
          expect(field).toHaveAttribute("readonly");
        }
      });
      finishRegistering({ ok: true });
      await waitFor(() => expect(sentTokens()).toHaveLength(1));
      emailSpy.mockResolvedValue({ data: { token: "session" }, error: null });
      await waitFor(() =>
        expect(screen.getByRole("button", { name: /create account/i })).toBeEnabled(),
      );
      for (const field of document.querySelectorAll('input[type="password"]')) {
        expect(field).toHaveAttribute("readonly");
      }
      await createAccount();

      await waitFor(() => expect(sentTokens()).toHaveLength(2));
      expect(registerMock).toHaveBeenCalledTimes(1);
      expect(sentTokens()[1]).toMatch(/^dummy-token-\d+$/);
      expect(sentTokens()[1]).not.toBe(sentTokens()[0]);
    });
  });
});
