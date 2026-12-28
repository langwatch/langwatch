import { IdentityResetLinkInvalidError } from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";
import { APIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

import type { BetterAuthHooksRepository } from "../../repositories/better-auth-hooks.repository.ts";
import { cannotResetPassword } from "./http.better-auth-hooks.channel.ts";

const logger = createLogger("langwatch:better-auth:password-reset-session");

const RESET_PATH = "/reset-password";
const RESET_LINK_PREFIX = "reset-password:";

/** The adapter call {@link replaceLiveResetLink} makes: Better Auth's own storage. */
export type ResetLinkStorage = {
  deleteMany: (input: {
    model: "verification";
    where: { field: string; value: string; operator?: "eq" | "starts_with" }[];
  }) => Promise<number>;
};

/**
 * A reset link keeps its user id in the unique `token` column, so asking again while a link was
 * live failed on that key. The newer request replaces the live link: the fresh mail is the one
 * that works. Runs before Better Auth writes the new link.
 */
export async function replaceLiveResetLink({
  verification,
  storage,
}: {
  verification: { identifier?: unknown; value?: unknown };
  storage: ResetLinkStorage | undefined;
}): Promise<void> {
  const { identifier, value } = verification;
  if (typeof identifier !== "string" || !identifier.startsWith(RESET_LINK_PREFIX)) return;
  if (typeof value !== "string" || !storage) return;
  await storage.deleteMany({
    model: "verification",
    where: [
      { field: "value", value },
      { field: "identifier", value: RESET_LINK_PREFIX, operator: "starts_with" },
    ],
  });
}

export async function beforeResetLinkCreate({
  verification,
  repo,
  storage,
}: {
  verification: { identifier: string; value: string };
  repo: BetterAuthHooksRepository;
  storage: ResetLinkStorage | undefined;
}): Promise<false | void> {
  if (!verification.identifier.startsWith(RESET_LINK_PREFIX)) return;
  if (await cannotResetPassword({ repo, userId: verification.value })) return false;
  await replaceLiveResetLink({ verification, storage });
}

/** The fields of Better Auth's before-hook context {@link refuseDeactivatedAccountReset} reads. */
type ResetRequestContext = {
  path?: string;
  body?: unknown;
  query?: unknown;
  context: {
    internalAdapter: {
      findVerificationValue: (identifier: string) => Promise<{ value: string } | null>;
    };
  };
};

export function findResetLink({
  adapter,
  token,
}: {
  adapter: ResetRequestContext["context"]["internalAdapter"];
  token: string;
}): Promise<{ value: string } | null> {
  return adapter.findVerificationValue(`${RESET_LINK_PREFIX}${token}`);
}

/**
 * A deactivated account's reset link spends like an invalid one, so a link mailed before the
 * deactivation sets no password and opens no session. Runs before Better Auth reads the link.
 */
export async function refuseDeactivatedAccountReset({
  ctx,
  repo,
}: {
  ctx: ResetRequestContext;
  repo: BetterAuthHooksRepository;
}): Promise<void> {
  if (ctx.path !== RESET_PATH) return;
  const token =
    resetToken.safeParse(ctx.body).data?.token || resetToken.safeParse(ctx.query).data?.token;
  if (!token) return;
  const link = await findResetLink({ adapter: ctx.context.internalAdapter, token });
  if (!link || !(await cannotResetPassword({ repo, userId: link.value }))) return;
  logger.warn({ userId: link.value }, "Refused a password reset for an unavailable account");
  throw new IdentityResetLinkInvalidError("Invalid reset token");
}

const resetToken = z.object({ token: z.string() });

/** The fields of Better Auth's after-hook context this reads. */
export type PasswordResetEndpointContext = {
  path?: string;
  request?: Request;
  context: {
    returned?: unknown;
    internalAdapter: {
      findUserById: (id: string) => Promise<unknown>;
      createSession: (userId: string) => Promise<unknown>;
    };
  };
};

/**
 * Signs somebody in with the password they just set (D13). `onPasswordReset` knows who, the
 * after-hook can set the cookie, so the request carries the user between them. An account
 * holding a second factor gets no session here; it signs in and is challenged.
 */
export class PasswordResetSessionChannel {
  static create(): PasswordResetSessionChannel {
    return new PasswordResetSessionChannel();
  }

  private readonly resetBy = new WeakMap<Request, string>();

  private constructor() {}

  recordPasswordReset({ userId, request }: { userId: string; request: Request | undefined }): void {
    if (request) this.resetBy.set(request, userId);
  }

  async signInAfterPasswordReset(ctx: PasswordResetEndpointContext): Promise<void> {
    if (ctx.path !== RESET_PATH || !ctx.request) return;
    if (ctx.context.returned instanceof APIError) return;
    const userId = this.resetBy.get(ctx.request);
    if (!userId) return;
    this.resetBy.delete(ctx.request);

    try {
      const adapter = ctx.context.internalAdapter;
      const user = await adapter.findUserById(userId);
      if (!user || holdsSecondFactor(user)) return;
      const session = await adapter.createSession(userId);
      if (!session) return;
      await setSessionCookie(ctx as never, { session, user } as never);
    } catch (error) {
      logger.warn(
        { error, userId },
        "the password was reset but no session could be opened for it; the screen offers the log-in instead",
      );
    }
  }
}

function holdsSecondFactor(user: unknown): boolean {
  return (
    typeof user === "object" &&
    user !== null &&
    (user as { twoFactorEnabled?: unknown }).twoFactorEnabled === true
  );
}
