import type { AuthzApi } from "@langwatch/authz-contract";
/**
 * The Codex sign-in is bound to its starter (ADR-002): the app over memory stores and a
 * scripted issuer. Spec: specs/model-providers/codex-account-provider.feature
 */
import { CodexAuthError } from "@langwatch/model-provider-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodexAccountService } from "../../features/codex/services/codex-account.service.ts";
import { createModelProviderTestApp } from "./model-provider.fixture.ts";

const PROJECT = "project-1";
const STARTER = { id: "user-starter" };
const TEAMMATE = { id: "user-teammate" };
const SCOPES = [{ scopeType: "PROJECT" as const, scopeId: PROJECT }];
const OTHER_PROJECT = "project-2";

function idToken(claims: Record<string, unknown>): string {
  const part = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  return `${part({ alg: "none" })}.${part(claims)}.sig`;
}

/** An issuer whose next approval is by `approverEmail`; `approved: false` answers pending. */
function scriptedIssuer(input: {
  approverEmail: string;
  approved?: boolean;
  approverEmailVerified?: boolean;
  plans?: readonly string[];
}) {
  const calls: string[] = [];
  let codes = 0;
  let exchanges = 0;
  /** Runs while the issuer is answering the token exchange, before it answers. */
  const hooks: { duringExchange?: () => unknown } = {};
  const fetchImpl = (async (url: unknown) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    if (path === "/api/accounts/deviceauth/usercode") {
      codes += 1;

      return Response.json({ device_auth_id: `dev-${codes}`, user_code: `CODE-${codes}` });
    }
    if (path === "/api/accounts/deviceauth/token") {
      if (input.approved === false) return new Response("{}", { status: 403 });

      return Response.json({ authorization_code: "auth-code", code_verifier: "verifier" });
    }
    if (path === "/oauth/token") {
      exchanges += 1;
      await hooks.duringExchange?.();

      return Response.json({
        access_token: "approver-access-token",
        refresh_token: "approver-refresh-token",
        id_token: idToken({
          email: input.approverEmail,
          email_verified: input.approverEmailVerified ?? true,
          "https://api.openai.com/auth": {
            chatgpt_account_id: "acct-approver",
            chatgpt_plan_type: input.plans?.[exchanges - 1] ?? "pro",
          },
        }),
      });
    }
    throw new Error(`unscripted issuer path ${path}`);
  }) as typeof fetch;

  const polls = () => calls.filter((p) => p === "/api/accounts/deviceauth/token").length;

  return { fetchImpl, calls, polls, hooks };
}

function profile(input: { id: string; email: string; emailVerified?: boolean }): UserProfile {
  return {
    id: input.id,
    name: null,
    email: input.email,
    emailVerified: input.emailVerified ?? true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    lastLoginAt: null,
    deactivatedAt: null,
  };
}

function appWith(input: {
  approverEmail: string;
  approved?: boolean;
  approverEmailVerified?: boolean;
  starterVerified?: boolean;
  installHasEmail?: boolean;
  plans?: readonly string[];
  /** Runs before each read of the starter (1-based): pauses a completion after its spend. */
  beforeStarterRead?: (read: number) => Promise<void>;
}) {
  const issuer = scriptedIssuer(input);
  let starterReads = 0;
  const users = createApiFixture<UserApi>({
    findById: async ({ id }: { id: string }) => {
      starterReads += 1;
      await input.beforeStarterRead?.(starterReads);

      return profile({
        id,
        email: id === STARTER.id ? "starter@acme.test" : "teammate@acme.test",
        emailVerified: input.starterVerified ?? true,
      });
    },
  });
  const app = createModelProviderTestApp({
    infrastructure: {
      codexAccounts: CodexAccountService.create({
        fetchImpl: issuer.fetchImpl,
        issuer: "https://issuer.test",
      }),
    },
    dependencies: {
      users,
      notifications: createApiFixture<NotificationService>({
        getMailDelivery: async () => ({
          ...(input.installHasEmail === false ? {} : { provider: "smtp" }),
          smtpConfigured: input.installHasEmail !== false,
          smtpSendsCredentials: false,
          misconfigured: false,
        }),
      }),
      permissions: createApiFixture<AuthzApi>({
        hasProjectPermission: async () => true,
        passesOwnerOnlyRule: async () => true,
        getStanding: async () => ({ person: true, organization: true }),
        getDecision: async () => ({ permitted: true, organizationRole: null }),
      }),
    },
  });

  return { app, issuer };
}

async function failureKind(attempt: Promise<unknown>): Promise<string> {
  const error = await attempt.then(
    () => void 0,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CodexAuthError);

  return (error as CodexAuthError).kind;
}

describe("the Codex sign-in, bound to its starter", () => {
  describe("when a different OpenAI account approves the code", () => {
    /** @scenario "A code approved by a different OpenAI account stores nothing" */
    it("stores nothing and says nothing about the approver", async () => {
      const { app } = appWith({ approverEmail: "someone-else@elsewhere.test" });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);

      const error = await app
        .completeCodexDeviceSignIn(
          { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device },
          STARTER,
        )
        .then(
          () => void 0,
          (thrown: unknown) => thrown,
        );

      expect(error).toBeInstanceOf(CodexAuthError);
      const refusal = error as CodexAuthError;
      expect(refusal.kind).toBe("account_mismatch");
      const everythingSaid = JSON.stringify({
        message: refusal.message,
        meta: refusal.meta,
        cause: String(refusal.cause),
        own: Object.getOwnPropertyNames(refusal).map((name) => String(Reflect.get(refusal, name))),
      });
      expect(everythingSaid).not.toContain("someone-else");
      expect(everythingSaid).not.toContain("elsewhere.test");
      expect(everythingSaid).not.toContain("acct-approver");
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: false,
      });
    });
  });

  describe("when the starter's LangWatch email is not confirmed", () => {
    /** @scenario "An unconfirmed LangWatch email cannot connect a ChatGPT account" */
    it("stores nothing even when the emails are equal", async () => {
      const { app } = appWith({ approverEmail: "starter@acme.test", starterVerified: false });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);

      const kind = await failureKind(
        app.completeCodexDeviceSignIn(
          { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device },
          STARTER,
        ),
      );

      expect(kind).toBe("email_unconfirmed");
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: false,
      });
    });

    /** @scenario "An install without email connects the starter's own ChatGPT account" */
    it("connects on an install with no email to confirm it with", async () => {
      const { app } = appWith({
        approverEmail: "starter@acme.test",
        starterVerified: false,
        installHasEmail: false,
      });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);

      const completion = await app.completeCodexDeviceSignIn(
        { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device },
        STARTER,
      );

      expect(completion.status).toBe("complete");
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: true,
      });
    });
  });

  describe("when the issuer says the approving account's email is not verified", () => {
    /** @scenario "An approving account whose email OpenAI has not verified cannot connect" */
    it("stores nothing even when the emails are equal", async () => {
      const { app } = appWith({ approverEmail: "starter@acme.test", approverEmailVerified: false });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);

      const kind = await failureKind(
        app.completeCodexDeviceSignIn(
          { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device },
          STARTER,
        ),
      );

      expect(kind).toBe("account_mismatch");
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: false,
      });
    });
  });

  describe("when a refused code is polled again", () => {
    /** @scenario "A refused sign-in code cannot be retried" */
    it("answers expired without asking the issuer", async () => {
      const { app, issuer } = appWith({ approverEmail: "someone-else@elsewhere.test" });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      const poll = { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device };
      await failureKind(app.completeCodexDeviceSignIn(poll, STARTER));

      const kind = await failureKind(app.completeCodexDeviceSignIn(poll, STARTER));

      expect(kind).toBe("sign_in_expired");
      expect(issuer.polls()).toBe(1);
    });
  });

  describe("when the starter's own OpenAI account approves the code", () => {
    /** @scenario "A code approved by my own OpenAI account connects" */
    it("stores the provider and names the account", async () => {
      const { app } = appWith({ approverEmail: "Starter@ACME.test" });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);

      const completion = await app.completeCodexDeviceSignIn(
        { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device },
        STARTER,
      );

      expect(completion).toMatchObject({
        status: "complete",
        email: "Starter@ACME.test",
        plan: "pro",
      });
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: true,
      });
    });

    /** @scenario "A sign-in code finishes only once" */
    it("refuses the same code a second time, so it is spent once", async () => {
      const { app, issuer } = appWith({ approverEmail: "starter@acme.test" });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      const poll = { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device };
      await app.completeCodexDeviceSignIn(poll, STARTER);
      const pollsAfterFirst = issuer.polls();

      const kind = await failureKind(app.completeCodexDeviceSignIn(poll, STARTER));

      expect(kind).toBe("sign_in_expired");
      expect(issuer.polls()).toBe(pollsAfterFirst);
    });
  });

  describe("when someone other than the starter polls", () => {
    /** @scenario "Only the person who started the sign-in can finish it" */
    it("refuses as expired without asking the issuer", async () => {
      const { app, issuer } = appWith({ approverEmail: "teammate@acme.test" });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);

      const kind = await failureKind(
        app.completeCodexDeviceSignIn(
          { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device },
          TEAMMATE,
        ),
      );

      expect(kind).toBe("sign_in_expired");
      expect(issuer.polls()).toBe(0);
    });
  });

  describe("when a second sign-in is started for the project", () => {
    /** @scenario "A project has one live sign-in code at a time" */
    it("accepts only the newest code", async () => {
      const { app, issuer } = appWith({ approverEmail: "starter@acme.test" });
      const first = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      const second = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);

      const kind = await failureKind(
        app.completeCodexDeviceSignIn(
          { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...first },
          STARTER,
        ),
      );
      const completion = await app.completeCodexDeviceSignIn(
        { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...second },
        STARTER,
      );

      expect(kind).toBe("sign_in_expired");
      expect(completion.status).toBe("complete");
      expect(issuer.polls()).toBe(1);
    });
  });

  describe("when an older completion resumes after a newer sign-in connected", () => {
    /** @scenario "A newer sign-in is never overwritten by an older one" */
    it("keeps the newer connection", async () => {
      let resumeOlder = () => {};
      let olderPaused = () => {};
      const paused = new Promise<void>((resolve) => {
        olderPaused = resolve;
      });
      const { app } = appWith({
        approverEmail: "starter@acme.test",
        plans: ["existing", "older", "newer"],
        beforeStarterRead: (read) =>
          read === 2
            ? new Promise<void>((resolve) => {
                resumeOlder = resolve;
                olderPaused();
              })
            : Promise.resolve(),
      });
      const poll = { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false };
      const existing = await app.completeCodexDeviceSignIn(
        { ...poll, ...(await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER)) },
        STARTER,
      );
      if (existing.status !== "complete") throw new Error("the first sign-in did not connect");
      const reauth = { ...poll, modelProviderId: existing.providerId };

      const older = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      const olderDone = app
        .completeCodexDeviceSignIn({ ...reauth, ...older }, STARTER)
        .catch((error: unknown) => error);
      await paused;
      const newer = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      let newerCompletion = await app.completeCodexDeviceSignIn({ ...reauth, ...newer }, STARTER);
      resumeOlder();
      await olderDone;
      if (newerCompletion.status === "pending") {
        newerCompletion = await app.completeCodexDeviceSignIn({ ...reauth, ...newer }, STARTER);
      }

      expect(newerCompletion).toMatchObject({ status: "complete", plan: "newer" });
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: true,
        plan: "newer",
      });
    });
  });

  describe("when the completion claim lapses while the issuer answers", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A completion that lost its claim stores nothing" */
    it("refuses as expired and stores nothing", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { app, issuer } = appWith({ approverEmail: "starter@acme.test" });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      issuer.hooks.duringExchange = () => {
        vi.setSystemTime(Date.now() + 61_000);
      };

      const kind = await failureKind(
        app.completeCodexDeviceSignIn(
          { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device },
          STARTER,
        ),
      );

      expect(kind).toBe("sign_in_expired");
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: false,
      });
    });
  });

  describe("when a newer start replaces the code while the issuer answers", () => {
    /** @scenario "A code replaced while the issuer answers stores nothing" */
    it("refuses the older spend as expired and stores nothing", async () => {
      const { app, issuer } = appWith({ approverEmail: "starter@acme.test" });
      const older = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      issuer.hooks.duringExchange = async () => {
        issuer.hooks.duringExchange = undefined;
        await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      };

      const kind = await failureKind(
        app.completeCodexDeviceSignIn(
          { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...older },
          STARTER,
        ),
      );

      expect(kind).toBe("sign_in_expired");
      await expect(app.getCodexStatus({ projectId: PROJECT })).resolves.toMatchObject({
        connected: false,
      });
    });
  });

  describe("when the starter starts past the window", () => {
    /** @scenario "Starting a sign-in is rate limited per person and project" */
    it("refuses the extra start before the issuer is asked", async () => {
      const { app, issuer } = appWith({ approverEmail: "starter@acme.test" });
      for (let round = 0; round < 10; round += 1) {
        await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      }

      const kind = await failureKind(app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER));

      expect(kind).toBe("rate_limited");
      expect(issuer.calls.filter((path) => path.endsWith("/usercode"))).toHaveLength(10);
    });

    /** @scenario "Starting a sign-in is rate limited per person and project" */
    it("still lets a teammate in the project and the starter in another project start", async () => {
      const { app } = appWith({ approverEmail: "starter@acme.test" });
      for (let round = 0; round < 10; round += 1) {
        await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      }
      await failureKind(app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER));

      const teammate = await app.startCodexDeviceSignIn({ projectId: PROJECT }, TEAMMATE);
      const elsewhere = await app.startCodexDeviceSignIn({ projectId: OTHER_PROJECT }, STARTER);

      expect(teammate.userCode).toBe("CODE-11");
      expect(elsewhere.userCode).toBe("CODE-12");
    });
  });

  describe("when the starter polls past the window", () => {
    /** @scenario "Polling a sign-in is rate limited per person and project" */
    it("refuses the extra poll before the issuer is asked", async () => {
      const { app, issuer } = appWith({ approverEmail: "starter@acme.test", approved: false });
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      const poll = { projectId: PROJECT, scopes: SCOPES, setAsCodingDefaults: false, ...device };
      const answers: string[] = [];
      for (let round = 0; round < 30; round += 1) {
        const answer = await app.completeCodexDeviceSignIn(poll, STARTER);
        answers.push(answer.status);
      }

      const kind = await failureKind(app.completeCodexDeviceSignIn(poll, STARTER));

      expect(answers.every((status) => status === "pending")).toBe(true);
      expect(kind).toBe("rate_limited");
      expect(issuer.polls()).toBe(30);
    });

    /** @scenario "Polling a sign-in is rate limited per person and project" */
    it("still lets a teammate in the project and the starter in another project poll", async () => {
      const { app } = appWith({ approverEmail: "starter@acme.test", approved: false });
      const poll = { scopes: SCOPES, setAsCodingDefaults: false };
      const device = await app.startCodexDeviceSignIn({ projectId: PROJECT }, STARTER);
      for (let round = 0; round < 30; round += 1) {
        await app.completeCodexDeviceSignIn({ ...poll, projectId: PROJECT, ...device }, STARTER);
      }
      await failureKind(
        app.completeCodexDeviceSignIn({ ...poll, projectId: PROJECT, ...device }, STARTER),
      );

      const teammateDevice = await app.startCodexDeviceSignIn({ projectId: PROJECT }, TEAMMATE);
      const teammate = await app.completeCodexDeviceSignIn(
        { ...poll, projectId: PROJECT, ...teammateDevice },
        TEAMMATE,
      );
      const elsewhereDevice = await app.startCodexDeviceSignIn(
        { projectId: OTHER_PROJECT },
        STARTER,
      );
      const elsewhere = await app.completeCodexDeviceSignIn(
        { ...poll, projectId: OTHER_PROJECT, ...elsewhereDevice },
        STARTER,
      );

      expect(teammate.status).toBe("pending");
      expect(elsewhere.status).toBe("pending");
    });
  });
});
