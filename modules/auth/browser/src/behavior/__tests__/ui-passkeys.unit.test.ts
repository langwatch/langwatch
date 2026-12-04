/**
 * The passkey ceremonies, and linking an additional sign-in method.
 * @vitest-environment jsdom
 * Spec: specs/identity/passkeys.feature
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { PASSKEY_ON_THIS_DEVICE_STORAGE_KEY } from "../../model/passkey-on-this-device.ts";
import {
  linkUiSignInMethod,
  listUiPasskeys,
  readPasskeyOutcome,
  registerUiPasskey,
  removeUiPasskey,
  renameUiPasskey,
  signInAgainAndReturn,
} from "../ui-passkeys";

type Answer = { data?: unknown; error?: { status?: number } | null } | undefined;

function client(answer: Answer | (() => never), list: Answer = { data: [] }) {
  const call = () => (typeof answer === "function" ? answer() : Promise.resolve(answer));
  return {
    passkey: {
      listUserPasskeys: () => Promise.resolve(list as { data?: unknown }),
      addPasskey: vi.fn(call),
      deletePasskey: vi.fn(call),
      updatePasskey: vi.fn(call),
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("given a ceremony result", () => {
  describe("when there was no error", () => {
    /** @scenario Registering a passkey from settings adds a way in */
    it("reads as done", () => {
      expect(readPasskeyOutcome({})).toEqual({ ok: true });
      expect(readPasskeyOutcome({ error: null })).toEqual({ ok: true });
      expect(readPasskeyOutcome(void 0)).toEqual({ ok: true });
    });
  });

  describe("when the error carries a zero status", () => {
    /**
     * THE READING THIS MODULE EXISTS FOR. There was no response because there
     * was no request: the person opened the operating system's dialog, looked
     * at it and closed it.
     */
    /** @scenario A dismissed device prompt is not reported as a failure */
    /** @scenario Cancelling the device prompt is not a dead end */
    it("reads as a cancellation rather than a failure", () => {
      expect(readPasskeyOutcome({ error: { status: 0 } })).toEqual({
        ok: false,
        cancelled: true,
      });
    });
  });

  describe("when the error carries a real status", () => {
    /** @scenario A ceremony the device could not run says so */
    it("reads as a failure", () => {
      expect(readPasskeyOutcome({ error: { status: 400 } })).toEqual({
        ok: false,
        cancelled: false,
      });
      expect(readPasskeyOutcome({ error: {} })).toEqual({ ok: false, cancelled: false });
    });
  });
});

describe("given a passkey registered in this browser", () => {
  /** @scenario "A passkey that works here is remembered without naming anybody" */
  it("remembers that this browser has a passkey, and a refusal does not", async () => {
    window.localStorage.clear();
    await registerUiPasskey(client({ error: { status: 400 } }));
    expect(window.localStorage.getItem(PASSKEY_ON_THIS_DEVICE_STORAGE_KEY)).toBeNull();

    await registerUiPasskey(client({ data: { id: "passkey_1" } }));
    expect(window.localStorage.getItem(PASSKEY_ON_THIS_DEVICE_STORAGE_KEY)).toBe("1");
  });
});

describe("given a device that cannot run the ceremony at all", () => {
  describe("when the client throws", () => {
    /**
     * A throw is never a cancellation: no authenticator, an insecure context or
     * a browser without WebAuthn are none of them a decision the person made,
     * so the reader is told rather than left with a button that did nothing.
     */
    /** @scenario A ceremony the device could not run says so */
    it("reads as a failure and not as a dismissal", async () => {
      const throwing = client(() => {
        throw new Error("no authenticator");
      });

      await expect(registerUiPasskey(throwing)).resolves.toEqual({
        ok: false,
        cancelled: false,
      });
      await expect(removeUiPasskey({ id: "p1" }, throwing)).resolves.toEqual({
        ok: false,
        cancelled: false,
      });
      await expect(renameUiPasskey({ id: "p1", name: "Laptop" }, throwing)).resolves.toEqual({
        ok: false,
        cancelled: false,
      });
    });
  });
});

describe("given the passkeys an account holds", () => {
  describe("when the list is read", () => {
    /** @scenario A passkey is named, and the name can be changed */
    it("hands back the rows", async () => {
      const rows = [{ id: "p1", name: "Laptop", createdAt: "2026-01-01T00:00:00.000Z" }];

      await expect(listUiPasskeys(client({}, { data: rows }))).resolves.toEqual(rows);
    });

    /** @scenario A passkey is named, and the name can be changed */
    it("answers an empty list when the endpoint answered with no array", async () => {
      await expect(listUiPasskeys(client({}, { data: null }))).resolves.toEqual([]);
      await expect(listUiPasskeys(client({}, void 0))).resolves.toEqual([]);
    });
  });
});

describe("given a rename and a removal", () => {
  describe("when they are sent", () => {
    /** @scenario A passkey is named, and the name can be changed */
    it("names the passkey the reader picked", async () => {
      const passkeys = client({});

      await renameUiPasskey({ id: "p1", name: "Work laptop" }, passkeys);
      await removeUiPasskey({ id: "p2" }, passkeys);

      expect(passkeys.passkey.updatePasskey).toHaveBeenCalledWith({
        id: "p1",
        name: "Work laptop",
      });
      expect(passkeys.passkey.deletePasskey).toHaveBeenCalledWith({ id: "p2" });
    });
  });
});

describe("given a reader linking an additional sign-in method", () => {
  function stubFetch(response: Partial<Response> & { json?: () => Promise<unknown> }) {
    const calls: [string, RequestInit | undefined][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        calls.push([url, init]);
        return Promise.resolve(response as Response);
      }),
    );
    return calls;
  }

  /** `init.body` is always a JSON string here; narrow it before parsing. */
  function jsonBody(init: RequestInit | undefined): unknown {
    return typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  }

  describe("when the provider is one the product names differently", () => {
    /**
     * `azure-ad` is what `NEXTAUTH_PROVIDER` is set to; `microsoft` is what
     * better-auth's social plugin registers. The mapping belongs on this side
     * of the seam — a screen that knew about it would be encoding a library's
     * naming.
     */
    /** @scenario Linking an additional sign-in method goes through the account-linking route */
    it("sends better-auth's own provider id", async () => {
      const calls = stubFetch({ ok: true, json: () => Promise.resolve({ redirect: false }) });

      await linkUiSignInMethod("azure-ad", { callbackUrl: "/settings/authentication" });

      expect(calls[0]?.[0]).toBe("/api/auth/link-social");
      expect(jsonBody(calls[0]?.[1])).toEqual({
        provider: "microsoft",
        callbackURL: "/settings/authentication",
      });
    });

    /** @scenario Linking an additional sign-in method goes through the account-linking route */
    it("leaves every other provider id alone", async () => {
      const calls = stubFetch({ ok: true, json: () => Promise.resolve({ redirect: false }) });

      await linkUiSignInMethod("github", { callbackUrl: "/settings/authentication" });

      expect((jsonBody(calls[0]?.[1]) as { provider: string }).provider).toBe("github");
    });

    /**
     * `/link-social` rather than a sign-in is the whole point: better-auth
     * enforces same-email matching on it, so linking cannot become the "sign in
     * while already signed in and silently switch accounts" regression.
     */
    /** @scenario Linking an additional sign-in method goes through the account-linking route */
    it("sends the session cookie, because linking is done as the signed-in reader", async () => {
      const calls = stubFetch({ ok: true, json: () => Promise.resolve({ redirect: false }) });

      await linkUiSignInMethod("github", { callbackUrl: "/settings/authentication" });

      expect(calls[0]?.[1]?.credentials).toBe("include");
    });
  });

  describe("when the provider refuses", () => {
    /** Better Auth's error body, as the account-linking endpoint answers a refusal. */
    const refusal = (body: string) => stubFetch({ ok: false, text: () => Promise.resolve(body) });
    const link = () => linkUiSignInMethod("github", { callbackUrl: "/settings/authentication" });

    /** @scenario Linking an additional sign-in method goes through the account-linking route */
    it("hands back the reason rather than throwing", async () => {
      refusal('{"code":"SOCIAL_ACCOUNT_ALREADY_LINKED","message":"Social account already linked"}');

      await expect(link()).resolves.toEqual({ ok: false, reason: expect.any(String) });
    });

    /** @scenario "A refused link says why in plain words, never the server's raw answer" */
    it("explains PROVIDER_NOT_FOUND in a plain sentence", async () => {
      refusal(
        JSON.stringify({ code: "PROVIDER_NOT_FOUND", message: "Account not linked - raw text" }),
      );

      await expect(link()).resolves.toEqual({
        ok: false,
        reason: "This sign-in method is not available here.",
      });
    });

    /** @scenario "A refused link says why in plain words, never the server's raw answer" */
    it.each([
      ['{"code":"SOMETHING_NEW","message":"Internal: adapter refused"}'],
      ['{"message":"Internal: adapter refused"}'],
      ['{"code":"constructor"}'],
      ["<html>502 Bad Gateway</html>"],
      [""],
    ])("answers %j with the generic sentence, never the raw text", async (body) => {
      refusal(body);

      await expect(link()).resolves.toEqual({
        ok: false,
        reason: "We could not connect this sign-in method. Try again in a moment.",
      });
    });

    /** @scenario "A refused link says why in plain words, never the server's raw answer" */
    it("answers a body that cannot be read with the generic sentence", async () => {
      stubFetch({ ok: false, text: () => Promise.reject(new TypeError("body used")) });

      await expect(link()).resolves.toEqual({
        ok: false,
        reason: "We could not connect this sign-in method. Try again in a moment.",
      });
    });
  });
});

describe("given a passkey change refused because the sign-in is not recent", () => {
  const reauthenticationRequired = {
    error: { status: 403, code: "identity_reauthentication_required", httpStatus: 403 },
  };

  /** @scenario "A passkey change refused for an old sign-in sends the person to sign in and back" */
  it("leaves for sign-in instead of reporting a failure, for add, remove and rename", async () => {
    const trips: string[] = [];
    const signInAgain = async () => {
      trips.push("sign in again");
    };

    await expect(registerUiPasskey(client(reauthenticationRequired), signInAgain)).resolves.toEqual(
      { ok: false, cancelled: false, signingInAgain: true },
    );
    await expect(
      removeUiPasskey({ id: "pk_1" }, client(reauthenticationRequired), signInAgain),
    ).resolves.toEqual({ ok: false, cancelled: false, signingInAgain: true });
    await expect(
      renameUiPasskey(
        { id: "pk_1", name: "Laptop" },
        client(reauthenticationRequired),
        signInAgain,
      ),
    ).resolves.toEqual({ ok: false, cancelled: false, signingInAgain: true });
    expect(trips).toHaveLength(3);
  });

  /** @scenario "A passkey change refused for an old sign-in sends the person to sign in and back" */
  it("keeps any other refusal a plain failure, without leaving", async () => {
    const trips: string[] = [];

    await expect(
      removeUiPasskey({ id: "pk_1" }, client({ error: { status: 401 } }), async () => {
        trips.push("sign in again");
      }),
    ).resolves.toEqual({ ok: false, cancelled: false });
    expect(trips).toEqual([]);
  });

  /** @scenario "A passkey change refused for an old sign-in sends the person to sign in and back" */
  it("signs out, then opens sign-in with the way back to the same page", async () => {
    window.history.replaceState(null, "", "/settings/security?tab=keys#passkeys");
    const order: string[] = [];

    await signInAgainAndReturn({
      signOutHere: async () => {
        order.push("signed out");
      },
      leave: (url) => {
        order.push(url);
      },
    });

    expect(order).toEqual([
      "signed out",
      `/auth/signin?callbackUrl=${encodeURIComponent("/settings/security?tab=keys#passkeys")}` +
        "&reason=identity_reauthentication_required",
    ]);
  });

  it("goes through the logout route when signing out here fails", async () => {
    const left: string[] = [];

    await signInAgainAndReturn({
      signOutHere: async () => {
        throw new Error("Logout failed");
      },
      leave: (url) => {
        left.push(url);
      },
    });

    expect(left).toEqual(["/api/auth/logout"]);
  });
});
