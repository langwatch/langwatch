// Spec: modules/identity/specs/oauth-tokens-not-stored.feature
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { ScimApi } from "@langwatch/enterprise-scim-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { EventSourcing } from "@langwatch/eventing";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { isDeclaredMigrationStep, isMigrationStep } from "@langwatch/upgrade/step";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { identityProcessModule } from "../../identity.module.ts";

/** An empty secrets chain: every optional handle, the sign-ups webhook included, reads as unset. */
const noSecretsChain = SecretsResolver.over(SecretsChain.start({ environment: {} }));

/** An email-mode deployment: no federated provider, no licence, no passkeys, its own passwords. */
async function bootIdentity() {
  return createApp({
    role: "worker",
    secrets: (owner, declared) => noSecretsChain.scopeTo(owner, declared),
  })
    .withModules([identityProcessModule])
    .withStores(memoryStores())
    .withConfig({
      identity: {
        ssoDomainProofDnsServers: [],
        outboundProxy: {
          HTTPS_PROXY: undefined,
          https_proxy: undefined,
          HTTP_PROXY: undefined,
          http_proxy: undefined,
          NO_PROXY: undefined,
          no_proxy: undefined,
        },
        nodeEnvProxy: { NODE_USE_ENV_PROXY: false, NODE_OPTIONS: undefined },
        isSaas: false,
        publicBaseUrl: undefined,
        passkeysEnabled: false,
        mfaEnrollmentOpen: false,
        localPasswords: false,
        identifierBackfillMaxQueuedJobs: 5000,
      },
    })
    .withEventing(new EventSourcing({ enabled: false, processManagerMode: "producer-only" }))
    .provide({
      organization: createApiFixture<OrganizationApi>(),
      authz: createApiFixture<AuthzApi>(),
      auth: createApiFixture<AuthApi>({
        resolveAuthProvider: async () => "email",
        offersPasskeys: () => false,
        issuesOwnPasswords: () => false,
      }),
      user: createApiFixture<UserApi>(),
      entitlement: createApiFixture<EntitlementApi>(),
      "audit-log": createApiFixture<AuditLogApi>(),
      licensing: createApiFixture<LicensingApi>({ isPlatformSsoLicensed: async () => false }),
      scim: createApiFixture<ScimApi>(),
      notification: createApiFixture<NotificationService>(),
    })
    .boot();
}

const STEP = "identity:clear-stored-oauth-tokens";

describe("identity's clear-stored-oauth-tokens step", () => {
  /** @scenario "The step is a background step that waits for older images to go" */
  it("is a background data step that needs old writers gone", async () => {
    const runtime = await bootIdentity();
    try {
      const step = runtime
        .migrationSteps(isDeclaredMigrationStep)
        .filter(isMigrationStep)
        .find((candidate) => candidate.id === STEP);
      expect(step).toMatchObject({ kind: "data", mode: "background", needsOldWritersGone: true });

      const context = {
        log: { info: () => undefined, warn: () => undefined },
        checkpoint: { resumeFrom: null, save: async () => undefined },
        signal: new AbortController().signal,
      };
      expect(await step?.run({ ...context, dryRun: true })).toEqual({
        wouldClearAccountRows: 0,
        wouldClearCredentialRows: 0,
      });
      expect(await step?.run({ ...context, dryRun: false })).toEqual({
        clearedAccountRows: 0,
        clearedCredentialRows: 0,
      });
    } finally {
      await runtime.stop();
    }
  });
});
