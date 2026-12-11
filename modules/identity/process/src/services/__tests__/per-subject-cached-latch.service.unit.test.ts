/**
 * @vitest-environment node
 * Spec: modules/identity/specs/identity-email-postgres-read-fork.feature
 * `forget` retires a latch read already under way, so a read that saw the state before this
 * process took a user on answers its own callers and holds nothing for the window.
 */
import { describe, expect, it } from "vitest";

import type { IdentityLatchRepository } from "../../repositories/identity-latch.repository.ts";
import { CachedIdentityLatchService } from "../per-subject-cached-latch.service.ts";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Latch state whose every read answers what it saw when it started, once released. */
function heldReads({ anyoneFinalized }: { anyoneFinalized: boolean }) {
  const state = { anyone: anyoneFinalized, users: new Set<string>() };
  let held: (() => void)[] = [];
  const later = (value: boolean) =>
    new Promise<boolean>((resolve) => held.push(() => resolve(value)));
  const refuse = () => Promise.reject(new Error("the cache never asks this"));
  const repository: IdentityLatchRepository = {
    hasAnyoneFinalized: () => later(state.anyone),
    isFinalized: ({ userId }) => later(state.users.has(userId)),
    recordFinalized: async ({ userId }) => {
      state.users.add(userId);
      state.anyone = true;
    },
    recordProven: refuse,
    pinSignInSwitch: refuse,
  };
  /** Answers every read under way now, then lets their callers run. */
  const release = async () => {
    const now = held;
    held = [];
    for (const answer of now) answer();
    await settle();
  };
  const drain = async () => {
    while (held.length > 0) await release();
  };
  const cache = CachedIdentityLatchService.create({
    repository,
    ttlMs: 60_000,
    maxUsers: 10,
    now: () => NOW,
  });
  const takeOn = async (userId: string) => {
    await repository.recordFinalized({ userId, report: null });
    cache.forget({ userId });
  };

  return { gate: cache.gate(), release, drain, takeOn };
}

describe("the identity latch cache", () => {
  describe("given a user's latch read started before this process took the user on", () => {
    /** @scenario "A read under way when the process changes a user's state holds no stale answer" */
    it("reads again after forget and holds nothing the old read saw", async () => {
      const { gate, release, drain, takeOn } = heldReads({ anyoneFinalized: true });

      const before = gate({ userId: "sam" });
      await release();
      await takeOn("sam");
      const after = gate({ userId: "sam" });
      await drain();
      const later = await gate({ userId: "sam" });

      expect({ before: await before, after: await after, later }).toEqual({
        before: false,
        after: true,
        later: true,
      });
    });
  });

  describe("given the fleet read started before this process took the first user on", () => {
    /** @scenario "A read under way when the process changes a user's state holds no stale answer" */
    it("reads the fleet again after forget and holds nothing the old read saw", async () => {
      const { gate, drain, takeOn } = heldReads({ anyoneFinalized: false });

      const before = gate({ userId: "sam" });
      await settle();
      await takeOn("sam");
      const after = gate({ userId: "sam" });
      await drain();
      const later = gate({ userId: "sam" });
      await drain();

      expect({ before: await before, after: await after, later: await later }).toEqual({
        before: false,
        after: true,
        later: true,
      });
    });
  });
});
