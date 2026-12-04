/**
 * The server half of `auth.*`, the unauthenticated front door (D13,
 * ADR-117 §6). Every procedure is throttled and every answer is written to be
 * safe in front of whoever arrived, not whoever it was meant for.
 */
import { publicRoute } from "@langwatch/api/access";
import {
  browserSessionContext,
  callerAddressContext,
  defineMiddlewareContext,
  defineTrpcRouter,
  type TrpcHandlerActor,
  type TrpcRouterDeclaration,
} from "@langwatch/api/trpc";
import {
  AuthApi,
  authTrpc,
  type BlockedSignUpReason,
  FrontDoorRateLimitedError,
} from "@langwatch/auth-contract";
import type { UserCaller } from "@langwatch/user-contract";
import { z } from "zod";

import { blockedSignUpReasonOf, callerCountryOf } from "../rules/blocked-sign-up.rules.ts";
import { throttleAddressOf } from "../rules/throttle-address.rules.ts";

/**
 * The caller's own address, off the session the process authenticated.
 * `sendMyAddressConfirmation` mails it, so it may come from nowhere the
 * caller controls.
 */
export const callerEmailContext = defineMiddlewareContext("callerEmail", z.string().nullable());

/**
 * The headers this request arrived with, bound by auth's own install. The
 * procedures that read it hand better-auth the caller's own cookie, and sign-up reads
 * Cloudflare's country header for the blocked sign-up card.
 */
export const authRequestHeadersContext = defineMiddlewareContext(
  "authRequestHeaders",
  z
    .record(z.string(), z.union([z.string(), z.array(z.string())]).optional())
    .nullable()
    .transform((record): Headers => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(record ?? {})) {
        for (const one of typeof value === "string" ? [value] : (value ?? [])) {
          headers.append(name, one);
        }
      }
      return headers;
    }),
);

/** An hour: the window every counter on this surface spends its budget over. */
const HOUR_SECONDS = 60 * 60;

/**
 * Sign-up links every caller together may ask for in an hour. Far above real sign-ups, it caps
 * what a run from many addresses can make us mail. Spec: specs/auth/rate-limiting.feature
 */
export const SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS = 300;

const ANONYMOUS_ROUTING = publicRoute({
  reason:
    "answers where a signed-out visitor should sign in; org-level routing only, and the engine reads no user data at all",
});

const OWN_SIGN_UP = publicRoute({
  reason:
    "starts a signed-out visitor's own sign-up; no tenant scope exists before an account does",
});

const INVITE_CODE_IS_THE_AUTHORIZATION = publicRoute({
  reason:
    "reads the invitation the caller holds the code for; the code is the authorization, and the answer names no person and no address",
});

const FRESH_INVITE_REQUEST = publicRoute({
  reason:
    "asks the holder of an expired code's organization to send a new one; mints nothing, names nobody, and is throttled per code and per IP",
});

const PROOF_HOLDER_ENROLLMENT = publicRoute({
  reason: "returns enrollment methods only to a visitor holding this address's proof",
});

const OWN_SESSION_COOKIE = publicRoute({
  reason:
    "classifies the caller's OWN session cookie so an expired session can carry its address to the sign-in screen; takes no input, names nobody the caller is not already holding a token for, and mints nothing",
});

const OWN_ADDRESS_STATE =
  "reads the session user's own address confirmation state; no tenant scope is involved and no other account is reachable";

const SELF_OR_OPERATOR =
  "self-service for the named account; the application enforces self-or-operator itself, against the platform operator list rather than a tenant";

const OWN_ACCOUNT = "operates on the session user's own account, so no tenant scope applies";

const OWN_ADDRESS =
  "sends the session user's own address confirmation; no tenant scope is involved";

export const authTrpcTransport: TrpcRouterDeclaration<AuthApi, typeof authTrpc> = defineTrpcRouter(
  AuthApi,
  authTrpc,
)
  /** The methods a proven address may enrol. The proof is the authorization and is not spent. */
  .procedure("signUpEnrollment")
  .withAccess(PROOF_HOLDER_ENROLLMENT)
  .handle(({ app, input }) =>
    app.getSignUpEnrollment({ email: input.email, addressProof: input.addressProof }),
  )

  /**
   * Where this address signs in. A mutation, not a query: a per-address cache
   * entry is an account-existence oracle built out of network timing, and the
   * router itself cannot tell the two apart either (ADR-117 §2).
   */
  .procedure("route")
  .withMiddlewareContext(callerAddressContext)
  .withAccess(ANONYMOUS_ROUTING)
  .handle(async ({ app, input }, address) => {
    await spend({
      app,
      key: perCaller({ procedure: "route", address }),
      max: 200,
      refusal: "Too many sign-in attempts. Please try again later.",
    });

    return app.route({ identifier: input.identifier, breakGlass: input.breakGlass ?? false });
  })

  /**
   * Sends a sign-up address its confirmation link, before a method is chosen (ADR-117 §6).
   * An address that already has an account gets the same answer and a sign-in notice by mail.
   */
  .procedure("requestSignUpVerification")
  .withMiddlewareContext(callerAddressContext, authRequestHeadersContext)
  .withAccess(OWN_SIGN_UP)
  .handle(async ({ app, input }, address, headers) => {
    // The sign-in this sign-up ends in is refused on a foreign origin, so refuse before mailing.
    await app.assertSignUpOrigin({
      origin: headers.get("origin"),
      referer: headers.get("referer"),
    });
    const blocked = (reason: BlockedSignUpReason) =>
      app.announceBlockedSignUp({
        email: input.email,
        reason,
        country: callerCountryOf(headers.get("cf-ipcountry")),
      });
    await spend({
      app,
      key: perCaller({ procedure: "requestSignUpVerification", address }),
      max: 20,
      refusal: "Too many signup attempts. Please try again later.",
      onRefused: () => blocked("caller_rate_limited"),
    });
    await spend({
      app,
      key: "auth.requestSignUpVerification:all-callers",
      max: SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS,
      refusal: "Too many signup attempts. Please try again later.",
      onRefused: () => blocked("all_callers_rate_limited"),
    });

    try {
      return await app.requestNewAccountVerification({
        email: input.email,
        ...(input.callbackUrl === undefined ? {} : { callbackUrl: input.callbackUrl }),
        ...(input.captchaToken === undefined ? {} : { captchaToken: input.captchaToken }),
      });
    } catch (error) {
      const reason = blockedSignUpReasonOf(error);
      if (reason) blocked(reason);
      throw error;
    }
  })

  /**
   * What an invitation link may say: which organization is asking, and who
   * asked. A revoked invitation reads like a missing one; expired is its own
   * refusal, being recoverable in one click by the inviter (D11).
   */
  .procedure("inviteLanding")
  .withMiddlewareContext(callerAddressContext)
  .withAccess(INVITE_CODE_IS_THE_AUTHORIZATION)
  .handle(async ({ app, input }, address) => {
    await spend({
      app,
      key: perCaller({ procedure: "inviteLanding", address }),
      max: 60,
      refusal: "Too many attempts. Please try again later.",
    });

    return app.readInviteLanding({ inviteCode: input.inviteCode });
  })

  /**
   * "My invitation expired, send me another" (D11). Mints nothing: it tells
   * the organization's admins somebody is waiting, and they resend from the
   * members table. A stale code refreshing itself would make expiry decorative.
   */
  .procedure("requestFreshInvite")
  .withMiddlewareContext(callerAddressContext)
  .withAccess(FRESH_INVITE_REQUEST)
  .handle(async ({ app, input }, address) => {
    await spend({
      app,
      key: perCaller({ procedure: "requestFreshInvite", address }),
      max: 20,
      refusal: "Too many attempts. Please try again later.",
    });

    await app.requestFreshInvite({ inviteCode: input.inviteCode });

    return { asked: true };
  })

  /** Whether the caller's own address is confirmed, behind the "not confirmed yet" nudge. */
  .procedure("myAddressConfirmation")
  .withMiddlewareContext(callerEmailContext)
  .noPermission({ reason: OWN_ADDRESS_STATE })
  .handle(({ app }, email) => app.getMyAddressConfirmation({ email }))

  /**
   * Sends the confirmation link for the CALLER'S OWN address. Authenticated,
   * unlike everything else here, by design: a public version is a mailer
   * pointed at any address anybody types.
   */
  .procedure("sendMyAddressConfirmation")
  .withMiddlewareContext(callerEmailContext)
  .noPermission({ reason: OWN_ADDRESS })
  .handle(async ({ app, actor, input }, email) => {
    const { identifierId } = await app.sendMyAddressConfirmation({
      actorId: actor.id,
      email,
      codeChallenge: input.codeChallenge,
    });

    return { sent: true as const, identifierId };
  })

  /** Why a signed-out visitor is here: only an expired session of theirs names its address. */
  .procedure("priorSession")
  .withMiddlewareContext(authRequestHeadersContext)
  .withAccess(OWN_SESSION_COOKIE)
  .handle(({ app }, headers) => app.getPriorSession({ headers }))

  /** Moved from `user.deactivate` with its wire (D-A1U-5): the application decides standing. */
  .procedure("deactivate")
  .noPermission({ reason: SELF_OR_OPERATOR })
  .handle(async ({ app, actor, input }) => {
    await app.deactivateAccount({ userId: input.userId, caller: callerOf(actor) });

    return { success: true as const };
  })

  /** The session row travels as middleware context: the reading browser is refused by name. */
  .procedure("browserSessions")
  .withMiddlewareContext(browserSessionContext)
  .noPermission({ reason: OWN_ACCOUNT })
  .handle(async ({ app, actor }, browserSession) => [
    ...(await app.listBrowserSessions({
      userId: actor.id,
      currentSessionId: browserSession ?? undefined,
    })),
  ])

  .procedure("endBrowserSession")
  .withMiddlewareContext(browserSessionContext)
  .noPermission({ reason: OWN_ACCOUNT })
  .handle(({ app, actor, input }, browserSession) =>
    app.endBrowserSession({
      userId: actor.id,
      sessionId: input.sessionId,
      currentSessionId: browserSession ?? undefined,
    }),
  )

  .procedure("recordPageOpened")
  .withMiddlewareContext(browserSessionContext)
  .noPermission({ reason: OWN_ACCOUNT })
  .handle(({ app, actor, input }, browserSession) =>
    app.recordPageOpened({
      userId: actor.id,
      browserSessionId: browserSession,
      page: input.page,
      impersonatorId: actor.impersonatorId,
    }),
  )

  // `register` predates the account it creates, so it runs with no caller at all and the
  // address it arrived from is the only thing to throttle on (D-A1U-2, wire from `user.*`).
  .procedure("register")
  .withMiddlewareContext(callerAddressContext, authRequestHeadersContext)
  .withAccess(
    publicRoute({
      reason:
        "the signup form's own backend: it mints the account a caller would otherwise need to already hold",
    }),
  )
  .handle(({ app, input }, callerAddress, headers) =>
    app.registerCredentialAccount({
      name: input.name ?? null,
      email: input.email,
      password: input.password,
      addressProof: input.addressProof,
      callerAddress: callerAddress ?? "unknown",
      origin: headers.get("origin"),
      referer: headers.get("referer"),
    }),
  )

  // The session row travels as middleware context: one person on two tabs is one actor and two
  // sessions, so "end every session but this one" asks about the request (D-A1U-4, wire from
  // `user.*`).
  .procedure("setPassword")
  .withMiddlewareContext(browserSessionContext)
  .noPermission({ reason: OWN_ACCOUNT })
  .handle(async ({ app, actor, input }, browserSession) => {
    await app.setOwnFirstPassword({
      userId: actor.id,
      password: input.password,
      keepSessionId: deriveKeptSession({ actor, browserSession }),
      caller: callerOf(actor),
    });

    return { success: true as const };
  })

  .procedure("changePassword")
  .withMiddlewareContext(browserSessionContext)
  .noPermission({ reason: OWN_ACCOUNT })
  .handle(async ({ app, actor, input }, browserSession) => {
    await app.changeOwnPassword({
      userId: actor.id,
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
      keepSessionId: deriveKeptSession({ actor, browserSession }),
      caller: callerOf(actor),
    });

    return { success: true as const };
  })

  .procedure("unlinkAccount")
  .noPermission({ reason: OWN_ACCOUNT })
  .handle(async ({ app, actor, input }) => {
    await app.unlinkOwnAccount({ userId: actor.id, accountId: input.accountId });

    return { success: true as const };
  })
  .build();

/**
 * Who is asking: the outer id is the subject, `operatorId` whose standing applies. They differ
 * only while a platform operator browses as somebody.
 */
function callerOf(actor: TrpcHandlerActor): UserCaller {
  const operatorId = (actor.type === "user" ? actor.impersonatorId : undefined) ?? actor.id;

  return { id: actor.id, operatorId, impersonated: operatorId !== actor.id };
}

/**
 * The session a credential write keeps. Null while an operator is impersonating: the row is
 * the OPERATOR's, so keeping it would neither keep the subject's tab nor mean anything about
 * the subject's devices.
 */
function deriveKeptSession({
  actor,
  browserSession,
}: {
  actor: TrpcHandlerActor;
  browserSession: string | null;
}): string | null {
  return callerOf(actor).impersonated ? null : browserSession;
}

/** One attempt against the counter `key` names; refused past `max` in the hour. */
async function spend({
  app,
  key,
  max,
  refusal,
  onRefused,
}: {
  app: AuthApi;
  key: string;
  max: number;
  refusal: string;
  onRefused?: () => void;
}): Promise<void> {
  const budget = await app.isWithinBudget({ key, windowSeconds: HOUR_SECONDS, max });
  if (budget.allowed) return;
  onRefused?.();
  throw throttled(refusal, budget.retryAfterSeconds);
}

/**
 * A procedure's counter for one caller: its address, an IPv6 caller by its /64. `"unknown"`
 * where the process resolved none, so every such caller shares one budget.
 */
function perCaller({ procedure, address }: { procedure: string; address: string | null }): string {
  return `auth.${procedure}:${throttleAddressOf(address)}`;
}

/** The refusal every throttle here raises, with the surface's own wording and
 *  the wait the counter measured, which is what names the minutes. */
function throttled(message: string, retryAfterSeconds?: number): FrontDoorRateLimitedError {
  return new FrontDoorRateLimitedError(message, { retryAfterSeconds });
}
