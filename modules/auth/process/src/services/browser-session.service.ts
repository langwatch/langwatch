import type { ApiKeyApi } from "@langwatch/api-key-contract";
import {
  browserSessionInventoryEntrySchema,
  browserSessionSchema,
  SessionIsCurrentError,
  verifiedBrowserSessionSchema,
  type BrowserSession,
  type BrowserSessionResolution,
  type BrowserSessionsEnding,
  type BrowserSessionInventoryEntry,
  type SessionImpersonation,
  type SessionImpersonationState,
  type VerifiedBrowserSession,
} from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  signedInWithFor,
  signInMethodLabelFor,
  signInProvedSecondFactor,
  type IdentityEmailService,
  type SignedInWith,
} from "@langwatch/identity-contract";
import { createLogger } from "@langwatch/observability";
import { Temporal, toDate, type Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { AuthSessionCacheRepository } from "../repositories/auth-session-cache.repository.ts";
import type {
  AuthSessionRepository,
  StoredBrowserSession,
} from "../repositories/auth-session.repository.ts";
import { liveImpersonation } from "../rules/impersonation-claims.rules.ts";
import { BrowserSessionCacheService } from "./browser-session-cache.service.ts";
import type { SessionBoundService } from "./session-bound.service.ts";

const logger = createLogger("langwatch:auth:session-lifecycle");

/** How long a person's stored name, address and status are trusted on a session read. */
export const SESSION_PERSON_TTL_MS = 30_000;
const MAX_CACHED_PEOPLE = 10_000;

/** What the browser-session half of the module is built from. */
interface BrowserSessionDeps {
  sessions: AuthSessionRepository;
  /** Absent where the deployment composed no cache: the database still answers. */
  cache: AuthSessionCacheRepository | null;
  /** Absent until the front-door wiring lane lands; the read then falls back
   * to the stored user's own address, per the chain below. */
  identityEmails: IdentityEmailService | undefined;
  users: UserApi;
  /** The organization's browser-session window (GAC-10), asked here because
   *  this is where a session becomes an identity and the row is already read. */
  sessionBound: SessionBoundService;
  /** Re-asks the operator's platform grant on every impersonated read, so a revoked one lapses.
   *  shortcut: optional until auth.app.ts passes `dependencies.authz`; then make it required. */
  operators?: Pick<AuthzApi, "can">;
  /** Ends the docs session keys a session minted before the session itself ends (ADR-185). */
  docsKeys: Pick<ApiKeyApi, "revokeDocsSessionKeys">;
  now(): Instant;
}

/** Browser session reads and revocation, over the rows this module owns. */
export class BrowserSessionService {
  static create(deps: BrowserSessionDeps): BrowserSessionService {
    return new BrowserSessionService(deps);
  }

  readonly #people = new Map<string, { value: Promise<SessionPerson>; until: number }>();
  readonly #cachedSessions: BrowserSessionCacheService;

  private constructor(private readonly deps: BrowserSessionDeps) {
    this.#cachedSessions = BrowserSessionCacheService.create({
      sessions: deps.sessions,
      cache: deps.cache,
      now: () => deps.now(),
    });
  }

  countSignedInUsers(input: { at: number }): Promise<number> {
    return this.deps.sessions.countSignedInUsers(input);
  }

  countSignedInUsersAmong(input: { userIds: readonly string[]; at: number }): Promise<number> {
    return this.deps.sessions.countSignedInUsersAmong(input);
  }

  findSessionUsersSince(input: { userIds: readonly string[]; since: number }): Promise<string[]> {
    return this.deps.sessions.findSessionUsersSince(input);
  }

  /** `fresh` re-reads the person: the browser's session poll follows the user's own save. */
  async resolveBrowserSession(input: {
    verified: VerifiedBrowserSession;
    fresh?: boolean;
    background?: boolean;
  }): Promise<BrowserSessionResolution> {
    const verified = verifiedBrowserSessionSchema.parse(input.verified);

    const stored = await this.deps.sessions.findById({ id: verified.session.id });
    if (!stored) return { kind: "anonymous" };

    if (await this.pastItsWindow({ stored, background: input.background ?? false })) {
      return { kind: "anonymous" };
    }

    const { user, identityEmail } = await this.person({
      userId: verified.user.id,
      fresh: input.fresh ?? false,
    });
    // The one session check (ADR-210): a deactivated person holds no session, whatever row is left.
    if (user?.deactivatedAt) return { kind: "anonymous" };
    // Name and photo come from the stored person: Better Auth's cached copy of
    // the user is written at sign-in and never told when the user module saves.
    const session = browserSessionSchema.parse({
      user: {
        id: verified.user.id,
        name: (user ? user.name : verified.user.name) ?? null,
        email:
          (identityEmail?.kind === "resolved" ? identityEmail.email : null) ??
          user?.email ??
          verified.user.email ??
          null,
        image: (user ? user.image : verified.user.image) ?? null,
        pendingSsoSetup: verified.user.pendingSsoSetup ?? false,
      },
      expires: verified.session.expiresAt.toISOString(),
      startedAt: toDate(stored.createdAt).toISOString(),
      sessionId: verified.session.id,
    });

    return { kind: "signed_in", session: await this.asImpersonated({ stored, session }) };
  }

  /**
   * The stored person behind a session, remembered briefly: a page load asks once per request.
   * Revocation stays with the session row, read every time; a deactivation that left a row
   * behind is refused once this read sees it, within SESSION_PERSON_TTL_MS.
   */
  private person({ userId, fresh }: { userId: string; fresh: boolean }): Promise<SessionPerson> {
    const nowMs = this.deps.now().epochMilliseconds;
    const remembered = this.#people.get(userId);
    if (!fresh && remembered && remembered.until > nowMs) return remembered.value;

    const value = Promise.all([
      this.deps.users.findById({ id: userId }),
      this.deps.identityEmails?.resolveEmail({ userId }),
    ]).then(([user, identityEmail]) => ({ user, identityEmail }));
    // A failed read is never remembered: the next request asks again.
    value.catch(() => {
      if (this.#people.get(userId)?.value === value) this.#people.delete(userId);
    });
    if (this.#people.size >= MAX_CACHED_PEOPLE) {
      const oldest = this.#people.keys().next().value;
      if (oldest !== void 0) this.#people.delete(oldest);
    }
    this.#people.set(userId, { value, until: nowMs + SESSION_PERSON_TTL_MS });

    return value;
  }

  /**
   * The same session seen as whoever is being browsed AS, or unchanged when
   * nobody is. An expired impersonation and a retired target both give the
   * signed-in session back: the back office renders as who is actually there.
   */
  private async asImpersonated({
    stored,
    session,
  }: {
    stored: StoredBrowserSession;
    session: BrowserSession;
  }): Promise<BrowserSession> {
    const state = liveImpersonation({
      sessionUserId: stored.userId,
      claims: stored.impersonation,
      now: this.deps.now(),
    });
    if (state.kind === "none") return session;
    const { actorUserId, subjectUserId } = state.impersonation;
    const grant = { permission: "ops:manage", scope: { type: "platform" } } as const;
    const operators = this.deps.operators;
    if (
      operators &&
      !(await operators.can({ principal: { type: "user", id: actorUserId }, ...grant }))
    ) {
      return session;
    }

    // The subject is read fresh, never copied at start: a retired subject is not acted for.
    const { user: subject, identityEmail } = await this.person({
      userId: subjectUserId,
      fresh: false,
    });
    if (!subject || subject.deactivatedAt !== null) return session;

    return browserSessionSchema.parse({
      ...session,
      user: {
        id: subjectUserId,
        name: subject.name ?? null,
        email:
          (identityEmail?.kind === "resolved" ? identityEmail.email : null) ??
          subject.email ??
          null,
        image: subject.image ?? null,
        pendingSsoSetup: false,
        impersonator: {
          id: session.user.id,
          name: session.user.name ?? null,
          email: session.user.email ?? null,
          image: session.user.image ?? null,
        },
      },
    });
  }

  /**
   * Whether this session is past its organization's window, destroying it if
   * so: a session honoured in one place and refused in another has not
   * ended. A destroy that fails still refuses the caller.
   */
  private async pastItsWindow({
    stored,
    background = false,
  }: {
    stored: StoredBrowserSession;
    background?: boolean;
  }): Promise<boolean> {
    const verdict = await this.deps.sessionBound.enforce({
      background,
      session: {
        id: stored.id,
        userId: stored.userId,
        createdAt: stored.createdAt,
        lastSeenAt: stored.lastSeenAt,
        updatedAt: stored.updatedAt,
      },
    });
    if (verdict.withinBound) return false;

    try {
      await this.revokeBrowserSession({ sessionId: stored.id });
    } catch (error) {
      logger.warn(
        { error, sessionId: stored.id, reason: verdict.reason },
        "could not end a session past its organization's window; it is refused to the caller regardless",
      );
    }

    return true;
  }

  /** The live {actor, subject} claims a session carries (D06); a gone session reads as none. */
  async getImpersonation({ sessionId }: { sessionId: string }): Promise<SessionImpersonationState> {
    const stored = await this.deps.sessions.findById({ id: sessionId });
    if (!stored) return { kind: "none" };

    return liveImpersonation({
      sessionUserId: stored.userId,
      claims: stored.impersonation,
      now: this.deps.now(),
    });
  }

  startImpersonation({
    sessionId,
    ...claims
  }: SessionImpersonation & { sessionId: string; reason: string }): Promise<void> {
    return this.deps.sessions.writeImpersonation({ sessionId, claims });
  }

  stopImpersonation({ sessionId }: { sessionId: string }): Promise<void> {
    return this.deps.sessions.clearImpersonation({ sessionId });
  }

  /**
   * Ends every session these people hold that is already past its window, each
   * judged by `enforce`, so a member of two organizations meets the strictest
   * bound. specs/identity/org-session-lifetime.feature
   */
  async endSessionsPastWindow({ userIds }: { userIds: readonly string[] }): Promise<number> {
    this.deps.sessionBound.forget();
    let ended = 0;
    for (const userId of userIds) {
      for (const stored of await this.deps.sessions.findStoredForUser({ userId })) {
        if (await this.pastItsWindow({ stored })) ended += 1;
      }
    }

    return ended;
  }

  /** How one of this person's own sessions signed in; `unknown` for any other. */
  async getSignedInWith({
    userId,
    sessionId,
  }: {
    userId: string;
    sessionId: string;
  }): Promise<SignedInWith> {
    const records = await this.deps.sessions.findForUser({ userId });
    const session = records.find((record) => record.id === sessionId);

    return signedInWithFor({ amr: session?.amr });
  }

  /**
   * What this person is signed in on, newest first. Nothing here reads a
   * token: the list is evidence about sign-ins, and a token on it would be a
   * credential on a screen.
   */
  async listBrowserSessions({
    userId,
    currentSessionId,
  }: {
    userId: string;
    currentSessionId?: string | undefined;
  }): Promise<readonly BrowserSessionInventoryEntry[]> {
    const records = await this.deps.sessions.findForUser({ userId });

    return records.map((record) =>
      browserSessionInventoryEntrySchema.parse({
        sessionId: record.id,
        identifierId: record.identifierId,
        method: signInMethodLabelFor({ amr: record.amr }),
        secondFactorProven: signInProvedSecondFactor(record.amr),
        ipAddress: record.ipAddress,
        userAgent: record.userAgent,
        signedInAt: toDate(record.createdAt).toISOString(),
        lastActiveAt: toDate(record.updatedAt).toISOString(),
        expiresAt: toDate(record.expires).toISOString(),
        startedBySignUp: record.startedBySignUp,
        current: record.id === currentSessionId,
      }),
    );
  }

  /**
   * The session is found in the caller's OWN list rather than deleted by id,
   * so naming somebody else's session ends nothing rather than ending theirs.
   */
  async endBrowserSession({
    userId,
    sessionId,
    currentSessionId,
  }: {
    userId: string;
    sessionId: string;
    currentSessionId?: string | undefined;
  }): Promise<{ ended: number }> {
    if (currentSessionId && sessionId === currentSessionId) {
      throw new SessionIsCurrentError();
    }

    const records = await this.deps.sessions.findForUser({ userId });
    if (!records.some((record) => record.id === sessionId)) return { ended: 0 };

    const [docsKeys] = await Promise.allSettled([
      this.#endDocsKeys({ userId, sessionIds: [sessionId] }),
    ]);
    const tokens = await this.#cachedSessions.tokensToClear({ userId });
    const ended = await this.deps.sessions.deleteById({ id: sessionId });
    await this.#cachedSessions.clearCachedSessions({ userId, tokens });
    if (docsKeys.status === "rejected") throw docsKeys.reason;
    logger.info({ ended, sessionId, userId }, "Ended one of a person's own browser sessions");

    return { ended };
  }

  /**
   * Scoped to the person: the user id comes from the caller, never the
   * identifier, so naming somebody else's identifier ends nothing.
   */
  async endBrowserSessionsForIdentifier({
    userId,
    identifierId,
  }: {
    userId: string;
    identifierId: string;
  }): Promise<{ ended: number }> {
    const records = await this.deps.sessions.findForUser({ userId });
    const minted = records.filter((record) => record.identifierId === identifierId);
    if (minted.length === 0) return { ended: 0 };

    const [docsKeys] = await Promise.allSettled([
      this.#endDocsKeys({ userId, sessionIds: minted.map((record) => record.id) }),
    ]);
    const tokens = await this.#cachedSessions.tokensToClear({ userId });
    let ended = 0;
    for (const record of minted) {
      ended += await this.deps.sessions.deleteById({ id: record.id });
    }
    await this.#cachedSessions.clearCachedSessions({ userId, tokens });
    if (docsKeys.status === "rejected") throw docsKeys.reason;
    logger.info({ ended, identifierId, userId }, "Ended the sessions one sign-in method minted");

    return { ended };
  }

  /**
   * Rows first, then the cache (Better Auth's own order), so no refresh re-caches a dead row. A
   * cached copy left behind is thrown, so a deactivation or a disabled membership runs it again.
   */
  async revokeAllBrowserSessions({
    userId,
    exceptSessionId,
    createdUntil,
  }: BrowserSessionsEnding): Promise<void> {
    const records = await this.deps.sessions.findForUser({ userId });
    const excepted = exceptSessionId
      ? await this.deps.sessions.findById({ id: exceptSessionId })
      : undefined;
    // Kept only when it is this person's own session; any other id keeps nothing.
    const kept = excepted?.userId === userId ? excepted : undefined;
    const ending = records.filter(
      ({ id, createdAt }) =>
        id !== kept?.id && !(createdUntil && Temporal.Instant.compare(createdAt, createdUntil) > 0),
    );
    const sessionIds = ending.map(({ id }) => id);
    const [docsKeys] = await Promise.allSettled([this.#endDocsKeys({ userId, sessionIds })]);
    const tokens = await this.#cachedSessions.tokensToClear({ userId });
    const deleted = kept
      ? await this.deps.sessions.deleteOthersForUser({ userId, keepSessionId: kept.id })
      : await this.deps.sessions.deleteAllForUser({ userId, createdUntil });
    const [cache] = await Promise.allSettled([
      this.#cachedSessions.dropCachedSessions({ userId, tokens, keepToken: kept?.sessionToken }),
    ]);
    for (const outcome of [docsKeys, cache]) {
      if (outcome.status === "rejected") throw outcome.reason;
    }
    logger.info({ deleted, userId }, "Revoked all browser sessions for user");
  }

  /** Both stores are always attempted; either failing is thrown, so a sign-out never lies. */
  async revokeBrowserSession({ sessionId }: { sessionId: string }): Promise<void> {
    const session = await this.deps.sessions.findById({ id: sessionId });
    if (!session) {
      return;
    }

    const userId = session.userId;
    const [docsKeys] = await Promise.allSettled([
      this.#endDocsKeys({ userId, sessionIds: [sessionId] }),
    ]);
    const tokens = await this.#cachedSessions.tokensToClear({ userId });
    const [deletion] = await Promise.allSettled([this.deps.sessions.deleteById({ id: sessionId })]);
    const [cache] = await Promise.allSettled([
      this.#cachedSessions.dropCachedSessions({ userId, tokens }),
    ]);
    for (const outcome of [docsKeys, deletion, cache]) {
      if (outcome.status === "rejected") throw outcome.reason;
    }
    logger.info({ sessionId, userId }, "Revoked browser session");
  }

  async revokeOtherBrowserSessions({
    userId,
    keepSessionId,
  }: {
    userId: string;
    keepSessionId: string;
  }): Promise<void> {
    const keep = await this.deps.sessions.findById({ id: keepSessionId });
    const others = await this.deps.sessions.findForUser({ userId });
    const [docsKeys] = await Promise.allSettled([
      this.#endDocsKeys({
        userId,
        sessionIds: others.map((record) => record.id).filter((id) => id !== keepSessionId),
      }),
    ]);
    const tokens = await this.#cachedSessions.tokensToClear({ userId });
    const deleted = await this.deps.sessions.deleteOthersForUser({ userId, keepSessionId });
    await this.#cachedSessions.clearCachedSessions({
      userId,
      tokens,
      keepToken: keep?.sessionToken,
    });
    if (docsKeys.status === "rejected") throw docsKeys.reason;
    logger.info({ deleted, keepSessionId, userId }, "Revoked other browser sessions for user");
  }

  /* Before the rows go: a docs key outliving its session is the leak (ADR-185). A failure here is
     thrown only after the rows are deleted, so a broken api-key never keeps a session alive. */
  async #endDocsKeys({
    userId,
    sessionIds,
  }: {
    userId: string;
    sessionIds: readonly string[];
  }): Promise<void> {
    if (sessionIds.length === 0) return;
    await this.deps.docsKeys.revokeDocsSessionKeys({ userId, browserSessionIds: [...sessionIds] });
  }
}

type SessionPerson = {
  user: Awaited<ReturnType<UserApi["findById"]>>;
  identityEmail: Awaited<ReturnType<IdentityEmailService["resolveEmail"]>> | undefined;
};
