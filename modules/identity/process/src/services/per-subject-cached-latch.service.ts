import { createLogger, type Logger } from "@langwatch/observability";

import type { IdentityLatchRepository } from "../repositories/identity-latch.repository.ts";
import type { IdentityUserGate } from "../rules/identity-user-gate.rules.ts";

const moduleLogger = createLogger("langwatch:identity:latch");

/** How long one latch answer is held, in both directions. */
export const IDENTITY_LATCH_CACHE_TTL_MS = 60_000;

/** Hard cap on the users one process holds a cached latch answer for. */
export const IDENTITY_LATCH_CACHE_MAX_USERS = 50_000;

type CachedAnswer = { value: boolean; expiresAt: number };

/**
 * The two latch reads (ADR-110), cached per process with one TTL and
 * coalesced per subject. Moved verbatim out of `postgres.identity-email.adapter.ts`
 * so the app can build it from a repository row instead of a Prisma client.
 */
export class CachedIdentityLatchService {
  static create(options: {
    repository: IdentityLatchRepository;
    ttlMs: number;
    maxUsers: number;
    now: () => number;
    /** Defaults to the module's own logger; a test injects a captured one. */
    logger?: Logger;
  }): CachedIdentityLatchService {
    return new CachedIdentityLatchService(options);
  }

  private anyone: CachedAnswer | undefined;
  private anyoneInFlight: Promise<boolean> | undefined;
  private readonly users = new Map<string, CachedAnswer>();
  private readonly usersInFlight = new Map<string, Promise<boolean>>();

  private constructor(
    private readonly options: {
      repository: IdentityLatchRepository;
      ttlMs: number;
      maxUsers: number;
      now: () => number;
      logger?: Logger;
    },
  ) {}

  /** The fleet-level short-circuit the storage adapter asks: has anyone finalized at all. */
  anyoneGate(): () => Promise<boolean> {
    return () => this.hasAnyoneFinalized();
  }

  /** The fork as `IdentityEmailService` takes it: one closure, per user. */
  gate(): IdentityUserGate {
    return ({ userId }) => this.isLatched({ userId });
  }

  /**
   * This process just changed the user's state: drop the held answers and retire the reads under
   * way, so the next read asks. A retired read still answers its own callers but holds nothing.
   */
  forget({ userId }: { userId: string }): void {
    this.users.delete(userId);
    this.usersInFlight.delete(userId);
    if (this.anyone?.value === true) return;
    this.anyone = undefined;
    this.anyoneInFlight = undefined;
  }

  private async isLatched({ userId }: { userId: string }): Promise<boolean> {
    if (!(await this.hasAnyoneFinalized())) return false;
    return this.isUserFinalized({ userId });
  }

  private hasAnyoneFinalized(): Promise<boolean> {
    const cached = this.anyone;
    if (cached && this.options.now() < cached.expiresAt) return Promise.resolve(cached.value);
    this.anyone = undefined;
    if (this.anyoneInFlight) return this.anyoneInFlight;
    const flight: Promise<boolean> = this.readAnyone().then((value) => {
      if (this.anyoneInFlight !== flight) return value;
      this.anyoneInFlight = undefined;
      this.anyone = { value, expiresAt: this.options.now() + this.options.ttlMs };
      return value;
    });
    this.anyoneInFlight = flight;
    return flight;
  }

  private readAnyone(): Promise<boolean> {
    return this.read(
      () => this.options.repository.hasAnyoneFinalized(),
      "could not read whether any user has finalized the identifier backfill; every user keeps the legacy email column until the cache expires",
      {},
    );
  }

  private isUserFinalized({ userId }: { userId: string }): Promise<boolean> {
    const cached = this.users.get(userId);
    if (cached && this.options.now() < cached.expiresAt) return Promise.resolve(cached.value);
    this.users.delete(userId);
    const pending = this.usersInFlight.get(userId);
    if (pending) return pending;
    const flight: Promise<boolean> = this.readUser({ userId }).then((value) => {
      if (this.usersInFlight.get(userId) !== flight) return value;
      this.usersInFlight.delete(userId);
      this.remember({ userId, value });
      return value;
    });
    this.usersInFlight.set(userId, flight);
    return flight;
  }

  private readUser({ userId }: { userId: string }): Promise<boolean> {
    return this.read(
      () => this.options.repository.isFinalized({ userId }),
      "could not read this user's identifier-backfill state; they keep the legacy email column until the cache expires",
      { userId },
    );
  }

  private async read(
    query: () => Promise<boolean>,
    message: string,
    context: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      return await query();
    } catch (error) {
      // Fail safe, and never silently: an unreadable state table can only
      // leave a stale address in place, but a closed latch nobody can
      // distinguish from "not rolled out yet" is how a real outage reads as
      // routine.
      (this.options.logger ?? moduleLogger).warn(
        { ...context, error, ttlMs: this.options.ttlMs },
        message,
      );
      return false;
    }
  }

  private remember({ userId, value }: { userId: string; value: boolean }): void {
    if (this.users.size >= this.options.maxUsers) this.evict();
    this.users.set(userId, { value, expiresAt: this.options.now() + this.options.ttlMs });
  }

  private evict(): void {
    const now = this.options.now();
    for (const [key, entry] of this.users) {
      if (entry.expiresAt <= now) this.users.delete(key);
    }
    while (this.users.size >= this.options.maxUsers) {
      const oldest: string | undefined = this.users.keys().next().value;
      if (oldest === undefined) break;
      this.users.delete(oldest);
    }
  }
}
