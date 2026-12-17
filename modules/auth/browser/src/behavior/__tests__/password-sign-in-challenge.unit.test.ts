/**
 * @vitest-environment jsdom
 * A password sign-in carries the form's Turnstile token in the challenge header (ADR-211 v6).
 * @see modules/auth/specs/turnstile-password-sign-in.feature
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { emailSpy } = vi.hoisted(() => ({ emailSpy: vi.fn() }));

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    useSession: () => ({ data: null, isPending: false, refetch: vi.fn() }),
    signIn: { email: emailSpy, social: vi.fn() },
    $fetch: () => Promise.resolve({ error: null, data: {} }),
  }),
}));

vi.mock("../browser-navigation.ts", () => ({
  hardNavigate: vi.fn(),
  replaceLocation: vi.fn(),
  reloadPage: vi.fn(),
}));

import { signIn } from "../auth-client.tsx";

const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

/** The challenge header each password sign-in carried, in order; undefined where none. */
const sentTokens = () =>
  emailSpy.mock.calls.map(
    ([body]) =>
      (body as { fetchOptions?: { headers?: Record<string, string> } }).fetchOptions?.headers?.[
        "x-turnstile-token"
      ],
  );

describe("signIn with a password", () => {
  beforeEach(() => {
    emailSpy.mockReset();
    emailSpy.mockResolvedValue({ data: { token: "session" }, error: null });
  });

  describe("when started with a challenge token, and then without one", () => {
    /** @scenario "The auth client sends a password sign-in's token in the challenge header" */
    it("sends the token in x-turnstile-token only on the first", async () => {
      await signIn("credentials", {
        email: "sam@acme.test",
        password: "a-password",
        redirect: false,
        challengeToken: DUMMY_TOKEN,
      });
      await signIn("credentials", {
        email: "sam@acme.test",
        password: "a-password",
        redirect: false,
      });

      expect(sentTokens()).toEqual([DUMMY_TOKEN, undefined]);
      expect(emailSpy.mock.calls[0]?.[0]).toMatchObject({
        email: "sam@acme.test",
        password: "a-password",
      });
    });
  });
});
