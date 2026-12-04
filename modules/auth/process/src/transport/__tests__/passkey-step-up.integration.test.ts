/**
 * @vitest-environment node
 * @see modules/auth/specs/recent-sign-in.feature
 * The process's real Better Auth transport, passkey plugin and step-up over one in-memory store:
 * a signed-in passkey change needs a session opened within the recent sign-in window, and the
 * owner is emailed after a passkey is added or removed.
 */
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";

import { NO_SESSION_CLAIMS, type SsoMigrationCallbackApi } from "@langwatch/identity-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { hash } from "bcrypt";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it } from "vitest";

import type { PasskeyStepUp } from "../../channels/http/http.passkey-step-up.channel.ts";
import { MemoryPasskeyChangeMailChannel } from "../../channels/memory/memory.passkey-change-mail.channel.ts";
import { MemoryAuthSessionRepository } from "../../repositories/memory/memory.auth-session.repository.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { MemoryBetterAuthHooksRepository } from "../../repositories/memory/memory.better-auth-hooks.repository.ts";
import { MemoryPasskeyRepository } from "../../repositories/memory/memory.passkey.repository.ts";
import { providerAccountIssuer } from "../../rules/provider-account-issuer.rules.ts";
import { RECENT_SIGN_IN_MS } from "../../rules/recent-sign-in.rules.ts";
import { PasskeyChangeNoticeService } from "../../services/passkey-change-notice.service.ts";
import { RecentSignInService } from "../../services/recent-sign-in.service.ts";
import { betterAuthTransportFor } from "./better-auth-transport.test-helpers.ts";

const BASE_URL = "https://app.langwatch.test";
const RP_ID = "app.langwatch.test";
const EMAIL = "holder@company.test";
const PASSWORD = "the-password-1";

/** A "none" attestation from a P-256 key held in the test, as a browser would hand it back. */
function attestationFor({ challenge }: { challenge: string }) {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x ?? "", "base64url")],
      [-3, Buffer.from(jwk.y ?? "", "base64url")],
    ]),
  );
  const credentialId = Buffer.from(randomUUID());
  const length = Buffer.alloc(2);
  length.writeUInt16BE(credentialId.length);
  const authData = Buffer.concat([
    createHash("sha256").update(RP_ID).digest(),
    Buffer.from([0x01 | 0x04 | 0x40]),
    Buffer.alloc(4),
    Buffer.alloc(16),
    length,
    credentialId,
    Buffer.from(cose),
  ]);
  const attestationObject = isoCBOR.encode(
    new Map<string, unknown>([
      ["fmt", "none"],
      ["attStmt", new Map()],
      ["authData", new Uint8Array(authData)],
    ]) as never,
  );
  const clientDataJSON = Buffer.from(
    JSON.stringify({ type: "webauthn.create", challenge, origin: BASE_URL, crossOrigin: false }),
  );
  return {
    id: credentialId.toString("base64url"),
    rawId: credentialId.toString("base64url"),
    type: "public-key",
    response: {
      clientDataJSON: clientDataJSON.toString("base64url"),
      attestationObject: Buffer.from(attestationObject).toString("base64url"),
      transports: ["internal"],
    },
    clientExtensionResults: {},
  };
}

async function holder({ signUpProof = false }: { signUpProof?: boolean } = {}) {
  const memory = MemoryAuthDatabase.create();
  const userId = `user-${randomUUID()}`;
  memory.db.User.push({
    id: userId,
    name: "Holder",
    email: EMAIL,
    emailVerified: true,
    lastLoginAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  memory.db.Account.push({
    id: `account-${randomUUID()}`,
    userId,
    providerAccountId: userId,
    provider: "credential",
    issuer: providerAccountIssuer({ connectionIssuer: undefined, provider: "credential" }),
    password: await hash(PASSWORD, 4),
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const mail = MemoryPasskeyChangeMailChannel.create();
  const recentSignIn = RecentSignInService.create({
    sessions: MemoryAuthSessionRepository.create({ memory }),
    now: nowInstant,
  });
  const notices = PasskeyChangeNoticeService.create({
    mail,
    users: createApiFixture<UserApi>({
      findById: async ({ id }) => (memory.db.User.find((user) => user.id === id) ?? null) as never,
    }),
    passkeys: MemoryPasskeyRepository.create({ memory }),
    publicBaseUrl: BASE_URL,
    logger: createTestLogger().logger,
  });
  const asked: string[] = [];
  const stepUp: PasskeyStepUp = {
    assertRecentSignIn: async (input) => {
      asked.push(input.userId);
      await recentSignIn.assert(input);
    },
    findPasskeys: (input) => notices.findPasskeys(input),
    notify: (input) => notices.notify(input),
  };

  const transport = betterAuthTransportFor(
    { passkeysEnabled: true },
    {
      storage: memoryAdapter(memory.db),
      database: MemoryBetterAuthHooksRepository.create({ memory }),
      passkeyStepUp: stepUp,
      users: {
        findByEmail: async () => null,
        createPasskeyUser: async () => ({ id: "new" }),
      } as never,
      signUpVerification: {
        completeVerification: async () => {
          throw new Error("not used");
        },
        validateAddressProof: async () => signUpProof,
        claimAddressProof: async () => signUpProof,
      },
      ssoMigration: createApiFixture<SsoMigrationCallbackApi>({
        decideAccountLink: async () => ({ kind: "not_migrating" }),
        authorizeAndRecordAuthentication: async () => ({ action: "continue" }),
      }),
      mintClaims: { claimsForMint: async () => NO_SESSION_CLAIMS },
    },
  );

  let cookies = new Map<string, string>();
  const keepCookies = (response: unknown) => {
    if (!(response instanceof Response)) return;
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
  };
  const send = async (path: string, init: { method: string; body?: unknown }) => {
    try {
      const response = await transport.handler(
        new Request(`${BASE_URL}/api/auth${path}`, {
          method: init.method,
          headers: {
            "content-type": "application/json",
            origin: BASE_URL,
            cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
          },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        }),
      );
      keepCookies(response);
      return response;
    } catch (error) {
      // The transport releases a handled refusal as a throw; the host answers it.
      return error;
    }
  };

  const signIn = async ({ minutesAgo }: { minutesAgo: number }) => {
    const signedIn = await send("/sign-in/email", {
      method: "POST",
      body: { email: EMAIL, password: PASSWORD },
    });
    expect(signedIn).toMatchObject({ status: 200 });
    const openedAt = new Date(Date.now() - minutesAgo * 60_000);
    memory.db.Session = memory.db.Session.map((row) => ({ ...row, createdAt: openedAt }));
  };
  const seedPasskey = (name: string | null) => {
    const id = `passkey-${randomUUID()}`;
    memory.db.passkey.push({
      id,
      name,
      userId,
      credentialID: randomUUID(),
      publicKey: "AQID",
      counter: 0,
      deviceType: "singleDevice",
      transports: "internal",
      backedUp: false,
      createdAt: new Date(),
    });
    return id;
  };
  const passkeysHeld = () => memory.db.passkey.filter((row) => row.userId === userId);
  const clearCookies = () => {
    cookies = new Map();
  };

  return { send, signIn, seedPasskey, passkeysHeld, mail, asked, clearCookies, memory };
}

const OLD = RECENT_SIGN_IN_MS / 60_000 + 5;
const FRESH = 1;

describe("a passkey change for a signed-in person", () => {
  describe("when the session began more than 10 minutes ago", () => {
    /** @scenario "Adding a passkey on an old session is refused" */
    it("refuses the registration options with identity_reauthentication_required", async () => {
      const { send, signIn, memory } = await holder();
      await signIn({ minutesAgo: OLD });
      const challengesBefore = memory.db.VerificationToken.length;

      const refused = await send("/passkey/generate-register-options", { method: "GET" });

      expect(refused).toMatchObject({
        code: "identity_reauthentication_required",
        httpStatus: 403,
      });
      expect(memory.db.VerificationToken.length).toBe(challengesBefore);
    });

    /** @scenario "The first passkey also needs a recent sign-in" */
    it("refuses finishing a registration though the person holds no passkey", async () => {
      const { send, signIn, passkeysHeld, mail } = await holder();
      await signIn({ minutesAgo: OLD });
      expect(passkeysHeld()).toEqual([]);

      const refused = await send("/passkey/verify-registration", {
        method: "POST",
        body: { response: attestationFor({ challenge: "anything" }) },
      });

      expect(refused).toMatchObject({ code: "identity_reauthentication_required" });
      expect(passkeysHeld()).toEqual([]);
      expect(mail.sent).toEqual([]);
    });

    /** @scenario "Removing a passkey on an old session is refused" */
    it("refuses removal and keeps the passkey", async () => {
      const { send, signIn, seedPasskey, passkeysHeld, mail } = await holder();
      const id = seedPasskey("Work laptop");
      await signIn({ minutesAgo: OLD });

      const refused = await send("/passkey/delete-passkey", { method: "POST", body: { id } });

      expect(refused).toMatchObject({ code: "identity_reauthentication_required" });
      expect(passkeysHeld().map((row) => row.id)).toEqual([id]);
      expect(mail.sent).toEqual([]);
    });

    /** @scenario "Renaming a passkey on an old session is refused" */
    it("refuses a rename and keeps the old name", async () => {
      const { send, signIn, seedPasskey, passkeysHeld } = await holder();
      const id = seedPasskey("Work laptop");
      await signIn({ minutesAgo: OLD });

      const refused = await send("/passkey/update-passkey", {
        method: "POST",
        body: { id, name: "Stolen" },
      });

      expect(refused).toMatchObject({ code: "identity_reauthentication_required" });
      expect(passkeysHeld().map((row) => row.name)).toEqual(["Work laptop"]);
    });
  });

  describe("when the session began within 10 minutes", () => {
    /** @scenario "Adding a passkey within 10 minutes of signing in is allowed" */
    /** @scenario "Adding a passkey emails the owner" */
    it("issues the challenge, registers the passkey and emails the owner", async () => {
      const { send, signIn, passkeysHeld, mail } = await holder();
      await signIn({ minutesAgo: FRESH });

      const options = await send("/passkey/generate-register-options", { method: "GET" });
      expect(options).toMatchObject({ status: 200 });
      const { challenge } = (await (options as Response).json()) as { challenge: string };

      const registered = await send("/passkey/verify-registration", {
        method: "POST",
        body: { response: attestationFor({ challenge }), name: "New laptop" },
      });

      expect(registered).toMatchObject({ status: 200 });
      expect(passkeysHeld()).toHaveLength(1);
      expect(mail.sent).toEqual([
        {
          email: EMAIL,
          change: "added",
          passkeyName: "New laptop",
          securityUrl: `${BASE_URL}/settings/security`,
        },
      ]);
    });

    /** @scenario "Removing a passkey within 10 minutes of signing in emails the owner" */
    it("removes the passkey and emails the owner with its name", async () => {
      const { send, signIn, seedPasskey, passkeysHeld, mail } = await holder();
      const id = seedPasskey("Work laptop");
      seedPasskey("Phone");
      await signIn({ minutesAgo: FRESH });

      const removed = await send("/passkey/delete-passkey", { method: "POST", body: { id } });

      expect(removed).toMatchObject({ status: 200 });
      expect(passkeysHeld().map((row) => row.name)).toEqual(["Phone"]);
      expect(mail.sent).toEqual([
        {
          email: EMAIL,
          change: "removed",
          passkeyName: "Work laptop",
          securityUrl: `${BASE_URL}/settings/security`,
        },
      ]);
    });
  });
});

describe("a passkey sign-up, which carries no session", () => {
  /** @scenario "Passkey sign-up without a session is not asked for a recent sign-in" */
  it("issues the challenge without asking for a recent sign-in or emailing anyone", async () => {
    const { send, asked, mail } = await holder({ signUpProof: true });
    const context = encodeURIComponent(
      JSON.stringify({ email: "newcomer@company.test", addressProof: "proof_1" }),
    );

    const options = await send(`/passkey/generate-register-options?context=${context}`, {
      method: "GET",
    });

    expect(options).toMatchObject({ status: 200 });
    expect(asked).toEqual([]);
    expect(mail.sent).toEqual([]);
  });
});
