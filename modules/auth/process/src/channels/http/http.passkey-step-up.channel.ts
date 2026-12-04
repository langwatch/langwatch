import { HandledError } from "@langwatch/handled-error";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { z } from "zod";

import { isPasskeyChangePath } from "../../rules/recent-sign-in.rules.ts";

/** What the passkey step-up asks of auth: the recent sign-in rule and the owner's notice. */
export interface PasskeyStepUp {
  assertRecentSignIn(input: { userId: string; sessionId: string | null }): Promise<void>;
  findPasskeys(input: { passkeyId: string }): Promise<{ name: string | null }[]>;
  notify(input: {
    userId: string;
    change: "added" | "removed";
    passkeyName: string | null;
  }): Promise<void>;
}

const REGISTRATION_PATH = "/passkey/verify-registration";
const REMOVAL_PATH = "/passkey/delete-passkey";

const removalBody = z.object({ id: z.string() });
const registeredPasskey = z.object({ name: z.string().min(1) });

type PendingNotice = { userId: string; change: "added" | "removed"; passkeyName: string | null };

/** Keyed by the request's auth context, which its before hooks, handler and after hooks share. */
const pendingNotices = new WeakMap<object, PendingNotice>();

type Release = (refusal: unknown) => void;

/** Hands a handled refusal to `release` and answers the value that stops the endpoint. */
async function checkRecentSignIn({
  stepUp,
  release,
  userId,
  sessionId,
}: {
  stepUp: PasskeyStepUp;
  release: Release;
  userId: string;
  sessionId: string;
}): Promise<{ refused: string } | "allowed"> {
  try {
    await stepUp.assertRecentSignIn({ userId, sessionId });
    return "allowed";
  } catch (error) {
    if (!HandledError.isHandled(error)) throw error;
    release(error);
    return { refused: error.code };
  }
}

/** The notice the owner gets once the change succeeds, with a removed passkey's name read first. */
async function pendingNoticeFor({
  stepUp,
  path,
  body,
  userId,
}: {
  stepUp: PasskeyStepUp;
  path: string;
  body: unknown;
  userId: string;
}): Promise<PendingNotice | "none"> {
  if (path === REGISTRATION_PATH) return { userId, change: "added", passkeyName: null };
  const removal = path === REMOVAL_PATH ? removalBody.safeParse(body) : undefined;
  if (!removal?.success) return "none";
  const [passkey] = await stepUp.findPasskeys({ passkeyId: removal.data.id });
  return { userId, change: "removed", passkeyName: passkey?.name ?? null };
}

/** The notice to send once the endpoint answered; an added passkey's name comes from its answer. */
function sentNotice({
  pending,
  returned,
}: {
  pending: PendingNotice;
  returned: unknown;
}): PendingNotice | "none" {
  if (returned instanceof Error || returned === undefined || returned === null) return "none";
  if (pending.change === "removed") return pending;
  const registered = registeredPasskey.safeParse(returned);
  return { ...pending, passkeyName: registered.success ? registered.data.name : null };
}

/**
 * Adding, renaming or removing a passkey while signed in needs a fresh sign-in; a passkey sign-up
 * has no session and keeps its own checks. The owner is emailed after an add or a removal. A
 * refusal goes to `release` (kept for the host, thrown server-side) and the endpoint never runs.
 */
export function passkeyStepUpPlugin({
  stepUp,
  release,
}: {
  stepUp: PasskeyStepUp;
  release: Release;
}): BetterAuthPlugin {
  return {
    id: "langwatch-passkey-step-up",
    hooks: {
      before: [
        {
          matcher: (ctx) => isPasskeyChangePath(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            const userId = session.user.id;
            const sessionId = session.session.id;
            const verdict = await checkRecentSignIn({ stepUp, release, userId, sessionId });
            if (verdict !== "allowed") return verdict;
            const pending = await pendingNoticeFor({
              stepUp,
              path: ctx.path,
              body: ctx.body,
              userId,
            });
            if (pending !== "none") pendingNotices.set(ctx.context, pending);
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === REGISTRATION_PATH || ctx.path === REMOVAL_PATH,
          handler: createAuthMiddleware(async (ctx) => {
            const pending = pendingNotices.get(ctx.context);
            if (!pending) return;
            pendingNotices.delete(ctx.context);
            const notice = sentNotice({ pending, returned: ctx.context.returned });
            if (notice !== "none") await stepUp.notify(notice);
          }),
        },
      ],
    },
  };
}
