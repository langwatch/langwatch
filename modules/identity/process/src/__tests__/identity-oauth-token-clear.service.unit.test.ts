// Spec: modules/identity/specs/oauth-tokens-not-stored.feature
import { describe, expect, it } from "vitest";

import { MemoryIdentityMigrationRepository } from "../repositories/memory/memory.identity-migration.repository.ts";
import { MemoryIdentityStore } from "../repositories/memory/memory.identity.store.ts";
import {
  IdentityOAuthTokenClearService,
  type OAuthTokenClearProgress,
} from "../services/identity-oauth-token-clear.service.ts";

const ZERO: OAuthTokenClearProgress = { clearedAccountRows: 0, clearedCredentialRows: 0 };

function storeHolding({ accounts, credentials }: { accounts: number; credentials: number }) {
  const store = MemoryIdentityStore.create();
  for (let index = 0; index < accounts; index += 1) {
    store.oauthTokenHolders.accountRows.add(`acc-${String(index).padStart(5, "0")}`);
  }
  for (let index = 0; index < credentials; index += 1) {
    store.oauthTokenHolders.credentialRows.add(`cred-${String(index).padStart(5, "0")}`);
  }
  const service = IdentityOAuthTokenClearService.create({
    migration: MemoryIdentityMigrationRepository.create(store),
  });
  return { store, service };
}

describe("IdentityOAuthTokenClearService", () => {
  describe("given rows that one run of the step has cleared", () => {
    /** @scenario "The step run twice clears nothing the second time" */
    it("clears no row and saves no checkpoint on the second run", async () => {
      const { service } = storeHolding({ accounts: 3, credentials: 2 });
      const signal = new AbortController().signal;
      const first = await service.clearStoredTokens({
        dryRun: false,
        signal,
        resumeFrom: ZERO,
        onPage: async () => undefined,
      });
      const saved: OAuthTokenClearProgress[] = [];

      const second = await service.clearStoredTokens({
        dryRun: false,
        signal,
        resumeFrom: ZERO,
        onPage: async (progress) => void saved.push(progress),
      });

      expect(first).toEqual({ clearedAccountRows: 3, clearedCredentialRows: 2 });
      expect(second).toEqual({ clearedAccountRows: 0, clearedCredentialRows: 0 });
      expect(saved).toEqual([]);
    });
  });

  describe("given a run that saved a checkpoint after its first page and was aborted", () => {
    /** @scenario "An interrupted step resumes from its checkpoint totals" */
    it("clears only what is left and adds it to the carried totals", async () => {
      const { store, service } = storeHolding({ accounts: 700, credentials: 10 });
      const aborting = new AbortController();
      const saved: OAuthTokenClearProgress[] = [];
      await service.clearStoredTokens({
        dryRun: false,
        signal: aborting.signal,
        resumeFrom: ZERO,
        onPage: async (progress) => {
          saved.push(progress);
          aborting.abort();
        },
      });
      expect(saved).toEqual([{ clearedAccountRows: 500, clearedCredentialRows: 10 }]);
      expect(store.oauthTokenHolders.accountRows.size).toBe(200);

      const resumed = await service.clearStoredTokens({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: IdentityOAuthTokenClearService.resumedProgress({ ...saved[0] }),
        onPage: async () => undefined,
      });

      expect(resumed).toEqual({ clearedAccountRows: 700, clearedCredentialRows: 10 });
      expect(store.oauthTokenHolders.accountRows.size).toBe(0);
    });

    it("starts from zero when the checkpoint carries no totals", () => {
      expect(IdentityOAuthTokenClearService.resumedProgress(null)).toEqual(ZERO);
      expect(IdentityOAuthTokenClearService.resumedProgress({ other: 1 })).toEqual(ZERO);
    });
  });
});
